import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { reportTitles, type ReportType } from "@/lib/reports-export";

export type ReportPeriod = "today" | "week" | "month" | "year" | "all";

export function ReportFilters({
  reportType,
  period,
  description,
  onTypeChange,
  onPeriodChange,
}: {
  reportType: ReportType;
  period: ReportPeriod;
  description: string;
  onTypeChange: (type: ReportType) => void;
  onPeriodChange: (period: ReportPeriod) => void;
}) {
  return (
    <Card className="border-slate-200 shadow-sm">
      <CardHeader className="border-b border-slate-100 pb-5">
        <CardTitle className="text-lg text-slate-950">
          Configurar relatório
        </CardTitle>
        <CardDescription>
          Escolha o recorte, período e formato de saída
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-6">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-[1fr_1fr_auto] md:items-end">
          <div className="space-y-2">
            <Label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Tipo de relatório
            </Label>
            <Select
              value={reportType}
              onValueChange={value => onTypeChange(value as ReportType)}
            >
              <SelectTrigger className="h-11 bg-white">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="conversations">
                  Conversas & Canais
                </SelectItem>
                <SelectItem value="agents">Desempenho Agentes</SelectItem>
                <SelectItem value="hourly">Contatos por Hora</SelectItem>
                <SelectItem value="employees">Funcionários</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Período
            </Label>
            <Select
              value={period}
              onValueChange={value => onPeriodChange(value as ReportPeriod)}
              disabled={reportType === "employees"}
            >
              <SelectTrigger className="h-11 bg-white">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="today">Hoje</SelectItem>
                <SelectItem value="week">Esta Semana</SelectItem>
                <SelectItem value="month">Este Mês</SelectItem>
                <SelectItem value="year">Este Ano</SelectItem>
                <SelectItem value="all">Todos</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="rounded-xl bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-500 md:w-64">
            <p className="font-semibold text-slate-700">
              {reportTitles[reportType]}
            </p>
            <p>{description}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
