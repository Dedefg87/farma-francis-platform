/**
 * Refill reminders (CRM -> WhatsApp)
 *
 * O funcionario cadastra o tratamento no CRM (customer_treatments). O sistema
 * calcula dataFimPrevisto. Quando a data esta chegando, criamos um lembrete
 * na tabela `reminders` (usada como ledger/idempotencia, sem nova coluna) e
 * enviamos UMA mensagem automatica para o cliente via Evolution API.
 *
 * Idempotencia:
 *  - a chave e (customerId + dataFimPrevisto). Cada nova compra/atualizacao
 *    gera outra dataFimPrevisto, portanto um novo ciclo e uma nova mensagem.
 *  - o envio reivindica o lembrete de forma atomica (status pendente -> dispensado)
 *    antes de chamar a Evolution, evitando duplicidade entre login e worker.
 */

import { and, eq, gte, inArray, like, lte, sql } from "drizzle-orm";
import { getDb } from "../db";
import { customerTreatments, customers, reminders, users } from "../../drizzle/schema";
import { sendWhatsAppMessage } from "../messaging";
import { normalizePhone } from "../utils/phone";

/** Prefixo usado para identificar lembretes gerados automaticamente. */
export const AUTO_REFILL_TITLE_PREFIX = "[AUTO] Reposicao:";

/** Dias antes do fim previsto em que o aviso passa a ser enviado. */
const SEND_BEFORE_DAYS = 3;
/** Quantos dias para tras ainda consideramos um tratamento "vencido" (grace). */
const OVERDUE_GRACE_DAYS = 30;
/** Quantos dias para frente criamos lembretes (para o worker/login encontrar). */
const LOOKAHEAD_DAYS = 10;
/** Intervalo entre envios para nao saturar a Evolution API. */
const SEND_GAP_MS = 300;

export type RefillProcessResult = {
  checked: number;
  created: number;
  expired: number;
  sent: number;
  failed: number;
  skipped: number;
  remaining: number;
  busy?: boolean;
  disabled?: boolean;
  errors?: string[];
};

type ExistingRefill = {
  id: number;
  customerId: number;
  eventDate: unknown;
  status: string;
  title: string;
  metadata: unknown;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Data (UTC) em formato YYYY-MM-DD. */
export function toDateKey(value: unknown): string {
  if (!value) return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
  }
  const raw = String(value);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";
  return `${parsed.getUTCFullYear()}-${pad(parsed.getUTCMonth() + 1)}-${pad(parsed.getUTCDate())}`;
}

function formatDateBR(dateKey: string): string {
  const parts = dateKey.split("-");
  if (parts.length !== 3) return "";
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function startOfUTCDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function parseMetadata(value: unknown): Record<string, any> {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, any>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function buildRefillMessage(input: {
  customerName?: string | null;
  medication?: string | null;
  endDate?: unknown;
}): string {
  const firstName =
    String(input.customerName || "")
      .trim()
      .split(/\s+/)[0] || "cliente";
  const medication = String(input.medication || "").trim() || "seu medicamento";
  const dateKey = toDateKey(input.endDate);
  const dateLabel = dateKey ? formatDateBR(dateKey) : "";

  return [
    `Olá, ${firstName}! 💊 Aqui é da Farma Francis.`,
    "",
    `Notamos que o seu medicamento *${medication}* está acabando${dateLabel ? ` (previsão: ${dateLabel})` : ""}.`,
    "",
    "Quer que a gente já separe a reposição para você? É só responder esta mensagem. 😊",
  ].join("\n");
}

export type RefillPriority = "critica" | "alta" | "media" | "baixa";

export function computeRefillPriority(endDate: Date, now: Date): RefillPriority {
  const daysLeft = Math.ceil((endDate.getTime() - now.getTime()) / 86_400_000);
  if (daysLeft <= 3) return "critica";
  if (daysLeft <= 7) return "alta";
  return "media";
}

export function refillKey(customerId: number, dateKey: string): string {
  return `${customerId}:${dateKey}`;
}

export function buildRefillTitle(medication?: string | null): string {
  return `${AUTO_REFILL_TITLE_PREFIX} ${String(medication || "").trim()}`.slice(0, 255);
}

/**
 * So avisamos clientes com telefone valido (nao-LID) e que nao estao
 * bloqueados/inativos. `whatsappOptIn` nao e exigido: e uma mensagem
 * transacional de reposicao para quem ja comprou.
 */
export function isEligibleRefillCustomer(input: {
  phone?: string | null;
  status?: string | null;
}): boolean {
  if (!normalizePhone(input.phone)) return false;
  if (input.status === "blocked" || input.status === "inactive") return false;
  return true;
}

/** Verdadeiro quando a data prevista ja entrou na janela de envio. */
export function isSendDue(eventDate: unknown, sendBeforeKey: string): boolean {
  const key = toDateKey(eventDate);
  return !!key && key <= sendBeforeKey;
}

/** Janelas de data usadas pela criacao e pelo envio (UTC). */
export function getRefillWindows(now = new Date()) {
  const today = startOfUTCDay(now);
  const sendBefore = addDays(today, SEND_BEFORE_DAYS + 1);
  return {
    today,
    windowStart: addDays(today, -OVERDUE_GRACE_DAYS),
    windowEnd: addDays(today, LOOKAHEAD_DAYS + 1),
    sendBefore,
    sendBeforeKey: toDateKey(sendBefore),
  };
}

function affectedRows(result: any): number {
  return Number(result?.affectedRows ?? result?.[0]?.affectedRows ?? 0);
}

/** Dono padrao para lembretes criados pelo worker (sem usuario logado). */
async function getSystemAgentId(): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, "admin"))
    .orderBy(users.id)
    .limit(1);
  return admin?.id ?? null;
}

