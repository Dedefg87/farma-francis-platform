import React from "react";

export interface TodayDividerMessage {
  id: string | number;
  createdAt: string | Date;
}

/**
 * Linha fina (estilo WhatsApp) que separa as mensagens de dias anteriores
 * das mensagens de hoje, com "mensagem de hoje" no meio da linha.
 */
export function TodayDivider() {
  return (
    <div
      className="flex items-center gap-3 my-2 w-full select-none"
      role="separator"
      aria-label="mensagem de hoje"
    >
      <span className="flex-1 h-px bg-gray-200" />
      <span className="text-[11px] font-medium text-gray-400 px-2 shrink-0">
        mensagem de hoje
      </span>
      <span className="flex-1 h-px bg-gray-200" />
    </div>
  );
}

/**
 * Retorna o id da PRIMEIRA mensagem de hoje (dia calendário local),
 * ou null se não houver nenhuma mensagem de hoje.
 * A linha só deve aparecer acima dessa mensagem.
 */
export function firstMessageTodayId(
  list?: TodayDividerMessage[] | null
): string | number | null {
  if (!list || list.length === 0) return null;

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const startMs = startOfToday.getTime();

  for (let i = 0; i < list.length; i++) {
    const raw = (list[i] as TodayDividerMessage | undefined)?.createdAt;
    if (!raw) continue;
    const d = new Date(raw);
    if (!isNaN(d.getTime()) && d.getTime() >= startMs) {
      return list[i].id;
    }
  }

  return null;
}
