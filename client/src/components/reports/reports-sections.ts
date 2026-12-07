import type { BreakdownItem } from "@/components/reports/ReportComponents";
import type {
  AgentRow,
  EmployeeRow,
  HourlyPoint,
} from "@/components/reports/ReportViews";
import type { ReportSection, ReportType } from "@/lib/reports-export";
import type { PeriodComparison } from "@/components/reports/PeriodComparisonView";

function percent(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

export interface ReportSectionsData {
  totalConversations: number;
  uniqueCustomers: number;
  messagesSent: number;
  messagesReceived: number;
  avgHandlingTime: string;
  sla: number | null;
  channelRows: BreakdownItem[];
  statusRows: BreakdownItem[];
  agentRows: AgentRow[];
  hourlyRows: HourlyPoint[];
  totalContacts: number;
  employeeRows: EmployeeRow[];
  periodComparison?: PeriodComparison | null;
}

export function buildReportSections(
  type: ReportType,
  data: ReportSectionsData
): ReportSection[] {
  if (type === "conversations") {
    const channelTotal = data.channelRows.reduce(
      (sum, item) => sum + item.value,
      0
    );
    const statusTotal = data.statusRows.reduce(
      (sum, item) => sum + item.value,
      0
    );
    const sections: ReportSection[] = [
      {
        title: "Resumo executivo",
        headers: ["Métrica", "Valor"],
        rows: [
          ["Total de conversas", data.totalConversations],
          ["Clientes únicos", data.uniqueCustomers],
          ["Mensagens enviadas", data.messagesSent],
          ["Mensagens recebidas", data.messagesReceived],
          ["Tempo médio", data.avgHandlingTime],
          ["SLA vendas (120 min)", data.sla == null ? "—" : `${data.sla}%`],
        ],
      },
      {
        title: "Conversas por canal",
        headers: ["Canal", "Quantidade", "Participação (%)"],
        rows: data.channelRows.map(item => [
          item.label,
          item.value,
          percent(item.value, channelTotal),
        ]),
        emptyMessage: "Nenhum canal com movimento",
      },
      {
        title: "Conversas por status",
        headers: ["Status", "Quantidade", "Participação (%)"],
        rows: data.statusRows.map(item => [
          item.label,
          item.value,
          percent(item.value, statusTotal),
        ]),
        emptyMessage: "Nenhum status com movimento",
      },
    ];

    if (data.periodComparison) {
      const comparisonRows = [
        ["Conversas", data.periodComparison.conversations],
        ["Clientes únicos", data.periodComparison.customers],
        ["Mensagens enviadas", data.periodComparison.messagesSent],
        ["Mensagens recebidas", data.periodComparison.messagesReceived],
      ] as const;

      sections.push({
        title: "Comparativo entre períodos",
        headers: [
          "Métrica",
          "Período atual",
          "Período anterior",
          "Variação (%)",
        ],
        rows: comparisonRows.map(([label, item]) => [
          label,
          item.current,
          item.previous,
          `${item.variation > 0 ? "+" : ""}${item.variation}`,
        ]),
      });
    }

    return sections;
  }

  if (type === "agents") {
    return [
      {
        title: "Desempenho por agente",
        headers: [
          "Agente",
          "Conversas",
          "Msgs enviadas",
          "Msgs recebidas",
          "Dias ativos",
          "Média/dia",
          "Tempo médio",
          "SLA (%)",
        ],
        rows: data.agentRows.map(agent => [
          agent.name,
          agent.totalConversations,
          agent.messagesSent,
          agent.messagesReceived,
          agent.daysActive,
          agent.avgPerDay,
          agent.avgTime,
          agent.sla ?? "—",
        ]),
        emptyMessage: "Nenhum agente no período",
      },
    ];
  }

  if (type === "hourly") {
    return [
      {
        title: "Contatos por hora",
        headers: ["Hora", "Contatos", "Participação (%)", "Volume acumulado"],
        rows: data.hourlyRows.map(hour => [
          hour.label,
          hour.count,
          percent(hour.count, data.totalContacts),
          data.hourlyRows
            .slice(0, hour.hour + 1)
            .reduce((sum, item) => sum + item.count, 0),
        ]),
      },
    ];
  }

  return [
    {
      title: "Funcionários",
      headers: [
        "Nome",
        "Usuário",
        "Email",
        "Função",
        "Status",
        "Departamento",
        "Cargo",
      ],
      rows: data.employeeRows.map(emp => [
        emp.name,
        emp.username,
        emp.email,
        emp.role,
        emp.status,
        emp.department,
        emp.position,
      ]),
      emptyMessage: "Nenhum funcionário cadastrado",
    },
  ];
}
