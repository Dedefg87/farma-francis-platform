import {
  BreakdownList,
  ReportTable,
  type BreakdownItem,
  type IconComponent,
} from "@/components/reports/ReportComponents";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatNumber, type ReportType } from "@/lib/reports-export";
import { BarChart3, FileText, TrendingUp } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface HourlyPoint {
  hour: number;
  count: number;
  label: string;
}

export interface AgentRow {
  id: string;
  name: string;
  totalConversations: number;
  messagesSent: number;
  messagesReceived: number;
  daysActive: number;
  avgPerDay: number;
  avgTime: string;
  sla: number | null;
}

export interface EmployeeRow {
  id: string;
  name: string;
  username: string;
  email: string;
  role: string;
  status: string;
  department: string;
  position: string;
}

function percent(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

export function ConversationsView({
  channelRows,
  statusRows,
}: {
  channelRows: BreakdownItem[];
  statusRows: BreakdownItem[];
}) {
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <Card className="border-slate-200 shadow-sm">
        <CardHeader>
          <CardTitle className="text-base">Conversas por canal</CardTitle>
          <CardDescription>Participação no total do período</CardDescription>
        </CardHeader>
        <CardContent>
          <BreakdownList items={channelRows} />
        </CardContent>
      </Card>
      <Card className="border-slate-200 shadow-sm">
        <CardHeader>
          <CardTitle className="text-base">Conversas por status</CardTitle>
          <CardDescription>Distribuição operacional</CardDescription>
        </CardHeader>
        <CardContent>
          <BreakdownList items={statusRows} />
        </CardContent>
      </Card>
    </div>
  );
}

export function AgentsView({ rows }: { rows: AgentRow[] }) {
  return (
    <Card className="border-slate-200 shadow-sm">
      <CardHeader>
        <CardTitle>Desempenho por agente</CardTitle>
        <CardDescription>
          Produtividade, volume e qualidade no período
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ReportTable
          headers={[
            "Agente",
            "Conversas",
            "Enviadas",
            "Recebidas",
            "Dias ativos",
            "Média/dia",
            "Tempo médio",
            "SLA",
          ]}
          rows={rows.map(agent => [
            agent.name,
            agent.totalConversations,
            agent.messagesSent,
            agent.messagesReceived,
            agent.daysActive,
            agent.avgPerDay,
            agent.avgTime,
            agent.sla == null ? "—" : `${agent.sla}%`,
          ])}
          emptyMessage="Nenhum agente no período"
        />
      </CardContent>
    </Card>
  );
}

export function HourlyView({
  hourlyRows,
  peakHour,
  totalContacts,
}: {
  hourlyRows: HourlyPoint[];
  peakHour: HourlyPoint & { count: number };
  totalContacts: number;
}) {
  return (
    <Card className="border-slate-200 shadow-sm">
      <CardHeader>
        <CardTitle>Contatos por hora</CardTitle>
        <CardDescription>
          Conversas únicas iniciadas por clientes em cada faixa horária
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-8">
        <div className="h-80 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={hourlyRows}
              margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke="#e2e8f0"
              />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: "#64748b" }}
                interval={1}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fontSize: 11, fill: "#64748b" }}
                tickLine={false}
                axisLine={false}
                width={36}
              />
              <Tooltip
                cursor={{ fill: "#f1f5f9" }}
                formatter={value => [formatNumber(value), "Contatos"]}
                labelFormatter={label => `Horário ${label}`}
              />
              <Bar dataKey="count" name="Contatos" radius={[5, 5, 0, 0]}>
                {hourlyRows.map(item => (
                  <Cell
                    key={item.hour}
                    fill={
                      item.count === peakHour.count && item.count > 0
                        ? "#0d9488"
                        : "#1d4ed8"
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <ReportTable
          headers={["Hora", "Contatos", "Participação (%)", "Acumulado"]}
          rows={hourlyRows.map(hour => [
            hour.label,
            hour.count,
            percent(hour.count, totalContacts),
            hourlyRows
              .slice(0, hour.hour + 1)
              .reduce((sum, item) => sum + item.count, 0),
          ])}
          emptyMessage="Nenhum contato no período"
        />
      </CardContent>
    </Card>
  );
}

export function EmployeesView({ rows }: { rows: EmployeeRow[] }) {
  return (
    <Card className="border-slate-200 shadow-sm">
      <CardHeader>
        <CardTitle>Funcionários</CardTitle>
        <CardDescription>
          Estrutura organizacional e dados cadastrais (até 100 registros)
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ReportTable
          headers={[
            "Nome",
            "Email",
            "Função",
            "Status",
            "Departamento",
            "Cargo",
            "Usuário",
          ]}
          rows={rows.map(emp => [
            emp.name,
            emp.email,
            emp.role,
            emp.status,
            emp.department,
            emp.position,
            emp.username,
          ])}
          emptyMessage="Nenhum funcionário cadastrado"
        />
      </CardContent>
    </Card>
  );
}

export function ReportTemplates({
  disabled,
  onCsv,
  onPdf,
  onSelect,
}: {
  disabled: boolean;
  onCsv: (type: ReportType) => void;
  onPdf: (type: ReportType) => void;
  onSelect: (type: ReportType) => void;
}) {
  const templates: Array<{
    type: ReportType;
    title: string;
    description: string;
    icon: IconComponent;
  }> = [
    {
      type: "conversations",
      title: "Conversas & Canais",
      description: "Análise por canal, status e volume",
      icon: BarChart3,
    },
    {
      type: "agents",
      title: "Desempenho dos Agentes",
      description: "Produtividade, tempo médio e SLA",
      icon: TrendingUp,
    },
    {
      type: "hourly",
      title: "Contatos por Hora",
      description: "Distribuição horária e horários de pico",
      icon: BarChart3,
    },
    {
      type: "employees",
      title: "Relatório de Funcionários",
      description: "Equipe e estrutura organizacional",
      icon: FileText,
    },
  ];

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-slate-950">
          Relatórios disponíveis
        </h2>
        <p className="text-sm text-slate-500">
          Atalhos por área com CSV e PDF prontos para envio
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {templates.map(template => {
          const Icon = template.icon;
          return (
            <Card key={template.type} className="border-slate-200 shadow-sm">
              <CardHeader className="pb-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                    <Icon className="h-5 w-5" />
                  </div>
                  <div>
                    <CardTitle className="text-base">
                      {template.title}
                    </CardTitle>
                    <CardDescription>{template.description}</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="flex gap-2">
                <Button
                  variant="outline"
                  className="flex-1"
                  onClick={() => {
                    onSelect(template.type);
                    onCsv(template.type);
                  }}
                >
                  CSV
                </Button>
                <Button
                  className="flex-1 bg-slate-900 hover:bg-slate-800"
                  disabled={disabled}
                  onClick={() => {
                    onSelect(template.type);
                    onPdf(template.type);
                  }}
                >
                  PDF
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
