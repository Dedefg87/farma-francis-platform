import { describe, it, expect } from "vitest";
import {
  buildRefillMessage,
  buildRefillTitle,
  computeRefillPriority,
  decideRefillSend,
  getRefillWindows,
  isEligibleRefillCustomer,
  isSendDue,
  parseMetadata,
  planRefillReminders,
  refillKey,
  toDateKey,
  type RefillPlan,
  type RefillReminderInput,
  type RefillTreatmentInput,
} from "./services/refill-reminders";

const PHONE = "5511999999999"; // 13 dígitos, válido
const LID = "123456789012345@lid"; // não é telefone real
const NOW = new Date("2026-12-01T12:00:00.000Z");

function treatment(
  overrides: Partial<RefillTreatmentInput> = {}
): RefillTreatmentInput {
  return {
    id: 1,
    customerId: 10,
    medication: "Losartana 50mg",
    dataFimPrevisto: new Date("2026-12-03T00:00:00.000Z"),
    isActive: 1,
    customerName: "Maria Aparecida Silva",
    customerPhone: PHONE,
    customerStatus: "active",
    ...overrides,
  };
}

function reminder(
  overrides: Partial<RefillReminderInput> = {}
): RefillReminderInput {
  return {
    id: 100,
    customerId: 10,
    eventDate: new Date("2026-12-03T00:00:00.000Z"),
    status: "pendente",
    title: buildRefillTitle("Losartana 50mg"),
    metadata: { source: "auto_refill", treatmentId: 1 },
    ...overrides,
  };
}

/** Simula o banco em memória para testar o fluxo completo login -> envio. */
type MemReminder = {
  id: number;
  customerId: number;
  eventDate: Date;
  status: string;
  title: string;
  description?: string | null;
  metadata: any;
};

function applyPlan(reminders: MemReminder[], plan: RefillPlan): void {
  let nextId = reminders.reduce((max, r) => Math.max(max, r.id), 0) + 1;
  const byId = new Map(reminders.map(r => [r.id, r]));

  for (const id of plan.expireReminderIds) {
    const row = byId.get(id);
    if (row) row.status = "expirado";
  }
  for (const item of plan.reuse) {
    const row = byId.get(item.reminderId);
    if (!row) continue;
    row.status = "pendente";
    row.eventDate = item.eventDate;
    row.title = item.title;
    row.description = item.message;
    row.metadata = item.metadata;
  }
  for (const item of plan.create) {
    const row: MemReminder = {
      id: nextId++,
      customerId: item.customerId,
      eventDate: item.eventDate,
      status: "pendente",
      title: item.title,
      description: item.message,
      metadata: item.metadata,
    };
    reminders.push(row);
    byId.set(row.id, row);
  }
}

function runLogin(state: {
  treatments: RefillTreatmentInput[];
  reminders: MemReminder[];
  now: Date;
}) {
  const existing: RefillReminderInput[] = state.reminders.map(r => ({
    id: r.id,
    customerId: r.customerId,
    eventDate: r.eventDate,
    status: r.status,
    title: r.title,
    metadata: r.metadata,
  }));

  const referenced = state.treatments
    .filter(t =>
      state.reminders.some(
        r => Number(parseMetadata(r.metadata).treatmentId) === t.id
      )
    )
    .map(t => ({
      id: t.id,
      isActive: t.isActive,
      dataFimPrevisto: t.dataFimPrevisto,
    }));

  const plan = planRefillReminders({
    treatments: state.treatments,
    existing,
    referencedTreatments: referenced,
    now: state.now,
  });
  applyPlan(state.reminders, plan);

  const windows = getRefillWindows(state.now);
  const sent: MemReminder[] = [];

  for (const row of state.reminders) {
    if (row.status !== "pendente") continue;
    if (!isSendDue(row.eventDate, windows.sendBeforeKey)) continue;

    const treatmentId = Number(parseMetadata(row.metadata).treatmentId);
    const hasReference = Number.isFinite(treatmentId) && treatmentId > 0;
    const current = hasReference
      ? state.treatments.find(t => t.id === treatmentId) || null
      : null;

    const decision = decideRefillSend({
      customerPhone: current?.customerPhone,
      customerStatus: current?.customerStatus,
      hasTreatmentReference: hasReference,
      treatment: current
        ? {
            isActive: current.isActive,
            medication: current.medication,
            dataFimPrevisto: current.dataFimPrevisto,
          }
        : null,
      fallbackEndDate: row.eventDate,
    });

    if (decision.action === "expire") {
      row.status = "expirado";
      continue;
    }

    row.status = "dispensado";
    sent.push(row);
  }

  return { plan, sent };
}

