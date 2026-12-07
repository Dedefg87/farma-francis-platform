import { buildReportKpis } from "@/components/reports/reports-kpis";
import { buildReportSections } from "@/components/reports/reports-sections";
import { PeriodComparisonView } from "@/components/reports/PeriodComparisonView";
import { ReportFilters } from "@/components/reports/ReportFilters";
import { ReportsHeader } from "@/components/reports/ReportsHeader";
import {
  KpiCard,
  type BreakdownItem,
  type KpiCardData,
} from "@/components/reports/ReportComponents";
import {
  AgentsView,
  ConversationsView,
  EmployeesView,
  HourlyView,
  ReportTemplates,
  type AgentRow,
  type EmployeeRow,
  type HourlyPoint,
} from "@/components/reports/ReportViews";
import FarmaDashboardLayout from "@/components/FarmaDashboardLayout";
import {
  exportReportCsv,
  exportReportPdf,
  reportTitles,
  type ReportPayload,
  type ReportSection,
  type ReportType,
} from "@/lib/reports-export";
import { trpc } from "@/lib/trpc";
import { useMemo, useState } from "react";
import { toast } from "sonner";

type ReportPeriod = "today" | "week" | "month" | "year" | "all";
type UnknownRow = Record<string, unknown>;

const periodMap: Record<ReportPeriod, string> = {
  today: "hoje",
  week: "semana",
  month: "mes",
  year: "ano",
  all: "todos",
};

const periodLabels: Record<ReportPeriod, string> = {
  today: "Hoje",
  week: "Esta semana",
  month: "Este mês",
  year: "Este ano",
  all: "Todo o período",
};

const reportDescriptions: Record<ReportType, string> = {
  conversations: "Volume, canais, status, mensagens e tempo médio",
  agents: "Produtividade, qualidade e desempenho por atendente",
  hourly: "Distribuição de contatos nas 24 horas do dia",
  employees: "Equipe, perfis, vínculo, departamentos e cargos",
};

const channelLabels: Record<string, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  telegram: "Telegram",
  email: "E-mail",
  web: "Site",
};

const statusLabels: Record<string, string> = {
  open: "Aberto",
  opened: "Aberto",
  assigned: "Em atendimento",
  in_progress: "Em atendimento",
  pending: "Pendente",
  closed: "Encerrado",
  resolved: "Resolvido",
};

const roleLabels: Record<string, string> = {
  admin: "Administrador",
  user: "Atendente",
};

const employeeStatusLabels: Record<string, string> = {
  active: "Ativo",
  inactive: "Inativo",
  inactive_physical: "Afastado",
  on_leave: "Afastado",
  leave: "Afastado",
  blocked: "Bloqueado",
  suspended: "Suspenso",
  terminated: "Desligado",
};

const chartColors = [
  "#1d4ed8",
  "#0d9488",
  "#7c3aed",
  "#ea580c",
  "#0284c7",
  "#16a34a",
];

function asNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function asText(value: unknown, fallback = "—"): string {
  const text = value == null ? "" : String(value).trim();
  return text || fallback;
}

function asRows(value: unknown): UnknownRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (row): row is UnknownRow => typeof row === "object" && row !== null
  );
}

