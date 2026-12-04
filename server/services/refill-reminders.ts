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

function priorityFor(endDate: Date, now: Date): "critica" | "alta" | "media" | "baixa" {
  const daysLeft = Math.ceil((endDate.getTime() - now.getTime()) / 86_400_000);
  if (daysLeft <= 3) return "critica";
  if (daysLeft <= 7) return "alta";
  return "media";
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
  const today = startOfUTCDay(now);
  const windowStart = addDays(today, -OVERDUE_GRACE_DAYS);
  const windowEnd = addDays(today, LOOKAHEAD_DAYS + 1);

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

  const referencedById = new Map(referencedTreatments.map(t => [t.id, t]));

  let expired = 0;
  const usableByKey = new Map<string, ExistingRefill>();

  for (const row of existing) {
    const meta = parseMetadata(row.metadata);
    const treatmentId = Number(meta.treatmentId);
    const treatment = Number.isFinite(treatmentId)
      ? referencedById.get(treatmentId)
      : undefined;

    // Lembrete antigo (tratamento mudou de ciclo / foi desativado): expira para
    // nao enviar uma mensagem com informacao desatualizada.
    if (row.status === "pendente" || row.status === "adiado") {
      const currentKey = treatment ? toDateKey(treatment.dataFimPrevisto) : "";
      const rowKey = toDateKey(row.eventDate);
      if (!treatment || treatment.isActive !== 1 || currentKey !== rowKey) {
        await db
          .update(reminders)
          .set({ status: "expirado", updatedAt: now })
          .where(eq(reminders.id, row.id));
        expired += 1;
        continue;
      }
    }

    const key = `${row.customerId}:${toDateKey(row.eventDate)}`;
    const current = usableByKey.get(key);
    // Prefere uma linha que NAO esta expirada (ex.: dispensado/pendente).
    if (!current || (current.status === "expirado" && row.status !== "expirado")) {
      usableByKey.set(key, row);
    }
  }

  let created = 0;
  // Um cliente pode ter mais de um medicamento com a mesma data prevista.
  // Nesse caso enviamos apenas UMA mensagem (o texto cita o medicamento do
  // primeiro tratamento) para nao mandar varias mensagens no mesmo dia.
  const handledKeys = new Set<string>();

  for (const treatment of treatments) {
    if (!treatment.dataFimPrevisto) continue;

    const endDate = new Date(treatment.dataFimPrevisto as any);
    if (Number.isNaN(endDate.getTime())) continue;

    const dateKey = toDateKey(endDate);
    if (!dateKey) continue;

    // Telefone invalido/LID: nao cria lembrete (seria impossivel enviar).
    if (!normalizePhone(treatment.customerPhone)) continue;
    if (
      treatment.customerStatus === "blocked" ||
      treatment.customerStatus === "inactive"
    ) {
      continue;
    }

    const key = `${treatment.customerId}:${dateKey}`;
    if (handledKeys.has(key)) continue;
    handledKeys.add(key);

    const found = usableByKey.get(key);

    if (found && found.status !== "expirado") continue;

    const message = buildRefillMessage({
      customerName: treatment.customerName,
      medication: treatment.medication,
      endDate,
    });

    const metadata = {
      source: "auto_refill",
      treatmentId: treatment.id,
      medicamento: treatment.medication,
      dataFimPrevisto: dateKey,
    };

    if (found && found.status === "expirado") {
      // Telefone pode ter sido corrigido depois; reaproveita a linha.
      await db
        .update(reminders)
        .set({
          title: `${AUTO_REFILL_TITLE_PREFIX} ${treatment.medication}`.slice(0, 255),
          description: message,
          priority: priorityFor(endDate, now),
          status: "pendente",
          eventDate: dateKey,
          daysBefore: SEND_BEFORE_DAYS,
          snoozedUntil: null,
          dismissedAt: null,
          metadata,
          updatedAt: now,
        })
        .where(eq(reminders.id, found.id));
      created += 1;
      continue;
    }

    await db.insert(reminders).values({
      agentId: options.agentId,
      customerId: treatment.customerId,
      type: "medicamento_vencendo",
      priority: priorityFor(endDate, now),
      title: `${AUTO_REFILL_TITLE_PREFIX} ${treatment.medication}`.slice(0, 255),
      description: message,
      eventDate: dateKey,
      daysBefore: SEND_BEFORE_DAYS,
      metadata,
      status: "pendente",
    });
    created += 1;
  }

  return { checked: treatments.length, created, expired };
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
  const today = startOfUTCDay(now);
  // reminders.event_date e uma coluna DATE (string YYYY-MM-DD no drizzle).
  const sendBefore = toDateKey(addDays(today, SEND_BEFORE_DAYS + 1));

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
    let medication: string | null = null;
    let endDate: unknown = row.eventDate;

    if (Number.isFinite(treatmentId) && treatmentId > 0) {
      const [treatment] = await db
        .select({
          id: customerTreatments.id,
          medication: customerTreatments.nomeMedicamento,
          dataFimPrevisto: customerTreatments.dataFimPrevisto,
          isActive: customerTreatments.isActive,
        })
        .from(customerTreatments)
        .where(eq(customerTreatments.id, treatmentId))
        .limit(1);

      if (!treatment || treatment.isActive !== 1) {
        const claim = await db
          .update(reminders)
          .set({ status: "expirado", updatedAt: now })
          .where(and(eq(reminders.id, row.id), eq(reminders.status, "pendente")));
        if (affectedRows(claim) > 0) skipped += 1;
        continue;
      }

      medication = treatment.medication;
      endDate = treatment.dataFimPrevisto;
    }

    const phone = normalizePhone(row.customerPhone);
    if (
      !phone ||
      row.customerStatus === "blocked" ||
      row.customerStatus === "inactive"
    ) {
      const claim = await db
        .update(reminders)
        .set({ status: "expirado", updatedAt: now })
        .where(and(eq(reminders.id, row.id), eq(reminders.status, "pendente")));
      if (affectedRows(claim) > 0) skipped += 1;
      continue;
    }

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
      medication: medication || "seu medicamento",
      endDate,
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