describe("refill reminders - datas e mensagem", () => {
  it("normaliza data em YYYY-MM-DD (UTC)", () => {
    expect(toDateKey("2026-12-03")).toBe("2026-12-03");
    expect(toDateKey(new Date("2026-12-03T00:00:00.000Z"))).toBe("2026-12-03");
    expect(toDateKey(new Date("2026-12-03T23:59:59.000Z"))).toBe("2026-12-03");
    expect(toDateKey(null)).toBe("");
    expect(toDateKey("data-invalida")).toBe("");
  });

  it("monta a mensagem com nome, medicamento e previsão", () => {
    const message = buildRefillMessage({
      customerName: "Maria Aparecida Silva",
      medication: "Losartana 50mg",
      endDate: "2026-12-10",
    });

    expect(message).toContain("Olá, Maria!");
    expect(message).toContain("*Losartana 50mg*");
    expect(message).toContain("10/12/2026");
    expect(message).toContain("reposição");
    expect(message).toContain("responder esta mensagem");
  });

  it("usa fallback quando não há nome/medicamento", () => {
    const message = buildRefillMessage({
      customerName: null,
      medication: "",
      endDate: null,
    });

    expect(message).toContain("Olá, cliente!");
    expect(message).toContain("*seu medicamento*");
  });

  it("faz parse do metadata JSON (string, objeto e inválido)", () => {
    expect(parseMetadata('{"treatmentId":7}')).toEqual({ treatmentId: 7 });
    expect(parseMetadata({ source: "auto_refill" })).toEqual({
      source: "auto_refill",
    });
    expect(parseMetadata("nao-e-json")).toEqual({});
    expect(parseMetadata(null)).toEqual({});
  });

  it("calcula a prioridade pelo tempo restante", () => {
    expect(computeRefillPriority(new Date("2026-12-03T00:00:00.000Z"), NOW)).toBe(
      "critica"
    );
    expect(computeRefillPriority(new Date("2026-12-05T00:00:00.000Z"), NOW)).toBe(
      "alta"
    );
    expect(computeRefillPriority(new Date("2026-12-10T00:00:00.000Z"), NOW)).toBe(
      "media"
    );
  });

  it("limita o título a 255 caracteres", () => {
    const title = buildRefillTitle("X".repeat(400));
    expect(title.length).toBe(255);
    expect(title.startsWith("[AUTO] Reposicao:")).toBe(true);
  });
});

