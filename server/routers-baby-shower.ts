import { z } from "zod";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { getDb } from "./db.js";
import {
  babyShowerEvents,
  babyShowerGiftPackages,
  babyShowerPurchases,
  babyShowerWithdrawals,
  customers,
  crmTasks,
  integrationSettings,
} from "../drizzle/schema";
import { eq, and, gt, desc, asc, sql, inArray, lt } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { sendWhatsAppNotification } from "./services/whatsapp.js";
import { ShoppingCartCleanupService } from "./services/shopping-cart-cleanup.js";

const PRODUCT_CATALOG_EVENT_NAME = "__FARMA_PRODUCT_CATALOG__";
const PRODUCT_CATALOG_EVENT_CODE = "PRODUCT_CATALOG";

type BabyShowerDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

function extractInsertId(result: unknown): number {
  const raw = Array.isArray(result)
    ? result[0]?.insertId
    : ((result as any)?.insertId ?? (result as any)?.lastInsertRowid);
  return Number(raw) || 0;
}

async function getOrCreateProductCatalogEventId(
  db: BabyShowerDb,
  motherCustomerId: number
): Promise<number> {
  const [existing] = await db
    .select({ id: babyShowerEvents.id })
    .from(babyShowerEvents)
    .where(eq(babyShowerEvents.eventName, PRODUCT_CATALOG_EVENT_NAME))
    .limit(1);
  if (existing?.id) return existing.id;

  const result = await db.insert(babyShowerEvents).values({
    motherCustomerId,
    eventCode: PRODUCT_CATALOG_EVENT_CODE,
    eventName: PRODUCT_CATALOG_EVENT_NAME,
    status: "cancelled",
    publicLink: null,
    walletBalance: "0.00",
    totalDiapersCount: 0,
    availableDiapersCount: 0,
    totalGuests: 0,
  });
  const id = extractInsertId(result);
  if (!id) throw new Error("Não foi possível preparar catálogo permanente");
  return id;
}

async function savePackageTemplate(
  db: BabyShowerDb,
  pkg: typeof babyShowerGiftPackages.$inferSelect,
  motherCustomerId: number
): Promise<void> {
  const catalogEventId = await getOrCreateProductCatalogEventId(
    db,
    motherCustomerId
  );
  const [existing] = await db
    .select({ id: babyShowerGiftPackages.id })
    .from(babyShowerGiftPackages)
    .where(
      and(
        eq(babyShowerGiftPackages.eventId, catalogEventId),
        eq(babyShowerGiftPackages.packageName, pkg.packageName)
      )
    )
    .limit(1);

  const template = {
    packageName: pkg.packageName,
    description: pkg.description,
    imageUrl: pkg.imageUrl,
    giftType: pkg.giftType,
    quantityRepresented: pkg.quantityRepresented || 1,
    sizeLabel: pkg.sizeLabel,
    price: pkg.price,
    stockLimit: pkg.stockLimit,
    isActive: pkg.isActive ?? 1,
  };

  if (existing?.id) {
    await db
      .update(babyShowerGiftPackages)
      .set(template)
      .where(eq(babyShowerGiftPackages.id, existing.id));
  } else {
    await db.insert(babyShowerGiftPackages).values({
      ...template,
      eventId: catalogEventId,
      soldCount: 0,
      displayOrder: pkg.displayOrder || 0,
    });
  }
}

async function copyCatalogPackagesToEvent(
  db: BabyShowerDb,
  eventId: number,
  motherCustomerId: number
): Promise<void> {
  const catalogEventId = await getOrCreateProductCatalogEventId(
    db,
    motherCustomerId
  );

  let templates = await db
    .select()
    .from(babyShowerGiftPackages)
    .where(eq(babyShowerGiftPackages.eventId, catalogEventId))
    .orderBy(
      asc(babyShowerGiftPackages.displayOrder),
      asc(babyShowerGiftPackages.id)
    );

  if (templates.length === 0) {
    // Compatibilidade: preserva pacotes de eventos antigos quando catálogo vazio.
    const legacyTemplates = await db
      .select()
      .from(babyShowerGiftPackages)
      .orderBy(
        asc(babyShowerGiftPackages.displayOrder),
        asc(babyShowerGiftPackages.id)
      );
    for (const pkg of legacyTemplates) {
      if (pkg.eventId === catalogEventId) continue;
      await savePackageTemplate(db, pkg, motherCustomerId);
    }
    templates = await db
      .select()
      .from(babyShowerGiftPackages)
      .where(eq(babyShowerGiftPackages.eventId, catalogEventId))
      .orderBy(
        asc(babyShowerGiftPackages.displayOrder),
        asc(babyShowerGiftPackages.id)
      );
  }

  for (let index = 0; index < templates.length; index++) {
    const pkg = templates[index];
    await db.insert(babyShowerGiftPackages).values({
      eventId,
      packageName: pkg.packageName,
      description: pkg.description,
      imageUrl: pkg.imageUrl,
      giftType: pkg.giftType,
      quantityRepresented: pkg.quantityRepresented || 1,
      sizeLabel: pkg.sizeLabel,
      price: pkg.price,
      stockLimit: pkg.stockLimit,
      isActive: pkg.isActive ?? 1,
      displayOrder: pkg.displayOrder ?? index,
      soldCount: 0,
    });
  }
}