export type RefillTreatmentInput = {
  id: number;
  customerId: number;
  medication: string | null;
  dataFimPrevisto: unknown;
  isActive: number;
  customerName?: string | null;
  customerPhone?: string | null;
  customerStatus?: string | null;
};

export type RefillReferencedTreatment = {
  id: number;
  isActive: number;
  dataFimPrevisto: unknown;
};

export type RefillPlanItem = {
  customerId: number;
  treatmentId: number;
  dateKey: string;
  /** A coluna reminders.event_date é DATE no modo Date do drizzle. */
  eventDate: Date;
  medication: string | null;
  title: string;
  message: string;
  priority: RefillPriority;
  metadata: Record<string, unknown>;
};

export type RefillPlan = {
  /** Lembretes pendentes/adiados de um ciclo que nao existe mais. */
  expireReminderIds: number[];
  /** Lembretes expirados que podem ser reaproveitados (telefone corrigido). */
  reuse: Array<RefillPlanItem & { reminderId: number }>;
  /** Lembretes que precisam ser inseridos. */
  create: RefillPlanItem[];
};

/**
 * Decisao pura (sem banco) do que fazer com os lembretes automaticos.
 *
 * Regras:
 *  - Mensagem unica por (cliente + dataFimPrevisto). Varios medicamentos com
 *    a mesma data nao geram varias mensagens.
 *  - Se o tratamento mudou de ciclo (nova compra / nova data) ou foi
 *    desativado, o lembrete pendente antigo e expirado.
 *  - Cliente sem telefone valido / bloqueado / inativo nao gera lembrete.
 *  - Um lembrete expirado pode ser reaproveitado para o mesmo ciclo quando o
 *    telefone do cliente for corrigido.
 */