describe("refill reminders - janela de envio e elegibilidade", () => {
  it("envia a partir de 3 dias antes (com 1 dia de folga) e aceita atrasados", () => {
    const { sendBeforeKey } = getRefillWindows(NOW); // hoje 01/12 -> 05/12

    expect(sendBeforeKey).toBe("2026-12-05");
    expect(isSendDue("2026-12-03", sendBeforeKey)).toBe(true);
    expect(isSendDue("2026-12-05", sendBeforeKey)).toBe(true);
    expect(isSendDue("2026-12-06", sendBeforeKey)).toBe(false);
    expect(isSendDue("2026-11-01", sendBeforeKey)).toBe(true);
    expect(isSendDue(null, sendBeforeKey)).toBe(false);
  });

  it("aceita telefone válido e recusa LID/vazio/bloqueado/inativo", () => {
    expect(isEligibleRefillCustomer({ phone: PHONE, status: "active" })).toBe(
      true
    );
    expect(
      isEligibleRefillCustomer({ phone: "(11) 99999-9999", status: "active" })
    ).toBe(true); // normaliza para 13 dígitos
    expect(isEligibleRefillCustomer({ phone: LID, status: "active" })).toBe(
      false
    );
    expect(isEligibleRefillCustomer({ phone: "", status: "active" })).toBe(false);
    expect(isEligibleRefillCustomer({ phone: null, status: "active" })).toBe(
      false
    );
    expect(isEligibleRefillCustomer({ phone: PHONE, status: "blocked" })).toBe(
      false
    );
    expect(isEligibleRefillCustomer({ phone: PHONE, status: "inactive" })).toBe(
      false
    );
  });

  it("decide expirar em tratamento removido/inativo, telefone e status", () => {
    expect(
      decideRefillSend({
        customerPhone: PHONE,
        customerStatus: "active",
        hasTreatmentReference: true,
        treatment: null,
      })
    ).toEqual({ action: "expire", reason: "treatment_missing" });

    expect(
      decideRefillSend({
        customerPhone: PHONE,
        customerStatus: "active",
        hasTreatmentReference: true,
        treatment: {
          isActive: 0,
          medication: "X",
          dataFimPrevisto: NOW,
        },
      })
    ).toEqual({ action: "expire", reason: "treatment_inactive" });

    expect(
      decideRefillSend({
        customerPhone: LID,
        customerStatus: "active",
        hasTreatmentReference: false,
      })
    ).toEqual({ action: "expire", reason: "invalid_phone" });

    expect(
      decideRefillSend({
        customerPhone: PHONE,
        customerStatus: "blocked",
        hasTreatmentReference: false,
      })
    ).toEqual({ action: "expire", reason: "customer_blocked" });

    expect(
      decideRefillSend({
        customerPhone: PHONE,
        customerStatus: "inactive",
        hasTreatmentReference: false,
      })
    ).toEqual({ action: "expire", reason: "customer_inactive" });
  });

  it("decide enviar com dados atuais do tratamento", () => {
    const end = new Date("2026-12-04T00:00:00.000Z");
    expect(
      decideRefillSend({
        customerPhone: PHONE,
        customerStatus: "active",
        hasTreatmentReference: true,
        treatment: {
          isActive: 1,
          medication: "Dipirona",
          dataFimPrevisto: end,
        },
      })
    ).toEqual({ action: "send", medication: "Dipirona", endDate: end });
  });

  it("decide enviar usando fallback quando não há referência de tratamento", () => {
    const fallback = new Date("2026-12-02T00:00:00.000Z");
    expect(
      decideRefillSend({
        customerPhone: PHONE,
        customerStatus: "active",
        hasTreatmentReference: false,
        fallbackEndDate: fallback,
      })
    ).toEqual({ action: "send", medication: null, endDate: fallback });
  });
});

