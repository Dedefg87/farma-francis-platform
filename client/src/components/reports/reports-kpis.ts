import type { KpiCardData } from "@/components/reports/ReportComponents";
import type { AgentRow, HourlyPoint } from "@/components/reports/ReportViews";
import { formatNumber, type ReportType } from "@/lib/reports-export";
import {
  BarChart3,
  CheckCircle,
  Clock,
  Download,
  MessageSquare,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

export function buildReportKpis(params: {
  reportType: ReportType;
  agentRows: AgentRow[];
  employees: Array<{ role: string }>;
  activeEmployees: number;
  peakHour: HourlyPoint;
  totalContacts: number;
  hoursWithContacts: number;
  totalConversations: number;
  uniqueCustomers: number;
  messagesSent: number;
  avgHandlingTime: string;
}): KpiCardData[] {
  const {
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
  } = params;

  if (reportType === "agents") {
    const total = agentRows.reduce(
      (sum, agent) => sum + agent.totalConversations,
      0
    );
    const sent = agentRows.reduce((sum, agent) => sum + agent.messagesSent, 0);
    const received = agentRows.reduce(
      (sum, agent) => sum + agent.messagesReceived,
      0
    );
    const agentsWithActivity = agentRows.filter(
      agent => agent.totalConversations > 0
    ).length;
    return [
      {
        label: "Agentes",
        value: agentRows.length,
        hint: `${agentsWithActivity} com atendimentos no período`,
        icon: Users,
        accent: "bg-blue-50 text-blue-700",
      },
      {
        label: "Conversas",
        value: total,
        hint: "Total atribuído à equipe",
        icon: MessageSquare,
        accent: "bg-teal-50 text-teal-700",
      },
      {
        label: "Mensagens enviadas",
        value: sent,
        hint: "Respostas produzidas pela equipe",
        icon: TrendingUp,
        accent: "bg-violet-50 text-violet-700",
      },
      {
        label: "Mensagens recebidas",
        value: received,
        hint: "Contatos recebidos nas conversas",
        icon: Download,
        accent: "bg-orange-50 text-orange-700",
      },
    ];
  }

  if (reportType === "hourly") {
    return [
      {
        label: "Horário de pico",
        value: peakHour.count > 0 ? formatHour(peakHour.hour) : "—",
        hint:
          peakHour.count > 0
            ? `${formatNumber(peakHour.count)} contatos nesse horário`
            : "Sem contatos no período",
        icon: Clock,
        accent: "bg-blue-50 text-blue-700",
      },
      {
        label: "Total de contatos",
        value: totalContacts,
        hint: "Conversas iniciadas por clientes",
        icon: MessageSquare,
        accent: "bg-teal-50 text-teal-700",
      },
      {
        label: "Horas com movimento",
        value: hoursWithContacts,
        hint: "Faixas com pelo menos um contato",
        icon: BarChart3,
        accent: "bg-violet-50 text-violet-700",
      },
      {
        label: "Média por faixa",
        value: Math.round((totalContacts / 24) * 10) / 10,
        hint: "Contatos por hora no período",
        icon: TrendingUp,
        accent: "bg-orange-50 text-orange-700",
      },
    ];
  }

  if (reportType === "employees") {
    const admins = employees.filter(emp => emp.role === "admin").length;
    const agents = employees.filter(emp => emp.role === "user").length;
    return [
      {
        label: "Total de funcionários",
        value: employees.length,
        hint: `${activeEmployees} ativos`,
        icon: Users,
        accent: "bg-blue-50 text-blue-700",
      },
      {
        label: "Ativos",
        value: activeEmployees,
        hint: "Disponíveis na operação",
        icon: CheckCircle,
        accent: "bg-teal-50 text-teal-700",
      },
      {
        label: "Administradores",
        value: admins,
        hint: "Acesso administrativo",
        icon: ShieldCheck,
        accent: "bg-violet-50 text-violet-700",
      },
      {
        label: "Atendentes",
        value: agents,
        hint: "Equipe de atendimento",
        icon: MessageSquare,
        accent: "bg-orange-50 text-orange-700",
      },
    ];
  }

  return [
    {
      label: "Total de conversas",
      value: totalConversations,
      hint: "Atendimentos abertos no período",
      icon: MessageSquare,
      accent: "bg-blue-50 text-blue-700",
    },
    {
      label: "Clientes únicos",
      value: uniqueCustomers,
      hint: "Carteira atendida no período",
      icon: Users,
      accent: "bg-teal-50 text-teal-700",
    },
    {
      label: "Mensagens enviadas",
      value: messagesSent,
      hint: "Respostas da equipe",
      icon: TrendingUp,
      accent: "bg-violet-50 text-violet-700",
    },
    {
      label: "Tempo médio",
      value: avgHandlingTime,
      hint: "Duração média dos atendimentos",
      icon: Clock,
      accent: "bg-orange-50 text-orange-700",
    },
  ];
}