export function planRefillReminders(input: {
  treatments: RefillTreatmentInput[];
  existing: ExistingRefill[];
  referencedTreatments: RefillReferencedTreatment[];
  now: Date;
}): RefillPlan {
  const referencedById = new Map(
    input.referencedTreatments.map(t => [t.id, t])
  );

  const expireReminderIds: number[] = [];
  const usableByKey = new Map<string, ExistingRefill>();

  for (const row of input.existing) {
    const meta = parseMetadata(row.metadata);
    const treatmentId = Number(meta.treatmentId);
    const treatment = Number.isFinite(treatmentId)
      ? referencedById.get(treatmentId)
      : undefined;

    if (row.status === "pendente" || row.status === "adiado") {
      const currentKey = treatment ? toDateKey(treatment.dataFimPrevisto) : "";
      const rowKey = toDateKey(row.eventDate);
      if (!treatment || treatment.isActive !== 1 || currentKey !== rowKey) {
        expireReminderIds.push(row.id);
        continue;
      }
    }

    const key = refillKey(row.customerId, toDateKey(row.eventDate));
    const current = usableByKey.get(key);
    // Prefere uma linha que NAO esta expirada (ex.: dispensado/pendente).
    if (!current || (current.status === "expirado" && row.status !== "expirado")) {
      usableByKey.set(key, row);
    }
  }

  const reuse: RefillPlan["reuse"] = [];
  const create: RefillPlan["create"] = [];
  const handledKeys = new Set<string>();

  for (const treatment of input.treatments) {
    if (treatment.isActive !== 1) continue;
    if (!treatment.dataFimPrevisto) continue;

    const endDate = new Date(treatment.dataFimPrevisto as any);
    if (Number.isNaN(endDate.getTime())) continue;

    const dateKey = toDateKey(endDate);
    if (!dateKey) continue;

    if (
      !isEligibleRefillCustomer({
        phone: treatment.customerPhone,
        status: treatment.customerStatus,
      })
    ) {
      continue;
    }

    const key = refillKey(treatment.customerId, dateKey);
    if (handledKeys.has(key)) continue;
    handledKeys.add(key);

    const found = usableByKey.get(key);
    if (found && found.status !== "expirado") continue;

    const item: RefillPlanItem = {
      customerId: treatment.customerId,
      treatmentId: treatment.id,
      dateKey,
      eventDate: endDate,
      medication: treatment.medication,
      title: buildRefillTitle(treatment.medication),
      message: buildRefillMessage({
        customerName: treatment.customerName,
        medication: treatment.medication,
        endDate,
      }),
      priority: computeRefillPriority(endDate, input.now),
      metadata: {
        source: "auto_refill",
        treatmentId: treatment.id,
        medicamento: treatment.medication,
        dataFimPrevisto: dateKey,
      },
    };

    if (found && found.status === "expirado") {
      reuse.push({ reminderId: found.id, ...item });
    } else {
      create.push(item);
    }
  }

  return { expireReminderIds, reuse, create };
}

export type RefillSendDecision =
  | { action: "send"; medication: string | null; endDate: unknown }
  | {
      action: "expire";
      reason:
        | "treatment_missing"
        | "treatment_inactive"
        | "invalid_phone"
        | "customer_blocked"
        | "customer_inactive";
    };

/**
 * Decisao pura antes de enviar um lembrete (sem banco).
 * Garante que nunca mandamos mensagem para tratamento removido/desativado,
 * telefone invalido (LID) ou cliente bloqueado/inativo.
 */
export function decideRefillSend(input: {
  customerPhone?: string | null;
  customerStatus?: string | null;
  hasTreatmentReference: boolean;
  treatment?: {
    isActive: number;
    medication: string | null;
    dataFimPrevisto: unknown;
  } | null;
  fallbackEndDate?: unknown;
}): RefillSendDecision {
  if (input.hasTreatmentReference) {
    if (!input.treatment) return { action: "expire", reason: "treatment_missing" };
    if (input.treatment.isActive !== 1) {
      return { action: "expire", reason: "treatment_inactive" };
    }
  }

  if (!normalizePhone(input.customerPhone)) {
    return { action: "expire", reason: "invalid_phone" };
  }
  if (input.customerStatus === "blocked") {
    return { action: "expire", reason: "customer_blocked" };
  }
  if (input.customerStatus === "inactive") {
    return { action: "expire", reason: "customer_inactive" };
  }

  return {
    action: "send",
    medication: input.treatment?.medication ?? null,
    endDate: input.treatment?.dataFimPrevisto ?? input.fallbackEndDate,
  };
}

/**
 * Cria/atualiza os lembretes automaticos para tratamentos que estao acabando.
 * Nao envia nada. Retorna quantos foram checados/criados/expirados.
 */