describe("refill reminders - plano (sem banco)", () => {
  it("cria um lembrete para tratamento elegível dentro da janela", () => {
    const plan = planRefillReminders({
      treatments: [treatment()],
      existing: [],
      referencedTreatments: [],
      now: NOW,
    });

    expect(plan.create).toHaveLength(1);
    expect(plan.reuse).toHaveLength(0);
    expect(plan.expireReminderIds).toHaveLength(0);
    expect(plan.create[0]).toMatchObject({
      customerId: 10,
      treatmentId: 1,
      dateKey: "2026-12-03",
      medication: "Losartana 50mg",
      priority: "critica",
    });
    expect(plan.create[0].message).toContain("Losartana 50mg");
    expect(plan.create[0].metadata).toMatchObject({
      source: "auto_refill",
      treatmentId: 1,
    });
  });

  it("não duplica quando já existe lembrete pendente para o mesmo ciclo", () => {
    const plan = planRefillReminders({
      treatments: [treatment()],
      existing: [reminder()],
      referencedTreatments: [
        {
          id: 1,
          isActive: 1,
          dataFimPrevisto: new Date("2026-12-03T00:00:00.000Z"),
        },
      ],
      now: NOW,
    });

    expect(plan.create).toHaveLength(0);
    expect(plan.reuse).toHaveLength(0);
    expect(plan.expireReminderIds).toHaveLength(0);
  });

  it("não reenvia quando já foi dispensado neste ciclo", () => {
    const plan = planRefillReminders({
      treatments: [treatment()],
      existing: [reminder({ status: "dispensado" })],
      referencedTreatments: [
        {
          id: 1,
          isActive: 1,
          dataFimPrevisto: new Date("2026-12-03T00:00:00.000Z"),
        },
      ],
      now: NOW,
    });

    expect(plan.create).toHaveLength(0);
    expect(plan.reuse).toHaveLength(0);
  });

  it("expira o ciclo antigo e cria o novo quando a data muda", () => {
    const plan = planRefillReminders({
      treatments: [
        treatment({ dataFimPrevisto: new Date("2026-12-10T00:00:00.000Z") }),
      ],
      existing: [reminder()], // aponta para 03/12
      referencedTreatments: [
        {
          id: 1,
          isActive: 1,
          dataFimPrevisto: new Date("2026-12-10T00:00:00.000Z"),
        },
      ],
      now: NOW,
    });

    expect(plan.expireReminderIds).toEqual([100]);
    expect(plan.create).toHaveLength(1);
    expect(plan.create[0].dateKey).toBe("2026-12-10");
  });

  it("expira o lembrete de tratamento desativado e não cria outro", () => {
    const plan = planRefillReminders({
      treatments: [treatment({ isActive: 0 })],
      existing: [reminder()],
      referencedTreatments: [
        {
          id: 1,
          isActive: 0,
          dataFimPrevisto: new Date("2026-12-03T00:00:00.000Z"),
        },
      ],
      now: NOW,
    });

    expect(plan.expireReminderIds).toEqual([100]);
    expect(plan.create).toHaveLength(0);
    expect(plan.reuse).toHaveLength(0);
  });

  it("reaproveita lembrete expirado quando o telefone foi corrigido", () => {
    const plan = planRefillReminders({
      treatments: [treatment()],
      existing: [reminder({ status: "expirado" })],
      referencedTreatments: [
        {
          id: 1,
          isActive: 1,
          dataFimPrevisto: new Date("2026-12-03T00:00:00.000Z"),
        },
      ],
      now: NOW,
    });

    expect(plan.reuse).toHaveLength(1);
    expect(plan.reuse[0].reminderId).toBe(100);
    expect(plan.create).toHaveLength(0);
  });

  it("ignora telefone LID, telefone vazio e cliente bloqueado/inativo", () => {
    const plan = planRefillReminders({
      treatments: [
        treatment({ id: 1, customerId: 1, customerPhone: LID }),
        treatment({ id: 2, customerId: 2, customerPhone: "" }),
        treatment({ id: 3, customerId: 3, customerStatus: "blocked" }),
        treatment({ id: 4, customerId: 4, customerStatus: "inactive" }),
      ],
      existing: [],
      referencedTreatments: [],
      now: NOW,
    });

    expect(plan.create).toHaveLength(0);
  });

  it("envia apenas uma mensagem para vários medicamentos no mesmo dia", () => {
    const plan = planRefillReminders({
      treatments: [
        treatment({ id: 1, medication: "Losartana" }),
        treatment({ id: 2, medication: "Metformina" }),
      ],
      existing: [],
      referencedTreatments: [],
      now: NOW,
    });

    expect(plan.create).toHaveLength(1);
    expect(plan.create[0].dateKey).toBe("2026-12-03");
  });

  it("cria um lembrete por cliente em datas diferentes", () => {
    const plan = planRefillReminders({
      treatments: [
        treatment({ id: 1, customerId: 10 }),
        treatment({
          id: 2,
          customerId: 20,
          dataFimPrevisto: new Date("2026-12-03T00:00:00.000Z"),
        }),
      ],
      existing: [],
      referencedTreatments: [],
      now: NOW,
    });

    expect(plan.create).toHaveLength(2);
    expect(new Set(plan.create.map(i => i.customerId))).toEqual(
      new Set([10, 20])
    );
  });

  it("ignora tratamento sem data ou com data inválida", () => {
    const plan = planRefillReminders({
      treatments: [
        treatment({ id: 1, dataFimPrevisto: null }),
        treatment({ id: 2, dataFimPrevisto: "data-invalida" }),
      ],
      existing: [],
      referencedTreatments: [],
      now: NOW,
    });

    expect(plan.create).toHaveLength(0);
  });
});

