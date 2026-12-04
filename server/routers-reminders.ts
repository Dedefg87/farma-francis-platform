import { z } from "zod";
import { eq, and, gte, lte, desc, sql, or, inArray, like } from "drizzle-orm";
import {
  reminders,
  customers,
  users,
  customerTreatments,
} from "../drizzle/schema";
import { protectedProcedure, adminProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { format, addDays, subDays, startOfDay, endOfDay } from "date-fns";
import { processRefillReminders } from "./services/refill-reminders";
import {
  computeRefillPriority,
  parseMetadata,
  toDateKey,
} from "./services/refill-reminders";
import { normalizePhone } from "./utils/phone";

/**
 * Prefixo dos lembretes de contato manual criados pelos atendentes.
 * Fica separado do prefixo [AUTO] para nao interferir na idempotencia
 * do envio automatico de reposicao.
 */
const CONTACT_ACK_TITLE_PREFIX = "[CONTATO] Reposicao:";

export const remindersRouter = router({
  /**
   * Buscar lembretes pendentes para o atendente logado
   * Retorna agrupados por cliente, ordenados por prioridade
   */
  getPending: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().default(10).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const agentId = ctx.user.id;
      const limit = input?.limit || 10;

      // Buscar lembretes pendentes do atendente
      // Inclui: pendentes + adiados que já chegou a data
      const now = new Date();
      const today = startOfDay(now);

      const remindersList = await db
        .select({
          reminder: reminders,
          customer: customers,
        })
        .from(reminders)
        .innerJoin(customers, eq(reminders.customerId, customers.id))
        .where(
          and(
            eq(reminders.agentId, agentId),
            or(
              // Pendentes normais com eventDate <= hoje
              and(
                eq(reminders.status, "pendente"),
                lte(reminders.eventDate, today)
              ),
              // Adiados que chegaram na data
              and(
                eq(reminders.status, "adiado"),
                lte(reminders.snoozedUntil, now)
              )
            )
          )
        )
        .orderBy(
          // Prioridade: critica > alta > media > baixa
          sql`CASE ${reminders.priority}
            WHEN 'critica' THEN 4
            WHEN 'alta' THEN 3
            WHEN 'media' THEN 2
            WHEN 'baixa' THEN 1
            ELSE 0 END DESC`,
          // Eventos mais urgentes primeiro
          reminders.eventDate,
          // Desempate por nome do cliente
          customers.name
        )
        .limit(limit);

      // Agrupar por cliente
      const grouped = new Map<number, any>();

      for (const row of remindersList) {
        const customerId = row.customer.id;
        if (!grouped.has(customerId)) {
          grouped.set(customerId, {
            customerId: row.customer.id,
            customerName: row.customer.name,
            customerPhone: row.customer.phone,
            reminders: [],
          });
        }
        grouped.get(customerId).reminders.push({
          id: row.reminder.id,
          type: row.reminder.type,
          priority: row.reminder.priority,
          title: row.reminder.title,
          description: row.reminder.description,
          eventDate: toIsoSafe(row.reminder.eventDate),
          status: row.reminder.status,
          snoozedUntil: toIsoSafe(row.reminder.snoozedUntil),
          metadata: row.reminder.metadata,
        });
      }

      return Array.from(grouped.values());
    }),

  /**
   * Adiar lembrete (snooze)
   */
  snooze: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        snoozeOption: z.enum(["1dia", "3dias", "1semana", "custom"]).optional(),
        customDate: z.string().optional(), // ISO date string
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const agentId = ctx.user.id;

      const [reminder] = await db
        .select()
        .from(reminders)
        .where(and(eq(reminders.id, input.id), eq(reminders.agentId, agentId)))
        .limit(1);

      if (!reminder) {
        throw new Error("Lembrete não encontrado");
      }

      let snoozedUntil: Date;

      if (input.customDate) {
        snoozedUntil = new Date(input.customDate);
      } else {
        const baseDate = new Date();
        switch (input.snoozeOption) {
          case "1dia":
            snoozedUntil = addDays(baseDate, 1);
            break;
          case "3dias":
            snoozedUntil = addDays(baseDate, 3);
            break;
          case "1semana":
            snoozedUntil = addDays(baseDate, 7);
            break;
          default:
            snoozedUntil = addDays(baseDate, 1);
        }
      }

      await db
        .update(reminders)
        .set({
          status: "adiado",
          snoozedUntil,
          updatedAt: new Date(),
        })
        .where(eq(reminders.id, input.id));

      return { success: true, snoozedUntil };
    }),

  /**
   * Dispensar lembrete (marcar como lido)
   */
  dismiss: protectedProcedure
    .input(
      z.object({
        id: z.number(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const agentId = ctx.user.id;

      // Verificar se o lembrete pertence ao atendente
      const [reminder] = await db
        .select()
        .from(reminders)
        .where(and(eq(reminders.id, input.id), eq(reminders.agentId, agentId)))
        .limit(1);

      if (!reminder) {
        throw new Error("Lembrete não encontrado");
      }

      await db
        .update(reminders)
        .set({
          status: "dispensado",
          dismissedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(reminders.id, input.id));

      return { success: true };
    }),

  /**
   * Criar lembrete manual (admin ou atendente)
   */
  create: protectedProcedure
    .input(
      z.object({
        customerId: z.number(),
        type: z.enum([
          "aniversario",
          "medicamento_vencendo",
          "follow_up",
          "renovacao",
          "custom",
        ]),
        title: z.string().min(1).max(255),
        description: z.string().optional(),
        eventDate: z.string(), // ISO date
        daysBefore: z.number().default(0).optional(),
        metadata: z.record(z.string(), z.any()).optional(),
        assignedAgentId: z.number().optional(), // Admin pode atribuir a outro atendente
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const agentId = input.assignedAgentId || ctx.user.id;

      // Verificar se cliente existe
      const [customer] = await db
        .select()
        .from(customers)
        .where(eq(customers.id, input.customerId))
        .limit(1);

      if (!customer) {
        throw new Error("Cliente não encontrado");
      }

      // Calcular prioridade baseada no tipo e data
      const priority = calculatePriority(input.type, new Date(input.eventDate));

      const [result] = await db
        .insert(reminders)
        .values({
          agentId,
          customerId: input.customerId,
          type: input.type,
          priority,
          title: input.title,
          description: input.description,
          eventDate: new Date(input.eventDate),
          daysBefore: input.daysBefore,
          metadata: input.metadata,
          status: "pendente",
        })
        .$returningId();

      return { success: true, id: result.id };
    }),

  /**
   * Listar todos os lembretes (admin)
   */
  listAll: adminProcedure
    .input(
      z
        .object({
          page: z.number().default(1),
          pageSize: z.number().default(20),
          status: z
            .enum(["pendente", "dispensado", "adiado", "expirado"])
            .optional(),
          type: z
            .enum([
              "aniversario",
              "medicamento_vencendo",
              "follow_up",
              "renovacao",
              "custom",
            ])
            .optional(),
          agentId: z.number().optional(),
          customerId: z.number().optional(),
        })
        .optional()
    )
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const page = input?.page || 1;
      const pageSize = input?.pageSize || 20;
      const offset = (page - 1) * pageSize;

      const conditions = [];
      if (input?.status) conditions.push(eq(reminders.status, input.status));
      if (input?.type) conditions.push(eq(reminders.type, input.type));
      if (input?.agentId) conditions.push(eq(reminders.agentId, input.agentId));
      if (input?.customerId)
        conditions.push(eq(reminders.customerId, input.customerId));

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      const [totalResult] = await db
        .select({ count: sql`count(*)` })
        .from(reminders)
        .where(whereClause);

      const total = Number(totalResult.count);
      const totalPages = Math.ceil(total / pageSize);

      const results = await db
        .select({
          reminder: reminders,
          customer: customers,
          agent: users,
        })
        .from(reminders)
        .leftJoin(customers, eq(reminders.customerId, customers.id))
        .leftJoin(users, eq(reminders.agentId, users.id))
        .where(whereClause)
        .orderBy(desc(reminders.createdAt))
        .limit(pageSize)
        .offset(offset);

      return {
        reminders: results,
        pagination: { total, totalPages, currentPage: page, pageSize },
      };
    }),

  /**
   * Lembretes de reposicao exibidos no painel do atendente.
   *
   * Le direto de customer_treatments (fonte preenchida no CRM), portanto
   * funciona mesmo quando o aviso automatico do WhatsApp ainda nao foi
   * enviado. Cada atendente pode concluir o contato individualmente; a
   * conclusao fica registrada em `reminders` com o prefixo [CONTATO].
   */
  listRefillAlerts: protectedProcedure
    .input(
      z
        .object({
          daysAhead: z.number().min(0).max(60).default(7),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const daysAhead = input?.daysAhead ?? 7;
      const now = new Date();
      const windowStart = startOfDay(subDays(now, 30));
      const windowEnd = endOfDay(addDays(now, daysAhead));

      const rows = await db
        .select({
          treatment: customerTreatments,
          customer: customers,
        })
        .from(customerTreatments)
        .innerJoin(customers, eq(customerTreatments.customerId, customers.id))
        .where(
          and(
            eq(customerTreatments.isActive, 1),
            gte(customerTreatments.dataFimPrevisto, windowStart),
            lte(customerTreatments.dataFimPrevisto, windowEnd)
          )
        )
        .orderBy(customerTreatments.dataFimPrevisto);

      // Conclusoes do proprio atendente (um registro por tratamento/ciclo).
      const acks = await db
        .select({ metadata: reminders.metadata })
        .from(reminders)
        .where(
          and(
            eq(reminders.agentId, ctx.user.id),
            eq(reminders.type, "medicamento_vencendo"),
            like(reminders.title, `${CONTACT_ACK_TITLE_PREFIX}%`)
          )
        );

      const ackKeys = new Set<string>();
      for (const ack of acks) {
        const meta = parseMetadata(ack.metadata);
        const treatmentId = Number(meta.treatmentId);
        const dateKey = String(meta.dataFimPrevisto || "");
        if (Number.isFinite(treatmentId) && dateKey) {
          ackKeys.add(`${treatmentId}:${dateKey}`);
        }
      }

      const alerts: Array<{
        treatmentId: number;
        customerId: number;
        customerName: string;
        customerPhone: string;
        customerStatus: string;
        medication: string;
        posologiaDiaria: number | null;
        qtdCaixa: number | null;
        dataFimPrevisto: string;
        daysLeft: number;
        priority: "critica" | "alta" | "media" | "baixa";
      }> = [];

      for (const row of rows) {
        if (!normalizePhone(row.customer.phone)) continue;
        if (
          row.customer.status === "blocked" ||
          row.customer.status === "inactive"
        ) {
          continue;
        }

        const endDate = new Date(row.treatment.dataFimPrevisto as any);
        if (Number.isNaN(endDate.getTime())) continue;

        const dateKey = toDateKey(endDate);
        if (ackKeys.has(`${row.treatment.id}:${dateKey}`)) continue;

        alerts.push({
          treatmentId: row.treatment.id,
          customerId: row.customer.id,
          customerName: row.customer.name,
          customerPhone: row.customer.phone || "",
          customerStatus: row.customer.status,
          medication: row.treatment.nomeMedicamento,
          posologiaDiaria: row.treatment.posologiaDiaria,
          qtdCaixa: row.treatment.qtdCaixa,
          dataFimPrevisto: dateKey,
          daysLeft: Math.ceil((endDate.getTime() - now.getTime()) / 86_400_000),
          priority: computeRefillPriority(endDate, now),
        });
      }

      return alerts.sort((a, b) =>
        a.dataFimPrevisto.localeCompare(b.dataFimPrevisto)
      );
    }),

  /** Marca um lembrete de reposicao como concluido para o atendente atual. */
  acknowledgeRefillAlert: protectedProcedure
    .input(
      z.object({
        treatmentId: z.number(),
        customerId: z.number(),
        eventDate: z.string(),
        medication: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const eventDate = new Date(input.eventDate);
      if (Number.isNaN(eventDate.getTime())) {
        throw new Error("Data do lembrete invalida");
      }
      const dateKey = toDateKey(eventDate);

      const [treatment] = await db
        .select({
          id: customerTreatments.id,
          customerId: customerTreatments.customerId,
          isActive: customerTreatments.isActive,
        })
        .from(customerTreatments)
        .where(eq(customerTreatments.id, input.treatmentId))
        .limit(1);

      if (
        !treatment ||
        treatment.customerId !== input.customerId ||
        treatment.isActive !== 1
      ) {
        throw new Error("Tratamento nao encontrado ou inativo");
      }

      const existing = await db
        .select({ id: reminders.id, metadata: reminders.metadata })
        .from(reminders)
        .where(
          and(
            eq(reminders.agentId, ctx.user.id),
            eq(reminders.customerId, input.customerId),
            eq(reminders.type, "medicamento_vencendo"),
            like(reminders.title, `${CONTACT_ACK_TITLE_PREFIX}%`)
          )
        );

      const already = existing.some(row => {
        const meta = parseMetadata(row.metadata);
        return (
          Number(meta.treatmentId) === input.treatmentId &&
          String(meta.dataFimPrevisto) === dateKey
        );
      });

      if (already) return { success: true, already: true };

      await db.insert(reminders).values({
        agentId: ctx.user.id,
        customerId: input.customerId,
        type: "medicamento_vencendo",
        priority: computeRefillPriority(eventDate, new Date()),
        title: `${CONTACT_ACK_TITLE_PREFIX} ${input.medication || ""}`
          .trim()
          .slice(0, 255),
        description: "Atendente concluiu o contato de reposicao com o cliente.",
        eventDate,
        daysBefore: 0,
        metadata: {
          source: "agent_refill_ack",
          treatmentId: input.treatmentId,
          dataFimPrevisto: dateKey,
        },
        status: "dispensado",
        dismissedAt: new Date(),
      });

      return { success: true, already: false };
    }),

  /** Desfaz a conclusao de um lembrete (usado no "Desfazer" do toast). */
  undoRefillAck: protectedProcedure
    .input(
      z.object({
        treatmentId: z.number(),
        customerId: z.number(),
        eventDate: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const eventDate = new Date(input.eventDate);
      if (Number.isNaN(eventDate.getTime())) {
        throw new Error("Data do lembrete invalida");
      }
      const dateKey = toDateKey(eventDate);

      const rows = await db
        .select({ id: reminders.id, metadata: reminders.metadata })
        .from(reminders)
        .where(
          and(
            eq(reminders.agentId, ctx.user.id),
            eq(reminders.customerId, input.customerId),
            eq(reminders.type, "medicamento_vencendo"),
            like(reminders.title, `${CONTACT_ACK_TITLE_PREFIX}%`)
          )
        );

      const ids = rows
        .filter(row => {
          const meta = parseMetadata(row.metadata);
          return (
            Number(meta.treatmentId) === input.treatmentId &&
            String(meta.dataFimPrevisto) === dateKey
          );
        })
        .map(row => row.id);

      if (ids.length > 0) {
        await db.delete(reminders).where(inArray(reminders.id, ids));
      }

      return { success: true, removed: ids.length };
    }),

  /**
   * Processa os avisos automáticos de reposição de medicamentos.
   * Chamado no login do atendente (ReminderLoginProvider) e pelo worker.
   *
   * - Lê os tratamentos (CRM) com dataFimPrevisto próxima.
   * - Cria o lembrete/ledger em `reminders` (idempotente por cliente + data).
   * - Envia a mensagem no WhatsApp e marca como dispensado.
   */
  processRefillReminders: protectedProcedure
    .input(
      z
        .object({
          maxSends: z.number().min(1).max(50).default(10).optional(),
          customerId: z.number().optional(),
          createOnly: z.boolean().optional(),
        })
        .optional()
    )
    .mutation(async ({ ctx, input }) => {
      return processRefillReminders({
        agentId: ctx.user.id,
        maxSends: input?.maxSends ?? 10,
        customerId: input?.customerId,
        createOnly: input?.createOnly,
      });
    }),

  /**
   * Estatísticas de lembretes
   */
  stats: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database not available");

    const agentId = ctx.user.id;
    const now = new Date();
    const today = startOfDay(now);

    const [pendingCount] = await db
      .select({ count: sql`count(*)` })
      .from(reminders)
      .where(
        and(
          eq(reminders.agentId, agentId),
          eq(reminders.status, "pendente"),
          lte(reminders.eventDate, today)
        )
      );

    const [snoozedCount] = await db
      .select({ count: sql`count(*)` })
      .from(reminders)
      .where(
        and(
          eq(reminders.agentId, agentId),
          eq(reminders.status, "adiado"),
          lte(reminders.snoozedUntil, now)
        )
      );

    const [criticalCount] = await db
      .select({ count: sql`count(*)` })
      .from(reminders)
      .where(
        and(
          eq(reminders.agentId, agentId),
          eq(reminders.priority, "critica"),
          or(
            and(
              eq(reminders.status, "pendente"),
              lte(reminders.eventDate, today)
            ),
            and(
              eq(reminders.status, "adiado"),
              lte(reminders.snoozedUntil, now)
            )
          )
        )
      );

    return {
      pending: Number(pendingCount.count),
      snoozed: Number(snoozedCount.count),
      critical: Number(criticalCount.count),
    };
  }),
});

/**
 * Converte Date | string | null em ISO string sem quebrar.
 * O driver MySQL pode retornar datetime como string, o que faz
 * .toISOString() lancar TypeError e derrubar a procedure com 500.
 */
function toIsoSafe(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string") {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

/**
 * Calcula prioridade baseada no tipo e proximidade da data
 */
function calculatePriority(
  type: string,
  eventDate: Date
): "critica" | "alta" | "media" | "baixa" {
  const now = new Date();
  const diffDays = Math.ceil(
    (eventDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
  );

  switch (type) {
    case "aniversario":
      if (diffDays <= 0) return "critica"; // Hoje ou passou
      if (diffDays <= 7) return "alta"; // Próximos 7 dias
      return "media";

    case "medicamento_vencendo":
      if (diffDays <= 0) return "critica"; // Vencido
      if (diffDays <= 3) return "critica"; // <= 3 dias
      if (diffDays <= 7) return "alta"; // <= 7 dias
      return "media";

    case "follow_up":
      if (diffDays <= 0) return "alta"; // Atrasado ou hoje
      if (diffDays <= 3) return "alta";
      return "media";

    case "renovacao":
      if (diffDays <= 0) return "alta";
      if (diffDays <= 7) return "alta";
      return "media";

    default:
      return "baixa";
  }
}
