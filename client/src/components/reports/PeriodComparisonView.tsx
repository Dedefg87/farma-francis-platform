import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatNumber } from "@/lib/reports-export";
import { ArrowDownRight, ArrowUpRight, Minus, Scale } from "lucide-react";

export interface PeriodVariation {
  current: number;
  previous: number;
  variation: number;
}

export type PeriodComparison = {
  conversations: PeriodVariation;
  customers: PeriodVariation;
  messagesSent: PeriodVariation;
  messagesReceived: PeriodVariation;
};

const metrics: Array<{ key: keyof PeriodComparison; label: string }> = [
  { key: "conversations", label: "Conversas" },
  { key: "customers", label: "Clientes únicos" },
  { key: "messagesSent", label: "Mensagens enviadas" },
  { key: "messagesReceived", label: "Mensagens recebidas" },
];

function variationTone(value: number): {
  className: string;
  icon: typeof ArrowUpRight;
} {
  if (value > 0)
    return { className: "bg-emerald-50 text-emerald-700", icon: ArrowUpRight };
  if (value < 0)
    return { className: "bg-red-50 text-red-700", icon: ArrowDownRight };
  return { className: "bg-slate-100 text-slate-600", icon: Minus };
}

export function PeriodComparisonView({
  data,
  periodLabel,
  previousPeriodLabel = "Mesmo período no mês anterior",
}: {
  data: PeriodComparison | null | undefined;
  periodLabel: string;
  previousPeriodLabel?: string;
}) {
  return (
    <Card className="border-slate-200 shadow-sm">
      <CardHeader>
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
            <Scale className="h-5 w-5" />
          </div>
          <div>
            <CardTitle>Comparativo entre períodos</CardTitle>
            <CardDescription>
              {periodLabel} vs {previousPeriodLabel}. Variação percentual em
              relação ao período anterior.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {!data ? (
          <p className="py-8 text-center text-sm text-gray-500">
            Carregando comparativo...
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[720px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Métrica
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Período atual
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Período anterior
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Variação
                  </th>
                </tr>
              </thead>
              <tbody>
                {metrics.map(metric => {
                  const item = data[metric.key];
                  const tone = variationTone(item.variation);
                  const Icon = tone.icon;
                  const signed =
                    item.variation > 0
                      ? `+${item.variation}`
                      : String(item.variation);
                  const noBaseline = item.previous === 0 && item.current > 0;
                  return (
                    <tr
                      key={metric.key}
                      className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70"
                    >
                      <td className="px-4 py-3 font-medium text-slate-950">
                        {metric.label}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-800">
                        {formatNumber(item.current)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-500">
                        {formatNumber(item.previous)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${tone.className}`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          {signed}%
                          {noBaseline ? (
                            <span className="ml-1 font-normal opacity-70">
                              (sem base)
                            </span>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