function percent(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function normalizeBreakdown(
  raw: unknown,
  key: string,
  labels: Record<string, string> = {}
): BreakdownItem[] {
  const total = asRows(raw).reduce((sum, row) => {
    return sum + asNumber(row.count ?? row.value ?? row.total ?? 0);
  }, 0);

  return asRows(raw)
    .map((row, index) => {
      const rawLabel = asText(
        row[key] ?? row.name ?? row.label ?? row.type,
        "Não informado"
      );
      const value = asNumber(row.count ?? row.value ?? row.total ?? 0);
      return {
        label: labels[rawLabel] ?? rawLabel,
        value,
        share: percent(value, total),
        color: chartColors[index % chartColors.length],
      };
    })
    .sort((a, b) => b.value - a.value);
}

function normalizeHourly(raw: unknown): HourlyPoint[] {
  const counts = Array.from({ length: 24 }, () => 0);
  const source = Array.isArray(raw) ? raw : [];

  if (source.length === 24 && source.every(item => typeof item === "number")) {
    source.forEach((value, hour) => {
      counts[hour] = asNumber(value);
    });
  } else {
    source.forEach((item, index) => {
      if (typeof item === "number") {
        if (index < 24) counts[index] += asNumber(item);
        return;
      }
      const row = asRows([item])[0];
      if (!row) return;
      const hour = asNumber(row.hour ?? row.time ?? row.hora ?? index);
      const count = asNumber(row.count ?? row.value ?? row.chats ?? 0);
      if (hour >= 0 && hour < 24) counts[hour] += count;
    });
  }

  return counts.map((count, hour) => ({
    hour,
    count,
    label: formatHour(hour),
  }));
}

export default function Reports() {
  const [reportType, setReportType] = useState<ReportType>("conversations");
  const [period, setPeriod] = useState<ReportPeriod>("month");
  const [exportingPdf, setExportingPdf] = useState(false);
  const statsPeriod = periodMap[period] || "mes";

  const statsQuery = trpc.dashboardStats.getStats.useQuery({
    period: statsPeriod,
  });
  const channelQuery = trpc.dashboardStats.getConversationsByChannel.useQuery({
    period: statsPeriod,
  });
  const statusQuery = trpc.dashboardStats.getConversationsByStatus.useQuery({
    period: statsPeriod,
  });
  const agentQuery = trpc.dashboardStats.getAgentStats.useQuery({
    period: statsPeriod,
  });
  const hourlyQuery = trpc.dashboardStats.getContactsByHour.useQuery({
    period: statsPeriod,
  });
  const periodComparisonQuery = trpc.dashboardStats.getVariations.useQuery(
    {
      period: statsPeriod,
      comparisonMode: period === "year" ? "previousYear" : "previousMonth",
    },
    { enabled: period !== "all", refetchInterval: false }
  );
  const employeesQuery = trpc.employees.list.useQuery({ pageSize: 100 });

  const stats = statsQuery.data;
  const employees = employeesQuery.data?.employees ?? [];

  const totalConversations = asNumber(stats?.totalConversations);
  const uniqueCustomers = asNumber(stats?.uniqueCustomers);
  const messagesSent = asNumber(stats?.messagesSent);
  const messagesReceived = asNumber(stats?.messagesReceived);
  const avgHandlingTime = stats?.avgHandlingTime ?? "00:00:00";
  const activeEmployees = employees.filter(
    emp => emp.status === "active"
  ).length;

  const channelRows = useMemo(
    () => normalizeBreakdown(channelQuery.data ?? [], "channel", channelLabels),
    [channelQuery.data]
  );
  const statusRows = useMemo(
    () => normalizeBreakdown(statusQuery.data ?? [], "status", statusLabels),
    [statusQuery.data]
  );

  const agentRows = useMemo<AgentRow[]>(() => {
    return asRows((agentQuery.data ?? []) as unknown[]).map((agent, index) => {
      const name = asText(agent.agentName ?? agent.name, `Agente ${index + 1}`);
      const total = asNumber(agent.totalConversations);
      const daysActive = asNumber(agent.daysActive);
      return {
        id: asText(agent.agentId ?? agent.id, String(index)),
        name,
        totalConversations: total,
        messagesSent: asNumber(agent.messagesSent),
        messagesReceived: asNumber(agent.messagesReceived),
        daysActive,
        avgPerDay: asNumber(agent.avgPerDay),
        avgTime: asText(agent.tma ?? agent.avgHandlingTime, "00:00:00"),
        sla: agent.sla == null ? null : asNumber(agent.sla),
      };
    });
  }, [agentQuery.data]);

  const hourlyRows = useMemo(
    () => normalizeHourly(hourlyQuery.data ?? []),
    [hourlyQuery.data]
  );

  const employeeRows = useMemo<EmployeeRow[]>(() => {
    return employees.map((emp, index) => {
      const name = asText(
        emp.displayName ?? emp.username,
        `Funcionário ${index + 1}`
      );
      return {
        id: String(emp.userId ?? index),
        name,
        username: asText(emp.username),
        email: asText(emp.email),
        role: roleLabels[emp.role] ?? asText(emp.role, "Atendente"),
        status: employeeStatusLabels[emp.status] ?? asText(emp.status, "Ativo"),
        department: asText(emp.department),
        position: asText(emp.position),
      };
    });
  }, [employees]);

  const totalContacts = hourlyRows.reduce((sum, hour) => sum + hour.count, 0);
  const peakHour = hourlyRows.reduce(
    (peak, hour) => (hour.count > peak.count ? hour : peak),
    { hour: 0, count: 0, label: "00:00" }
  );
  const hoursWithContacts = hourlyRows.filter(hour => hour.count > 0).length;

  const kpis = useMemo<KpiCardData[]>(
    () =>
      buildReportKpis({
        reportType,
        agentRows,
        employees,
        activeEmployees,
        peakHour,
        totalContacts,
        hoursWithContacts,
        totalConversations,
        uniqueCustomers,
        messagesSent,
        avgHandlingTime,
      }),
    [
      reportType,
      agentRows,
      employees,
      activeEmployees,
      peakHour,
      totalContacts,
      hoursWithContacts,
      totalConversations,
      uniqueCustomers,
      messagesSent,
      avgHandlingTime,
    ]
  );

  function reportSections(type: ReportType): ReportSection[] {
    return buildReportSections(type, {
      totalConversations,
      uniqueCustomers,
      messagesSent,
      messagesReceived,
      avgHandlingTime,
      sla: stats?.sla == null ? null : asNumber(stats.sla),
      channelRows,
      statusRows,
      agentRows,
      hourlyRows,
      totalContacts,
      employeeRows,
      periodComparison:
        period === "all" ? null : (periodComparisonQuery.data ?? null),
    });
  }

  function makePayload(type: ReportType): ReportPayload {
    return {
      type,
      title: reportTitles[type],
      subtitle: `${reportDescriptions[type]} • Gerado por Farma Francis`,
      periodLabel:
        type === "employees" ? "Cadastro atual" : periodLabels[period],
      kpis: kpisFor(type),
      sections: reportSections(type),
      generatedAt: new Date(),
    };
  }

  function kpisFor(type: ReportType): ReportPayload["kpis"] {
    return buildReportKpis({
      reportType: type,
      agentRows,
      employees,
      activeEmployees,
      peakHour,
      totalContacts,
      hoursWithContacts,
      totalConversations,
      uniqueCustomers,
      messagesSent,
      avgHandlingTime,
    }).map(({ label, value, hint }) => ({ label, value, hint }));
  }

  function generateCSV(type: ReportType = reportType) {
    try {
      exportReportCsv(makePayload(type));
      toast.success("Relatório CSV exportado com sucesso");
    } catch (error) {
      console.error(error);
      toast.error("Não foi possível gerar o CSV");
    }
  }

  async function generatePDF(type: ReportType = reportType) {
    if (exportingPdf) return;
    setExportingPdf(true);
    try {
      await exportReportPdf(makePayload(type));
      toast.success("Relatório PDF exportado com sucesso");
    } catch (error) {
      console.error(error);
      toast.error("Não foi possível gerar o PDF");
    } finally {
      setExportingPdf(false);
    }
  }

  async function refresh() {
    await Promise.allSettled([
      statsQuery.refetch(),
      channelQuery.refetch(),
      statusQuery.refetch(),
      agentQuery.refetch(),
      hourlyQuery.refetch(),
      employeesQuery.refetch(),
    ]);
  }

  const isLoading =
    statsQuery.isLoading ||
    channelQuery.isLoading ||
    statusQuery.isLoading ||
    agentQuery.isLoading ||
    hourlyQuery.isLoading ||
    employeesQuery.isLoading;

  return (
    <FarmaDashboardLayout>
      <div className="mx-auto w-full max-w-[1500px] space-y-6 pb-8">
        <ReportsHeader
          exportingPdf={exportingPdf}
          onRefresh={refresh}
          onCsv={() => generateCSV()}
          onPdf={() => generatePDF()}
        />

        <ReportFilters
          reportType={reportType}
          period={period}
          description={reportDescriptions[reportType]}
          onTypeChange={setReportType}
          onPeriodChange={setPeriod}
        />

        {isLoading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            {[0, 1, 2, 3].map(item => (
              <div
                key={item}
                className="h-32 animate-pulse rounded-xl bg-slate-100"
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {kpis.map(card => (
              <KpiCard key={card.label} card={card} />
            ))}
          </div>
        )}

        {reportType === "conversations" && (
          <>
            <ConversationsView
              channelRows={channelRows}
              statusRows={statusRows}
            />
            {period !== "all" ? (
              <PeriodComparisonView
                data={periodComparisonQuery.data}
                periodLabel={periodLabels[period]}
                previousPeriodLabel={
                  period === "year"
                    ? "Mesmo período no ano anterior"
                    : "Mesmo período no mês anterior"
                }
              />
            ) : null}
          </>
        )}

        {reportType === "agents" && <AgentsView rows={agentRows} />}

        {reportType === "hourly" && (
          <HourlyView
            hourlyRows={hourlyRows}
            peakHour={peakHour}
            totalContacts={totalContacts}
          />
        )}

        {reportType === "employees" && <EmployeesView rows={employeeRows} />}

        <ReportTemplates
          disabled={exportingPdf}
          onSelect={setReportType}
          onCsv={generateCSV}
          onPdf={generatePDF}
        />
      </div>
    </FarmaDashboardLayout>
  );
}