const generateEventCode = () => {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const random = randomBytes(4).toString("hex").toUpperCase();
  return `CHA${year}${month}${random}`.trim();
};

const sanitizeUrl = (url: string): string => {
  return url.replace(/\s+/g, "").replace(/\n/g, "").trim();
};

function parseDateOnly(value?: string | null): Date | null {
  if (!value || value.trim() === "") return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value.trim())
    ? `${value.trim()}T00:00:00.000Z`
    : value.trim();
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) throw new Error("Data inválida");
  return parsed;
}

const createEventSchema = z.object({
  motherCustomerId: z.number().optional(),
  motherName: z.string().min(2).max(255).optional(),
  motherPhone: z.string().min(8).max(30).optional(),
  whatsappNumber: z.string().max(30).optional(),
  eventName: z.string().trim().min(3).max(255),
  babyName: z.string().max(255).optional(),
  expectedDueDate: z.string().optional(),
  eventDate: z.string().optional(),
  targetAmount: z.number().nonnegative().optional(),
  welcomeMessage: z.string().optional(),
});

const createPackageSchema = z.object({
  eventId: z.number(),
  packageName: z.string().trim().min(2).max(120),
  description: z.string().optional(),
  giftType: z.enum(["diapers", "wipes", "money", "product"]),
  quantityRepresented: z.number().int().positive().default(1),
  sizeLabel: z.string().optional(),
  price: z.number().positive(),
  stockLimit: z.number().int().nonnegative().optional(),
  imageUrl: z.string().optional(),
});

const createPurchaseSchema = z.object({
  eventId: z.number(),
  packageId: z.number(),
  guestName: z.string().trim().min(2).max(255),
  guestPhone: z.string().optional(),
  guestEmail: z.string().email().optional(),
  messageToParents: z.string().optional(),
  amountPaid: z.number().positive(),
});

const createWithdrawalSchema = z.object({
  eventId: z.number(),
  withdrawalType: z.enum(["diapers", "wipes", "money"]),
  diaperSize: z.string().optional(),
  quantity: z.number().positive(),
  deliveryMethod: z.enum(["pickup", "delivery"]).default("pickup"),
  notes: z.string().optional(),
});

