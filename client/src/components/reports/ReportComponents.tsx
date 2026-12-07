import { formatNumber } from "@/lib/reports-export";
import { MessageSquare } from "lucide-react";
import type { ReactNode } from "react";

export type IconComponent = typeof MessageSquare;
export type ReportCellValue = string | number;

export interface KpiCardData {
  label: string;
  value: ReportCellValue;
  hint: string;
  icon: IconComponent;
  accent: string;
}

export interface BreakdownItem {
  label: string;
  value: number;
  share?: number;
  color?: string;
}

export function KpiCard({ card }: { card: KpiCardData }) {
  const Icon = card.icon;
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition-shadow hover:shadow-md">
      <div className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {card.label}
            </p>
            <div className="mt-2 truncate text-2xl font-bold tracking-tight text-slate-950">
              {typeof card.value === "number"
                ? formatNumber(card.value)
                : card.value}
            </div>
            <p className="mt-2 text-xs leading-5 text-slate-500">{card.hint}</p>
          </div>
          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${card.accent}`}
          >
            <Icon className="h-5 w-5" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function ReportTable({
  headers,
  rows,
  emptyMessage = "Nenhum dado no período",
}: {
  headers: string[];
  rows: ReportCellValue[][];
  emptyMessage?: string;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full min-w-[760px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50">
            {headers.map(header => (
              <th
                key={header}
                className="whitespace-nowrap px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500"
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={headers.length}
                className="px-4 py-12 text-center text-sm text-slate-500"
              >
                <div className="mx-auto max-w-sm space-y-1">
                  <p className="font-medium text-slate-700">{emptyMessage}</p>
                  <p className="text-xs">
                    Ajuste o período ou verifique os dados de entrada.
                  </p>
                </div>
              </td>
            </tr>
          ) : (
            rows.map((row, rowIndex) => (
              <tr
                key={rowIndex}
                className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70"
              >
                {row.map((cell, cellIndex) => (
                  <td
                    key={cellIndex}
                    className={`px-4 py-3 text-slate-700 ${
                      typeof cell === "number"
                        ? "whitespace-nowrap text-right tabular-nums"
                        : ""
                    } ${cellIndex === 0 ? "font-medium text-slate-950" : ""}`}
                  >
                    {typeof cell === "number" ? formatNumber(cell) : cell}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function BreakdownList({ items }: { items: BreakdownItem[] }) {
  if (items.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-slate-500">
        Nenhum dado no período
      </p>
    );
  }
  const max = Math.max(...items.map(item => item.value), 1);
  return (
    <div className="space-y-4">
      {items.map(item => (
        <div key={item.label} className="space-y-1.5">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="font-medium text-slate-700">{item.label}</span>
            <span className="tabular-nums text-slate-950">
              {formatNumber(item.value)}
              {item.share != null ? (
                <span className="ml-2 text-xs text-slate-500">
                  {item.share}%
                </span>
              ) : null}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.round((item.value / max) * 100)}%`,
                backgroundColor: item.color ?? "#1d4ed8",
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SectionCard({
  title,
  description,
  children,
  className = "",
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}
    >
      <div className="px-5 py-4">
        <h3 className="text-base font-semibold text-slate-950">{title}</h3>
        {description ? (
          <p className="mt-1 text-sm text-slate-500">{description}</p>
        ) : null}
      </div>
      <div className="px-5 pb-5">{children}</div>
    </section>
  );
}