export async function ensureRefillReminders(options: {
  agentId: number;
  customerId?: number;
}): Promise<{ checked: number; created: number; expired: number }> {
  const db = await getDb();
  if (!db) return { checked: 0, created: 0, expired: 0 };

  const now = new Date();
  const { windowStart, windowEnd } = getRefillWindows(now);

  const conditions: any[] = [
    eq(customerTreatments.isActive, 1),
    gte(customerTreatments.dataFimPrevisto, windowStart),
    lte(customerTreatments.dataFimPrevisto, windowEnd),
  ];
  if (options.customerId) {
    conditions.push(eq(customerTreatments.customerId, options.customerId));
  }

  const treatments = await db
    .select({
      id: customerTreatments.id,
      customerId: customerTreatments.customerId,
      medication: customerTreatments.nomeMedicamento,
      dataFimPrevisto: customerTreatments.dataFimPrevisto,
      isActive: customerTreatments.isActive,
      customerName: customers.name,
      customerPhone: customers.phone,
      customerStatus: customers.status,
    })
    .from(customerTreatments)
    .innerJoin(customers, eq(customerTreatments.customerId, customers.id))
    .where(and(...conditions));

  if (treatments.length === 0) {
    return { checked: 0, created: 0, expired: 0 };
  }

  const customerIds = Array.from(new Set(treatments.map(t => t.customerId)));

  const existing: ExistingRefill[] = await db
    .select({
      id: reminders.id,
      customerId: reminders.customerId,
      eventDate: reminders.eventDate,
      status: reminders.status,
      title: reminders.title,
      metadata: reminders.metadata,
    })
    .from(reminders)
    .where(
      and(
        inArray(reminders.customerId, customerIds),
        eq(reminders.type, "medicamento_vencendo"),
        like(reminders.title, `${AUTO_REFILL_TITLE_PREFIX}%`)
      )
    );

  // Busca os tratamentos referenciados pelos lembretes existentes para detectar
  // ciclos antigos (mudou dataFimPrevisto) ou tratamentos desativados.
  const referencedIds = Array.from(
    new Set(
      existing
        .map(r => Number(parseMetadata(r.metadata).treatmentId))
        .filter((id): id is number => Number.isFinite(id) && id > 0)
    )
  );

  const referencedTreatments =
    referencedIds.length > 0
      ? await db
          .select({
            id: customerTreatments.id,
            customerId: customerTreatments.customerId,
            isActive: customerTreatments.isActive,
            dataFimPrevisto: customerTreatments.dataFimPrevisto,
          })
          .from(customerTreatments)
          .where(inArray(customerTreatments.id, referencedIds))
      : [];

  const plan = planRefillReminders({
    treatments,
    existing,
    referencedTreatments,
    now,
  });

  for (const id of plan.expireReminderIds) {
    await db
      .update(reminders)
      .set({ status: "expirado", updatedAt: now })
      .where(eq(reminders.id, id));
  }

  for (const item of plan.reuse) {
    // Telefone pode ter sido corrigido depois; reaproveita a linha.
    await db
      .update(reminders)
      .set({
        title: item.title,
        description: item.message,
        priority: item.priority,
        status: "pendente",
        eventDate: item.eventDate,
        daysBefore: SEND_BEFORE_DAYS,
        snoozedUntil: null,
        dismissedAt: null,
        metadata: item.metadata,
        updatedAt: now,
      })
      .where(eq(reminders.id, item.reminderId));
  }

  for (const item of plan.create) {
    await db.insert(reminders).values({
      agentId: options.agentId,
      customerId: item.customerId,
      type: "medicamento_vencendo",
      priority: item.priority,
      title: item.title,
      description: item.message,
      eventDate: item.eventDate,
      daysBefore: SEND_BEFORE_DAYS,
      metadata: item.metadata,
      status: "pendente",
    });
  }

  return {
    checked: treatments.length,
    created: plan.reuse.length + plan.create.length,
    expired: plan.expireReminderIds.length,
  };
}

/**
 * Envia os lembretes automaticos que ja chegaram na janela de envio.
 * Reivindica cada linha antes de enviar (idempotente entre worker/login).
 */
