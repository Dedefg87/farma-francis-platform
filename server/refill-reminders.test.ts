import { describe, it, expect } from "vitest";
import {
  buildRefillMessage,
  parseMetadata,
  toDateKey,
} from "./services/refill-reminders";

describe("refill reminders", () => {
  it("normaliza data em YYYY-MM-DD (UTC)", () => {
    expect(toDateKey("2026-12-03")).toBe("2026-12-03");
    expect(toDateKey(new Date("2026-12-03T00:00:00.000Z"))).toBe("2026-12-03");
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
});