export const babyShowerRouter = router({
  createEvent: protectedProcedure
    .input(createEventSchema)
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }

      let motherCustomerId = input.motherCustomerId;
      let motherPhoneFromInput = input.motherPhone?.trim() || "";
      if (!motherCustomerId) {
        const motherName = input.motherName?.trim();
        const motherPhone = motherPhoneFromInput;
        if (!motherName || !motherPhone) {
          throw new Error("Nome e telefone da mãe são obrigatórios");
        }

        const { findOrCreateCustomerByPhone } =
          await import("./db-messages.js");
        const mother = await findOrCreateCustomerByPhone(
          motherPhone,
          motherName
        );
        motherCustomerId = Number(mother.id);
      }

      if (!motherCustomerId || !Number.isFinite(motherCustomerId)) {
        throw new Error("Não foi possível identificar a cliente responsável");
      }

      let contactPhone = input.whatsappNumber?.trim() || motherPhoneFromInput;
      if (!contactPhone) {
        const [motherCustomer] = await db
          .select({ phone: customers.phone })
          .from(customers)
          .where(eq(customers.id, motherCustomerId))
          .limit(1);
        contactPhone = motherCustomer?.phone || "";
      }

      const { normalizePhone } = await import("./utils/phone.js");
      const normalizedContactPhone = normalizePhone(contactPhone);
      if (!normalizedContactPhone) {
        throw new Error("Telefone da mãe inválido para receber mensagens");
      }
      const whatsappNumber = normalizedContactPhone;

      const eventCode = generateEventCode();
      const baseUrl =
        process.env.PUBLIC_BASE_URL || "https://farmafrancis.up.railway.app";
      const publicLink = `${baseUrl}/cha-de-bebe/${eventCode}`;

      // Validar e converter datas - string vazia deve ser null
      const expectedDueDate = parseDateOnly(input.expectedDueDate);
      const eventDate = parseDateOnly(input.eventDate);

      const insertResult = await db.insert(babyShowerEvents).values({
        motherCustomerId: Number(motherCustomerId),
        eventCode,
        eventName: input.eventName,
        babyName: input.babyName || null,
        expectedDueDate,
        eventDate,
        targetAmount: input.targetAmount?.toString() || null,
        whatsappNumber,
        publicLink,
        welcomeMessage: input.welcomeMessage || null,
      });
      const rawId = Array.isArray(insertResult)
        ? insertResult[0]?.insertId
        : ((insertResult as any)?.insertId ??
          (insertResult as any)?.lastInsertRowid);
      const eventId = Number(rawId);
      if (!eventId || Number.isNaN(eventId)) {
        throw new Error("Não foi possível obter o ID do evento criado");
      }

      await copyCatalogPackagesToEvent(db, eventId, Number(motherCustomerId));

      return { success: true, eventId, eventCode, publicLink };
    }),

  listEvents: protectedProcedure
    .input(
      z.object({
        status: z.enum(["active", "closed", "cancelled"]).optional(),
        motherCustomerId: z.number().optional(),
        limit: z.number().default(50),
        offset: z.number().default(0),
      })
    )
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const baseQuery = db
        .select({
          event: babyShowerEvents,
          motherName: customers.name,
          motherPhone: customers.phone,
        })
        .from(babyShowerEvents)
        .leftJoin(
          customers,
          eq(babyShowerEvents.motherCustomerId, customers.id)
        );

      const conditions = [
        sql`${babyShowerEvents.eventName} <> ${PRODUCT_CATALOG_EVENT_NAME}`,
      ];
      if (input.status)
        conditions.push(eq(babyShowerEvents.status, input.status));
      if (input.motherCustomerId)
        conditions.push(
          eq(babyShowerEvents.motherCustomerId, input.motherCustomerId)
        );

      return await baseQuery
        .where(and(...conditions))
        .orderBy(desc(babyShowerEvents.createdAt))
        .limit(input.limit)
        .offset(input.offset);
    }),

  // Endpoint público - sem autenticação
  getEventByCode: publicProcedure
    .input(z.object({ code: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }

      const [event] = await db
        .select({
          event: babyShowerEvents,
          motherName: customers.name,
          motherPhone: customers.phone,
        })
        .from(babyShowerEvents)
        .leftJoin(
          customers,
          eq(babyShowerEvents.motherCustomerId, customers.id)
        )
        .where(
          and(
            eq(babyShowerEvents.eventCode, input.code),
            sql`${babyShowerEvents.eventName} <> ${PRODUCT_CATALOG_EVENT_NAME}`
          )
        )
        .limit(1);

      if (!event) throw new Error("Evento não encontrado");

      const packages = await db
        .select()
        .from(babyShowerGiftPackages)
        .where(
          and(
            eq(babyShowerGiftPackages.eventId, event.event.id),
            eq(babyShowerGiftPackages.isActive, 1)
          )
        )
        .orderBy(
          asc(babyShowerGiftPackages.displayOrder),
          asc(babyShowerGiftPackages.id)
        );

      return {
        event: event.event,
        motherName: event.motherName,
        motherPhone: event.motherPhone,
        packages,
      };
    }),

  getEventById: protectedProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }
      const [event] = await db
        .select({
          event: babyShowerEvents,
          motherName: customers.name,
          motherPhone: customers.phone,
        })
        .from(babyShowerEvents)
        .leftJoin(
          customers,
          eq(babyShowerEvents.motherCustomerId, customers.id)
        )
        .where(eq(babyShowerEvents.id, input.id))
        .limit(1);

      if (!event) throw new Error("Evento não encontrado");

      const packages = await db
        .select()
        .from(babyShowerGiftPackages)
        .where(eq(babyShowerGiftPackages.eventId, input.id))
        .orderBy(
          asc(babyShowerGiftPackages.displayOrder),
          asc(babyShowerGiftPackages.id)
        );
      const purchases = await db
        .select()
        .from(babyShowerPurchases)
        .where(eq(babyShowerPurchases.eventId, input.id))
        .orderBy(desc(babyShowerPurchases.createdAt));
      const withdrawals = await db
        .select()
        .from(babyShowerWithdrawals)
        .where(eq(babyShowerWithdrawals.eventId, input.id));

      return { ...event, packages, purchases, withdrawals };
    }),

  updateEvent: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        eventName: z.string().optional(),
        babyName: z.string().optional(),
        expectedDueDate: z.string().optional(),
        eventDate: z.string().optional(),
        targetAmount: z.number().nonnegative().optional(),
        status: z.enum(["active", "closed", "cancelled"]).optional(),
        whatsappNumber: z.string().optional(),
        welcomeMessage: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }
      const updates: Partial<typeof babyShowerEvents.$inferInsert> = {};
      if (input.eventName !== undefined) {
        if (input.eventName.trim().length < 3)
          throw new Error("Nome do evento muito curto");
        updates.eventName = input.eventName.trim();
      }
      if (input.babyName !== undefined)
        updates.babyName = input.babyName || null;
      // Tratar strings vazias como null para campos DATE
      if (input.expectedDueDate !== undefined) {
        updates.expectedDueDate = parseDateOnly(input.expectedDueDate);
      }
      if (input.eventDate !== undefined) {
        updates.eventDate = parseDateOnly(input.eventDate);
      }
      if (input.targetAmount !== undefined)
        updates.targetAmount = input.targetAmount?.toString() || null;
      if (input.status) {
        updates.status = input.status;
        if (input.status === "closed") updates.closedAt = new Date();
        if (input.status === "active") updates.closedAt = null;
      }
      if (input.whatsappNumber !== undefined)
        updates.whatsappNumber = input.whatsappNumber || null;
      if (input.welcomeMessage !== undefined)
        updates.welcomeMessage = input.welcomeMessage || null;

      await db
        .update(babyShowerEvents)
        .set(updates)
        .where(eq(babyShowerEvents.id, input.id));
      return { success: true };
    }),

  listProductCatalog: protectedProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("Database not available");

    const [catalog] = await db
      .select({ id: babyShowerEvents.id })
      .from(babyShowerEvents)
      .where(eq(babyShowerEvents.eventName, PRODUCT_CATALOG_EVENT_NAME))
      .limit(1);
    if (!catalog?.id) return [];

    const packages = await db
      .select()
      .from(babyShowerGiftPackages)
      .where(eq(babyShowerGiftPackages.eventId, catalog.id))
      .orderBy(
        asc(babyShowerGiftPackages.displayOrder),
        asc(babyShowerGiftPackages.id)
      );

    return packages.map(pkg => ({
      ...pkg,
      permanent: true,
      stockStatus:
        pkg.stockLimit == null
          ? "unlimited"
          : pkg.stockLimit === 0
            ? "sold_out"
            : pkg.isActive === 1
              ? "in_stock"
              : "inactive",
    }));
  }),

  createPackage: protectedProcedure
    .input(createPackageSchema)
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }
      const insertResult = await db.insert(babyShowerGiftPackages).values({
        eventId: input.eventId,
        packageName: input.packageName,
        description: input.description || null,
        giftType: input.giftType,
        quantityRepresented: input.quantityRepresented,
        sizeLabel: input.sizeLabel || null,
        price: input.price.toString(),
        stockLimit: input.stockLimit ?? null,
        imageUrl: input.imageUrl || null,
      });
      const packageId = extractInsertId(insertResult);
      if (!packageId) throw new Error("Não foi possível adicionar o produto");

      const [createdPackage] = await db
        .select()
        .from(babyShowerGiftPackages)
        .where(eq(babyShowerGiftPackages.id, packageId))
        .limit(1);
      const [event] = await db
        .select({ motherCustomerId: babyShowerEvents.motherCustomerId })
        .from(babyShowerEvents)
        .where(eq(babyShowerEvents.id, input.eventId))
        .limit(1);
      if (createdPackage && event) {
        await savePackageTemplate(db, createdPackage, event.motherCustomerId);
      }

      return { success: true, packageId };
    }),

  updatePackage: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        packageName: z.string().optional(),
        description: z.string().optional(),
        price: z.number().positive().optional(),
        imageUrl: z.string().optional(),
        isActive: z.number().optional(),
        giftType: z.enum(["diapers", "wipes", "money", "product"]).optional(),
        quantityRepresented: z.number().int().positive().optional(),
        sizeLabel: z.string().optional(),
        stockLimit: z.number().int().nonnegative().optional().nullable(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }

      const updates: Partial<typeof babyShowerGiftPackages.$inferInsert> = {};
      if (input.packageName !== undefined) {
        if (input.packageName.trim().length < 2)
          throw new Error("Nome do produto muito curto");
        updates.packageName = input.packageName.trim();
      }
      if (input.description !== undefined)
        updates.description = input.description || null;
      if (input.price !== undefined) updates.price = input.price.toFixed(2);
      if (input.imageUrl !== undefined)
        updates.imageUrl = input.imageUrl || null;
      if (input.isActive !== undefined) updates.isActive = input.isActive;
      if (input.giftType !== undefined) updates.giftType = input.giftType;
      if (input.quantityRepresented !== undefined)
        updates.quantityRepresented = input.quantityRepresented;
      if (input.sizeLabel !== undefined)
        updates.sizeLabel = input.sizeLabel || null;
      if (input.stockLimit !== undefined) updates.stockLimit = input.stockLimit;

      if (Object.keys(updates).length === 0) return { success: true };
      const [original] = await db
        .select()
        .from(babyShowerGiftPackages)
        .where(eq(babyShowerGiftPackages.id, input.id))
        .limit(1);
      if (!original) throw new Error("Produto não encontrado");

      await db
        .update(babyShowerGiftPackages)
        .set(updates)
        .where(eq(babyShowerGiftPackages.id, input.id));

      const [updated] = await db
        .select()
        .from(babyShowerGiftPackages)
        .where(eq(babyShowerGiftPackages.id, input.id))
        .limit(1);
      const [event] = await db
        .select({ motherCustomerId: babyShowerEvents.motherCustomerId })
        .from(babyShowerEvents)
        .where(eq(babyShowerEvents.id, original.eventId))
        .limit(1);
      if (updated && event) {
        await savePackageTemplate(db, updated, event.motherCustomerId);
        if (updated.packageName !== original.packageName) {
          const catalogEventId = await getOrCreateProductCatalogEventId(
            db,
            event.motherCustomerId
          );
          await db
            .delete(babyShowerGiftPackages)
            .where(
              and(
                eq(babyShowerGiftPackages.eventId, catalogEventId),
                eq(babyShowerGiftPackages.packageName, original.packageName)
              )
            );
        }
      }
      return { success: true };
    }),

  // Reordenar pacotes (drag-and-drop)
  reorderPackages: protectedProcedure
    .input(
      z.object({
        eventId: z.number(),
        packageIds: z.array(z.number()), // Nova ordem de IDs
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }

      // Atualizar a ordem de cada pacote
      for (let i = 0; i < input.packageIds.length; i++) {
        await db.execute(sql`
          UPDATE baby_shower_gift_packages 
          SET display_order = ${i}
          WHERE id = ${input.packageIds[i]} AND event_id = ${input.eventId}
        `);
      }

      return { success: true };
    }),

  // Deletar pacote
  deletePackage: protectedProcedure
    .input(
      z.object({
        id: z.number(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }

      // Verificar se existem compras associadas
      const purchases = await db
        .select()
        .from(babyShowerPurchases)
        .where(eq(babyShowerPurchases.packageId, input.id))
        .limit(1);

      if (purchases.length > 0) {
        // Se houver compras, apenas desativar
        await db.execute(sql`
          UPDATE baby_shower_gift_packages 
          SET is_active = 0
          WHERE id = ${input.id}
        `);
        return {
          success: true,
          action: "deactivated",
          message: "Produto desativado (possui compras associadas)",
        };
      }

      // Se não houver compras, deletar permanentemente
      await db.execute(sql`
        DELETE FROM baby_shower_gift_packages 
        WHERE id = ${input.id}
      `);
      return {
        success: true,
        action: "deleted",
        message: "Produto excluído com sucesso",
      };
    }),

  createPurchase: publicProcedure
    .input(createPurchaseSchema)
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }

      const [pkg] = await db
        .select()
        .from(babyShowerGiftPackages)
        .where(eq(babyShowerGiftPackages.id, input.packageId))
        .limit(1);
      if (!pkg) throw new Error("Pacote não encontrado");
      if (!pkg.isActive) throw new Error("Pacote indisponível");
      if (Number(pkg.eventId) !== Number(input.eventId)) {
        throw new Error("Pacote não pertence a este evento");
      }

      const [event] = await db
        .select()
        .from(babyShowerEvents)
        .where(eq(babyShowerEvents.id, input.eventId))
        .limit(1);
      if (!event) throw new Error("Evento não encontrado");
      if (event.status !== "active")
        throw new Error("Evento não está recebendo presentes");

      const expectedAmount = Number(pkg.price);
      if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
        throw new Error("Preço do pacote inválido");
      }
      const submittedAmount = Number(input.amountPaid);
      if (
        !Number.isFinite(submittedAmount) ||
        Math.abs(submittedAmount - expectedAmount) > 0.001
      ) {
        throw new Error(
          `Valor incorreto. O valor do pacote é R$ ${expectedAmount.toFixed(2)}`
        );
      }

      const reservedRows = await db
        .select({ count: sql<number>`count(*)` })
        .from(babyShowerPurchases)
        .where(
          and(
            eq(babyShowerPurchases.packageId, input.packageId),
            inArray(babyShowerPurchases.paymentStatus, ["pending", "paid"])
          )
        );
      const reservedCount = Number(reservedRows[0]?.count || 0);
      if (pkg.stockLimit != null && reservedCount >= Number(pkg.stockLimit)) {
        throw new Error("Cotas esgotadas");
      }

      const confirmationToken = randomBytes(32).toString("hex");

      const insertResult = await db.insert(babyShowerPurchases).values({
        eventId: input.eventId,
        packageId: input.packageId,
        guestName: input.guestName.trim(),
        guestPhone: input.guestPhone || null,
        guestEmail: input.guestEmail || null,
        messageToParents: input.messageToParents || null,
        amountPaid: expectedAmount.toFixed(2),
        paymentStatus: "pending",
        confirmationToken,
      });
      const rawId = Array.isArray(insertResult)
        ? insertResult[0]?.insertId
        : ((insertResult as any)?.insertId ??
          (insertResult as any)?.lastInsertRowid);
      const purchaseId = Number(rawId);
      if (!purchaseId || Number.isNaN(purchaseId)) {
        throw new Error("Não foi possível registrar o presente");
      }

      return { success: true, purchaseId, confirmationToken };
    }),

  confirmPayment: protectedProcedure
    .input(
      z.object({
        purchaseId: z.number(),
        paymentStatus: z.enum(["pending", "paid", "failed", "refunded"]),
        paymentMethod: z.string().optional(),
        paymentReference: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }
      const [purchase] = await db
        .select()
        .from(babyShowerPurchases)
        .where(eq(babyShowerPurchases.id, input.purchaseId))
        .limit(1);
      if (!purchase) throw new Error("Compra não encontrada");

      if (purchase.paymentStatus === "paid" && input.paymentStatus === "paid") {
        return { success: true, alreadyProcessed: true };
      }
      if (purchase.paymentStatus === "paid") {
        throw new Error("Compra já paga; não pode ser alterada sem estorno");
      }

      await db
        .update(babyShowerPurchases)
        .set({
          paymentStatus: input.paymentStatus,
          paymentMethod: input.paymentMethod || null,
          paymentReference: input.paymentReference || null,
          paidAt: input.paymentStatus === "paid" ? new Date() : null,
        })
        .where(eq(babyShowerPurchases.id, input.purchaseId));

      if (input.paymentStatus === "paid") {
        const [pkg] = await db
          .select()
          .from(babyShowerGiftPackages)
          .where(eq(babyShowerGiftPackages.id, purchase.packageId))
          .limit(1);
        const [event] = await db
          .select()
          .from(babyShowerEvents)
          .where(eq(babyShowerEvents.id, purchase.eventId))
          .limit(1);

        await db
          .update(babyShowerGiftPackages)
          .set({
            soldCount: sql`${babyShowerGiftPackages.soldCount} + 1`,
          })
          .where(eq(babyShowerGiftPackages.id, purchase.packageId));

        const quantityRepresented =
          pkg?.giftType === "diapers"
            ? Number(pkg.quantityRepresented || 1)
            : 0;
        await db
          .update(babyShowerEvents)
          .set({
            walletBalance: sql`${babyShowerEvents.walletBalance} + ${purchase.amountPaid}`,
            totalGuests: sql`${babyShowerEvents.totalGuests} + 1`,
            ...(pkg?.giftType === "diapers"
              ? {
                  totalDiapersCount: sql`${babyShowerEvents.totalDiapersCount} + ${quantityRepresented}`,
                  availableDiapersCount: sql`${babyShowerEvents.availableDiapersCount} + ${quantityRepresented}`,
                }
              : {}),
          })
          .where(eq(babyShowerEvents.id, purchase.eventId));

        // Notificar mãe via WhatsApp
        let notificationSent = 0;
        if (event) {
          const [mother] = await db
            .select()
            .from(customers)
            .where(eq(customers.id, event.motherCustomerId))
            .limit(1);

          // Usar número dos pais configurado no evento, ou fallback para mother.phone
          const parentsPhone = event.whatsappNumber || mother?.phone;
          if (parentsPhone) {
            const newWalletBalance =
              Number(event.walletBalance || 0) +
              Number(purchase.amountPaid || 0);

            // Mensagem principal
            let message = `🎉 *NOVO PRESENTE PARA SEU CHÁ DE BEBÊ!*\n\n`;
            message += `${purchase.guestName} acabou de presentear ${event.babyName || "o bebê"} com:\n📦 ${pkg?.packageName || "Um presente especial"}`;

            // Adicionar quantidade contida no pacote (ex: "Contém 1 vale compras")
            const qtyPerPackage = pkg?.quantityRepresented || 1;
            const unitLabel =
              qtyPerPackage > 1
                ? `${qtyPerPackage} unidades`
                : `1 ${pkg?.packageName?.split(" ")[0] || "unidade"}`;
            message += ` (Contém ${unitLabel})\n\n`;

            // Adicionar mensagem pessoal do convidado, se houver (EM CAIXA ALTA)
            if (purchase.messageToParents?.trim()) {
              message += `💌 *MENSAGEM DO CONVIDADO:*\n"${purchase.messageToParents.trim()}"\n\n`;
            }

            message += `Sua Carteira Virtual foi atualizada com sucesso. 💰\n`;
            message += `Total arrecadado: R$ ${newWalletBalance.toFixed(2)}\n\n`;

            // Adicionar extrato completo de todos os pacotes já comprados no evento
            message += `📋 *Extrato de presentes ganhos até o momento:*\n`;

            // Buscar todos os pacotes vendidos (soldCount > 0) do evento
            const allPackages = await db
              .select({
                id: babyShowerGiftPackages.id,
                packageName: babyShowerGiftPackages.packageName,
                quantityRepresented: babyShowerGiftPackages.quantityRepresented,
                soldCount: babyShowerGiftPackages.soldCount,
              })
              .from(babyShowerGiftPackages)
              .where(
                and(
                  eq(babyShowerGiftPackages.eventId, event.id),
                  gt(babyShowerGiftPackages.soldCount, 0)
                )
              )
              .orderBy(babyShowerGiftPackages.displayOrder);

            // Listar cada pacote com sua quantidade total
            for (const p of allPackages) {
              const totalUnits =
                (p.soldCount || 0) * (p.quantityRepresented || 1);
              const unitWord =
                (p.quantityRepresented || 1) > 1 ? "unidades" : "unidade";
              message += `. ${p.packageName} (${totalUnits} ${unitWord})\n`;
            }

            message += `\n_Obrigado por escolher a Farma Francis!_ 💙`;

            const sent1 = await sendWhatsAppNotification({
              phone: parentsPhone,
              message,
            });

            // Só marca como enviada se a primeira notificação foi bem-sucedida
            if (sent1) {
              notificationSent = 1;
            } else {
              console.error(
                "[ConfirmPayment] Falha ao enviar WhatsApp para",
                parentsPhone
              );
            }
          }
        }

        // Marcar notificação como enviada apenas se teve sucesso
        if (notificationSent === 1) {
          await db
            .update(babyShowerPurchases)
            .set({
              notificationSent: 1,
              notificationSentAt: new Date(),
            })
            .where(eq(babyShowerPurchases.id, input.purchaseId));
        }
      }

      return { success: true };
    }),

  createWithdrawal: protectedProcedure
    .input(createWithdrawalSchema)
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }
      const [event] = await db
        .select()
        .from(babyShowerEvents)
        .where(eq(babyShowerEvents.id, input.eventId))
        .limit(1);
      if (!event) throw new Error("Evento não encontrado");
      if ((event.availableDiapersCount ?? 0) < input.quantity)
        throw new Error("Saldo insuficiente");

      const [mother] = await db
        .select({ name: customers.name })
        .from(customers)
        .where(eq(customers.id, event.motherCustomerId))
        .limit(1);

      const taskTitle = `Separar ${input.quantity} ${input.diaperSize || ""} para ${mother?.name || "Mãe"} (Chá de Bebê)`;

      const [task] = await db.insert(crmTasks).values({
        title: taskTitle,
        description: `Tipo: ${input.withdrawalType} | Quantidade: ${input.quantity}`,
        status: "open",
        priority: "high",
        relatedEntityType: "baby_shower_withdrawal",
        createdBy: ctx.user?.id,
      } as any);

      const [withdrawal] = await db.insert(babyShowerWithdrawals).values({
        eventId: input.eventId,
        relatedTaskId: Number(task.insertId),
        withdrawalType: input.withdrawalType,
        diaperSize: input.diaperSize || null,
        quantity: input.quantity,
        deliveryMethod: input.deliveryMethod,
        notes: input.notes || null,
      } as any);

      await db
        .update(babyShowerEvents)
        .set({
          availableDiapersCount: sql`${babyShowerEvents.availableDiapersCount} - ${input.quantity}`,
        })
        .where(eq(babyShowerEvents.id, input.eventId));

      return {
        success: true,
        withdrawalId: Number(withdrawal.insertId),
        taskId: Number(task.insertId),
      };
    }),

  getDashboardStats: protectedProcedure.query(async () => {
    const db = await getDb();
    if (!db) {
      throw new Error("Database not available");
    }
    const [activeEvents] = await db
      .select({ count: sql<number>`COUNT(*)` })
      .from(babyShowerEvents)
      .where(eq(babyShowerEvents.status, "active"));
    const [totalSales] = await db
      .select({
        total: sql<string>`COALESCE(SUM(${babyShowerPurchases.amountPaid}), 0)`,
      })
      .from(babyShowerPurchases)
      .where(eq(babyShowerPurchases.paymentStatus, "paid"));
    const [avgTicket] = await db
      .select({
        avg: sql<string>`COALESCE(AVG(${babyShowerPurchases.amountPaid}), 0)`,
      })
      .from(babyShowerPurchases)
      .where(eq(babyShowerPurchases.paymentStatus, "paid"));

    return {
      activeEventsCount: activeEvents?.count || 0,
      totalSalesValue: parseFloat(totalSales?.total || "0"),
      averageTicket: parseFloat(avgTicket?.avg || "0"),
    };
  }),

  deleteEvent: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }

      // Verificar se o evento existe
      const [event] = await db
        .select()
        .from(babyShowerEvents)
        .where(eq(babyShowerEvents.id, input.id))
        .limit(1);

      if (!event) throw new Error("Evento não encontrado");

      // Preserva todo produto do evento no catálogo permanente antes de apagar evento.
      if (event.eventName === PRODUCT_CATALOG_EVENT_NAME) {
        throw new Error("Catálogo permanente não pode ser apagado como evento");
      }

      const packages = await db
        .select()
        .from(babyShowerGiftPackages)
        .where(eq(babyShowerGiftPackages.eventId, input.id));

      for (const pkg of packages) {
        await savePackageTemplate(db, pkg, event.motherCustomerId);
      }

      const packageIds = packages.map(p => p.id);

      // Deletar compras que referenciam os packages
      if (packageIds.length > 0) {
        await db
          .delete(babyShowerPurchases)
          .where(inArray(babyShowerPurchases.packageId, packageIds));
      }

      // Deletar retiradas relacionadas
      await db
        .delete(babyShowerWithdrawals)
        .where(eq(babyShowerWithdrawals.eventId, input.id));

      // Deletar pacotes de presentes
      await db
        .delete(babyShowerGiftPackages)
        .where(eq(babyShowerGiftPackages.eventId, input.id));

      // Deletar o evento
      await db
        .delete(babyShowerEvents)
        .where(eq(babyShowerEvents.id, input.id));

      return { success: true };
    }),

  resetEvent: protectedProcedure
    .input(
      z.object({
        eventId: z.number(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        throw new Error("Database not available");
      }

      const [event] = await db
        .select()
        .from(babyShowerEvents)
        .where(eq(babyShowerEvents.id, input.eventId))
        .limit(1);
      if (!event) throw new Error("Evento não encontrado");

      const paidPurchases = await db
        .select()
        .from(babyShowerPurchases)
        .where(
          and(
            eq(babyShowerPurchases.eventId, input.eventId),
            eq(babyShowerPurchases.paymentStatus, "paid")
          )
        );
      const packages = await db
        .select()
        .from(babyShowerGiftPackages)
        .where(eq(babyShowerGiftPackages.eventId, input.eventId));
      const withdrawals = await db
        .select()
        .from(babyShowerWithdrawals)
        .where(
          and(
            eq(babyShowerWithdrawals.eventId, input.eventId),
            sql`${babyShowerWithdrawals.status} <> 'cancelled'`
          )
        );

      const packageById = new Map(packages.map(pkg => [pkg.id, pkg]));
      const soldCountByPackage = new Map<number, number>();
      let totalReceivedDiapers = 0;
      let totalPaid = 0;

      for (const purchase of paidPurchases) {
        const pkg = packageById.get(purchase.packageId);
        totalPaid += Number(purchase.amountPaid || 0);
        if (pkg?.giftType === "diapers") {
          totalReceivedDiapers += Number(pkg.quantityRepresented || 1);
        }
        soldCountByPackage.set(
          purchase.packageId,
          (soldCountByPackage.get(purchase.packageId) || 0) + 1
        );
      }

      const totalWithdrawnDiapers = withdrawals
        .filter(item => item.withdrawalType === "diapers")
        .reduce((sum, item) => sum + Number(item.quantity || 0), 0);

      await db
        .update(babyShowerEvents)
        .set({
          walletBalance: totalPaid.toFixed(2),
          totalGuests: paidPurchases.length,
          totalDiapersCount: totalReceivedDiapers,
          availableDiapersCount: Math.max(
            0,
            totalReceivedDiapers - totalWithdrawnDiapers
          ),
        })
        .where(eq(babyShowerEvents.id, input.eventId));

      for (const pkg of packages) {
        await db
          .update(babyShowerGiftPackages)
          .set({ soldCount: soldCountByPackage.get(pkg.id) || 0 })
          .where(eq(babyShowerGiftPackages.id, pkg.id));
      }

      return {
        success: true,
        message: "Totais recalculados a partir das compras pagas e retiradas",
      };
    }),

  // ============== LIMPEZA DE HISTÓRICO DE COMPRAS ==============

  /**
   * Admin: Obtém estatísticas de compras (para monitoramento)
   */
  getPurchaseStats: protectedProcedure.query(async () => {
    const stats = await ShoppingCartCleanupService.getStats();
    return stats;
  }),

  /**
   * Admin: Limpa manualmente pedidos pendentes com mais de 24 horas
   * Use para trigger manual do worker automático
   */
  cleanupPendingPurchases: protectedProcedure
    .input(
      z.object({
        dryRun: z.boolean().optional().default(false), // Se true, só mostra quantos seriam deletados
      })
    )
    .mutation(async ({ input }) => {
      if (input.dryRun) {
        const count =
          await ShoppingCartCleanupService.countPendingOlderThan24h();
        return { success: true, dryRun: true, wouldDelete: count };
      }

      const result = await ShoppingCartCleanupService.cleanupPendingPurchases();
      return { success: true, deleted: result.deleted };
    }),

  /**
   * Admin: Limpa manualmente histórico antigo de compras (paid/failed/refunded)
   * @param olderThanDays - Remove compras mais antigas que X dias (padrão: 365 dias)
   */
  cleanupOldPurchases: protectedProcedure
    .input(
      z.object({
        olderThanDays: z.number().int().positive().optional().default(365),
        dryRun: z.boolean().optional().default(false),
      })
    )
    .mutation(async ({ input }) => {
      if (input.dryRun) {
        const db = await getDb();
        if (!db) throw new Error("Database not available");
        const cutoffDate = new Date(
          Date.now() - input.olderThanDays * 24 * 60 * 60 * 1000
        );
        const result = await db
          .select({ count: sql<number>`COUNT(*)` })
          .from(babyShowerPurchases)
          .where(lt(babyShowerPurchases.createdAt, cutoffDate));
        const count = result[0]?.count ?? 0;
        return { success: true, dryRun: true, wouldDelete: count };
      }

      const result = await ShoppingCartCleanupService.cleanupOldPurchases(
        input.olderThanDays
      );
      return { success: true, deleted: result.deleted };
    }),

  /**
   * Admin: Deleta uma compra específica por ID
   */
  deletePurchase: protectedProcedure
    .input(
      z.object({
        purchaseId: z.number().int().positive(),
      })
    )
    .mutation(async ({ input }) => {
      await ShoppingCartCleanupService.deletePurchase(input.purchaseId);
      return { success: true };
    }),
});
// Force rebuild 1772749799
// Build: 1772751251
// Build: 1772759501