export async function sendDueRefillReminders(options: {
  maxSends?: number;
} = {}): Promise<{
  sent: number;
  failed: number;
  skipped: number;
  remaining: number;
  errors: string[];
}> {
  const db = await getDb();
  if (!db) {
    return { sent: 0, failed: 0, skipped: 0, remaining: 0, errors: ["Database not available"] };
  }

  const maxSends = Math.max(1, Math.min(50, options.maxSends ?? 10));
  const now = new Date();
  const { sendBefore } = getRefillWindows(now);

  // Recupera claims antigos (processo caiu entre o claim e o envio).
  // O claim usa status "adiado" + snoozedUntil no futuro; se expirou, volta
  // para "pendente" e sera tentado novamente.
  try {
    await db
      .update(reminders)
      .set({ status: "pendente", snoozedUntil: null, updatedAt: now })
      .where(
        and(
          eq(reminders.type, "medicamento_vencendo"),
          eq(reminders.status, "adiado"),
          like(reminders.title, `${AUTO_REFILL_TITLE_PREFIX}%`),
          lte(reminders.snoozedUntil, now)
        )
      );
  } catch (recoverErr) {
    console.warn("[RefillReminder] falha ao recuperar claims antigos:", recoverErr);
  }

  const due = await db
    .select({
      id: reminders.id,
      customerId: reminders.customerId,
      eventDate: reminders.eventDate,
      description: reminders.description,
      metadata: reminders.metadata,
      customerName: customers.name,
      customerPhone: customers.phone,
      customerStatus: customers.status,
    })
    .from(reminders)
    .innerJoin(customers, eq(reminders.customerId, customers.id))
    .where(
      and(
        eq(reminders.type, "medicamento_vencendo"),
        eq(reminders.status, "pendente"),
        like(reminders.title, `${AUTO_REFILL_TITLE_PREFIX}%`),
        lte(reminders.eventDate, sendBefore)
      )
    )
    .orderBy(reminders.eventDate)
    .limit(maxSends + 1);

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const row of due.slice(0, maxSends)) {
    const treatmentId = Number(parseMetadata(row.metadata).treatmentId);
    const hasTreatmentReference =
      Number.isFinite(treatmentId) && treatmentId > 0;

    let treatment: {
      isActive: number;
      medication: string | null;
      dataFimPrevisto: unknown;
    } | null = null;

    if (hasTreatmentReference) {
      const [found] = await db
        .select({
          id: customerTreatments.id,
          medication: customerTreatments.nomeMedicamento,
          dataFimPrevisto: customerTreatments.dataFimPrevisto,
          isActive: customerTreatments.isActive,
        })
        .from(customerTreatments)
        .where(eq(customerTreatments.id, treatmentId))
        .limit(1);
      treatment = found ?? null;
    }

    const decision = decideRefillSend({
      customerPhone: row.customerPhone,
      customerStatus: row.customerStatus,
      hasTreatmentReference,
      treatment,
      fallbackEndDate: row.eventDate,
    });

    if (decision.action === "expire") {
      const claim = await db
        .update(reminders)
        .set({ status: "expirado", updatedAt: now })
        .where(and(eq(reminders.id, row.id), eq(reminders.status, "pendente")));
      if (affectedRows(claim) > 0) skipped += 1;
      continue;
    }

    const phone = normalizePhone(row.customerPhone);

    // Claim atomico: so um processo envia esta linha. Usamos "adiado" por
    // poucos minutos para que uma queda entre claim e envio seja recuperada
    // no proximo run (o recovery acima devolve para "pendente").
    const claimUntil = new Date(now.getTime() + 10 * 60 * 1000);
    const claim = await db
      .update(reminders)
      .set({
        status: "adiado",
        snoozedUntil: claimUntil,
        updatedAt: now,
      })
      .where(and(eq(reminders.id, row.id), eq(reminders.status, "pendente")));

    if (affectedRows(claim) <= 0) {
      skipped += 1;
      continue;
    }

    const message = buildRefillMessage({
      customerName: row.customerName,
      medication: decision.medication || "seu medicamento",
      endDate: decision.endDate,
    });

    try {
      const result = await sendWhatsAppMessage({ to: phone, message });
      const meta = parseMetadata(row.metadata);
      await db
        .update(reminders)
        .set({
          status: "dispensado",
          dismissedAt: new Date(),
          snoozedUntil: null,
          metadata: {
            ...meta,
            autoSentAt: new Date().toISOString(),
            messageId: result?.messageId ?? null,
          },
          updatedAt: new Date(),
        })
        .where(eq(reminders.id, row.id));
      sent += 1;
      console.log(
        `[RefillReminder] ✅ enviado | customer=${row.customerId} reminder=${row.id}`
      );
    } catch (err) {
      failed += 1;
      const messageText = (err as Error)?.message || String(err);
      errors.push(messageText.slice(0, 200));
      console.error(
        `[RefillReminder] ❌ falha | customer=${row.customerId} reminder=${row.id}:`,
        messageText
      );

      // Devolve para a fila para tentar novamente no proximo login/worker.
      try {
        await db
          .update(reminders)
          .set({
            status: "pendente",
            dismissedAt: null,
            snoozedUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(reminders.id, row.id));
      } catch (revertErr) {
        console.error("[RefillReminder] falha ao reverter lembrete:", revertErr);
      }
    }

    if (SEND_GAP_MS > 0) {
      await new Promise(resolve => setTimeout(resolve, SEND_GAP_MS));
    }
  }

  const [remainingRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(reminders)
    .where(
      and(
        eq(reminders.type, "medicamento_vencendo"),
        eq(reminders.status, "pendente"),
        like(reminders.title, `${AUTO_REFILL_TITLE_PREFIX}%`),
        lte(reminders.eventDate, sendBefore)
      )
    );

  return {
    sent,
    failed,
    skipped,
    remaining: Number(remainingRow?.count ?? 0),
    errors,
  };
}

let processing = false;

/**
 * Fluxo completo: garante os lembretes do ciclo e envia os que venceram.
 * Chamado no login (ReminderLoginProvider) e pelo worker periodico.
 */
export async function processRefillReminders(options: {
  agentId?: number | null;
  customerId?: number;
  maxSends?: number;
  createOnly?: boolean;
} = {}): Promise<RefillProcessResult> {
  if (processing) {
    return {
      checked: 0,
      created: 0,
      expired: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
      remaining: 0,
      busy: true,
    };
  }

  processing = true;
  try {
    const ownerId = options.agentId ?? (await getSystemAgentId());

    const ensured = ownerId
      ? await ensureRefillReminders({
          agentId: ownerId,
          customerId: options.customerId,
        })
      : { checked: 0, created: 0, expired: 0 };

    if (!ownerId) {
      console.warn(
        "[RefillReminder] nenhum usuario admin encontrado; lembretes novos nao serao criados"
      );
    }

    if (options.createOnly || process.env.REFILL_AUTO_SEND === "false") {
      return {
        ...ensured,
        sent: 0,
        failed: 0,
        skipped: 0,
        remaining: 0,
        disabled: true,
      };
    }

    const sendResult = await sendDueRefillReminders({
      maxSends: options.maxSends ?? 10,
    });

    return { ...ensured, ...sendResult };
  } catch (err) {
    console.error("[RefillReminder] process failed:", err);
    return {
      checked: 0,
      created: 0,
      expired: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
      remaining: 0,
      errors: [(err as Error)?.message || String(err)],
    };
  } finally {
    processing = false;
  }
}

/**
 * Hora local (America/Sao_Paulo) para o worker nao mandar mensagem de
 * madrugada. O disparo pelo login nao usa este limite: e uma acao do
 * atendente.
 */
function currentHourSaoPaulo(): number {
  try {
    const formatted = new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      hour: "2-digit",
      hour12: false,
    }).format(new Date());
    return Number(formatted.replace(/\D/g, "")) || 0;
  } catch {
    return new Date().getHours();
  }
}