describe("refill reminders - simulação de ciclos reais", () => {
  it("envia uma vez, não reenvia no mesmo dia e cria novo aviso na próxima compra", () => {
    const state = {
      treatments: [treatment()],
      reminders: [] as MemReminder[],
      now: NOW,
    };

    // 1º login: medicamento acaba em 2 dias -> envia 1 mensagem.
    const first = runLogin(state);
    expect(first.sent).toHaveLength(1);
    expect(first.sent[0].description).toContain("Losartana 50mg");
    expect(state.reminders).toHaveLength(1);
    expect(state.reminders[0].status).toBe("dispensado");

    // 2º login no mesmo dia: nada é reenviado.
    const second = runLogin({ ...state, now: new Date("2026-12-01T18:00:00.000Z") });
    expect(second.sent).toHaveLength(0);
    expect(state.reminders).toHaveLength(1);

    // Nova compra: data prevista passa para 10/01/2027.
    state.treatments[0] = treatment({
      dataFimPrevisto: new Date("2027-01-10T00:00:00.000Z"),
    });

    // Antes da janela (05/01, mais de 3 dias antes de 10/01): cria o lembrete
    // do novo ciclo, mas ainda não envia.
    const before = runLogin({ ...state, now: new Date("2027-01-05T12:00:00.000Z") });
    expect(before.sent).toHaveLength(0);
    expect(state.reminders).toHaveLength(2);

    // 07/01: exatamente 3 dias antes -> entra na janela e envia o novo ciclo.
    const due = runLogin({ ...state, now: new Date("2027-01-07T12:00:00.000Z") });
    expect(due.sent).toHaveLength(1);
    expect(due.sent[0].metadata.dataFimPrevisto).toBe("2027-01-10");

    // 3º login: não reenvia o ciclo novo.
    const again = runLogin({ ...state, now: new Date("2027-01-07T15:00:00.000Z") });
    expect(again.sent).toHaveLength(0);
  });

  it("mudança de data antes do envio expira o aviso antigo e envia o correto", () => {
    // 01/12: data em 20/12 (fora da janela) -> apenas cria pendente.
    const state = {
      treatments: [
        treatment({ dataFimPrevisto: new Date("2026-12-20T00:00:00.000Z") }),
      ],
      reminders: [] as MemReminder[],
      now: NOW,
    };

    const created = runLogin(state);
    expect(created.sent).toHaveLength(0);
    expect(state.reminders[0].status).toBe("pendente");
    const oldId = state.reminders[0].id;

    // Correção: data passa para 02/12 (vence agora) -> expira antigo e envia 1.
    state.treatments[0] = treatment({
      dataFimPrevisto: new Date("2026-12-02T00:00:00.000Z"),
    });
    const corrected = runLogin({ ...state, now: new Date("2026-12-01T15:00:00.000Z") });

    expect(corrected.sent).toHaveLength(1);
    const old = state.reminders.find(r => r.id === oldId);
    expect(old?.status).toBe("expirado");
    expect(state.reminders.filter(r => r.status === "dispensado")).toHaveLength(1);
  });

  it("não envia se o cliente foi bloqueado depois do lembrete criado", () => {
    const state = {
      treatments: [treatment()],
      reminders: [] as MemReminder[],
      now: NOW,
    };

    // Cria o lembrete (ainda dentro da janela, então enviaria). Para simular
    // "criado antes", usamos uma data fora da janela inicialmente.
    state.treatments[0] = treatment({
      dataFimPrevisto: new Date("2026-12-20T00:00:00.000Z"),
    });
    runLogin(state);
    expect(state.reminders[0].status).toBe("pendente");

    // Data entra na janela, mas o cliente foi bloqueado.
    state.treatments[0] = treatment({
      dataFimPrevisto: new Date("2026-12-02T00:00:00.000Z"),
      customerStatus: "blocked",
    });
    const result = runLogin({ ...state, now: new Date("2026-12-01T15:00:00.000Z") });

    expect(result.sent).toHaveLength(0);
    expect(state.reminders.every(r => r.status === "expirado")).toBe(true);
  });

  it("dois medicamentos com a mesma data geram uma única mensagem", () => {
    const state = {
      treatments: [
        treatment({ id: 1, medication: "Losartana" }),
        treatment({ id: 2, medication: "Metformina" }),
      ],
      reminders: [] as MemReminder[],
      now: NOW,
    };

    const result = runLogin(state);
    expect(result.sent).toHaveLength(1);
    expect(state.reminders).toHaveLength(1);
  });

  it("refillKey identifica o ciclo por cliente e data", () => {
    expect(refillKey(10, "2026-12-03")).toBe("10:2026-12-03");
    expect(refillKey(10, "2026-12-04")).not.toBe(refillKey(10, "2026-12-03"));
  });
});