function isWorkerSendWindow(): boolean {
  const hour = currentHourSaoPaulo();
  return hour >= 8 && hour < 20;
}

let refillTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Worker de seguranca: envia mesmo se ninguem abrir o sistema.
 * Pode ser desligado com REFILL_REMINDER_WORKER=false.
 * Fora do horario comercial (8h-20h BRT) apenas cria os lembretes, sem enviar.
 */
export function startRefillReminderWorker(intervalMinutes = 30): void {
  if (refillTimer || process.env.REFILL_REMINDER_WORKER === "false") return;

  const run = async () => {
    try {
      const result = await processRefillReminders({
        maxSends: 25,
        createOnly: !isWorkerSendWindow(),
      });
      if (result.created > 0 || result.sent > 0 || result.failed > 0) {
        console.log(
          `[RefillReminder] worker | created=${result.created} sent=${result.sent} failed=${result.failed} remaining=${result.remaining}`
        );
      }
    } catch (err) {
      console.error("[RefillReminder] worker failed:", err);
    }
  };

  void run();
  refillTimer = setInterval(run, Math.max(5, intervalMinutes) * 60 * 1000);
  console.log(`[RefillReminder] worker started (every ${intervalMinutes}m)`);
}

export function stopRefillReminderWorker(): void {
  if (refillTimer) {
    clearInterval(refillTimer);
    refillTimer = null;
  }
}
