import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  BellRing,
  CalendarClock,
  Check,
  MessageCircle,
  Phone,
  Pill,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "wouter";

type RefillAlert = {
  treatmentId: number;
  customerId: number;
  customerName: string;
  customerPhone: string;
  customerStatus: string;
  medication: string;
  posologiaDiaria: number | null;
  qtdCaixa: number | null;
  dataFimPrevisto: string;
  daysLeft: number;
  priority: "critica" | "alta" | "media" | "baixa";
};

function formatDateBR(value?: string | null): string {
  if (!value) return "—";
  const [year, month, day] = value.slice(0, 10).split("-");
  if (!year || !month || !day) return "—";
  return `${day}/${month}/${year}`;
}

function daysLabel(alert: RefillAlert): string {
  if (alert.daysLeft < 0) return `Atrasado ${Math.abs(alert.daysLeft)}d`;
  if (alert.daysLeft === 0) return "Vence hoje";
  return `Acaba em ${alert.daysLeft}d`;
}

function badgeClass(alert: RefillAlert): string {
  if (alert.daysLeft < 0) return "border-red-200 bg-red-50 text-red-700";
  if (alert.daysLeft <= 3) {
    return "border-orange-200 bg-orange-50 text-orange-700";
  }
  return "border-amber-200 bg-amber-50 text-amber-700";
}

function dotClass(alert: RefillAlert): string {
  if (alert.daysLeft < 0) return "bg-red-500";
  if (alert.daysLeft <= 3) return "bg-orange-500";
  return "bg-amber-500";
}

export default function RefillRemindersPanel() {
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();

  const { data, isLoading, isFetching, refetch } =
    trpc.reminders.listRefillAlerts.useQuery(
      { daysAhead: 7 },
      { refetchInterval: 60_000 }
    );

  const alerts = (data ?? []) as RefillAlert[];

  const createConversation = trpc.conversations.create.useMutation();
  const acknowledge = trpc.reminders.acknowledgeRefillAlert.useMutation();
  const undoAck = trpc.reminders.undoRefillAck.useMutation();

  const overdueCount = alerts.filter(alert => alert.daysLeft < 0).length;
  const todayCount = alerts.filter(alert => alert.daysLeft === 0).length;

  const invalidate = () => utils.reminders.listRefillAlerts.invalidate();

  const openConversation = (alert: RefillAlert) => {
    if (!alert.customerPhone) {
      toast.error("Cliente sem telefone cadastrado");
      return;
    }

    createConversation.mutate(
      {
        customerId: String(alert.customerId),
        customerPhone: alert.customerPhone,
        customerName: alert.customerName,
        channel: "whatsapp",
      },
      {
        onSuccess: conversation => {
          sessionStorage.setItem(
            "selectedConversationId",
            String(conversation.id)
          );
          setLocation("/agent/messages");
        },
        onError: error => {
          toast.error(`Erro ao abrir conversa: ${error.message}`);
        },
      }
    );
  };

  const handleAcknowledge = (alert: RefillAlert) => {
    acknowledge.mutate(
      {
        treatmentId: alert.treatmentId,
        customerId: alert.customerId,
        eventDate: alert.dataFimPrevisto,
        medication: alert.medication,
      },
      {
        onSuccess: () => {
          invalidate();
          toast.success("Lembrete concluído", {
            description: `${alert.customerName} • ${alert.medication}`,
            action: {
              label: "Desfazer",
              onClick: () => {
                undoAck.mutate(
                  {
                    treatmentId: alert.treatmentId,
                    customerId: alert.customerId,
                    eventDate: alert.dataFimPrevisto,
                  },
                  {
                    onSuccess: () => invalidate(),
                    onError: error =>
                      toast.error(`Erro ao desfazer: ${error.message}`),
                  }
                );
              },
            },
          });
        },
        onError: error => {
          toast.error(`Erro ao concluir lembrete: ${error.message}`);
        },
      }
    );
  };

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-3 border-b bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <BellRing className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-gray-900">
              Lembretes de reposição
            </h2>
            <p className="text-sm text-muted-foreground">
              Clientes com medicamento acabando — entre em contato
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {overdueCount > 0 ? (
            <Badge
              variant="outline"
              className="border-red-200 bg-red-50 text-red-700"
            >
              {overdueCount} atrasado{overdueCount > 1 ? "s" : ""}
            </Badge>
          ) : null}
          {todayCount > 0 ? (
            <Badge
              variant="outline"
              className="border-orange-200 bg-orange-50 text-orange-700"
            >
              {todayCount} vence{todayCount > 1 ? "m" : ""} hoje
            </Badge>
          ) : null}
          <Badge variant="secondary" className="font-normal">
            {alerts.length} pendente{alerts.length === 1 ? "" : "s"}
          </Badge>
          <Button
            variant="outline"
            size="icon"
            onClick={() => refetch()}
            title="Atualizar lembretes"
          >
            <RefreshCw
              className={cn("h-4 w-4", isFetching && "animate-spin")}
            />
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3 p-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div
              key={index}
              className="flex items-center gap-3 rounded-lg border p-3"
            >
              <Skeleton className="h-2.5 w-2.5 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-1/3" />
                <Skeleton className="h-3 w-1/4" />
              </div>
              <Skeleton className="h-8 w-32" />
            </div>
          ))}
        </div>
      ) : alerts.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
            <Check className="h-6 w-6" />
          </div>
          <p className="text-sm font-medium">Nenhum lembrete pendente</p>
          <p className="text-xs text-muted-foreground">
            Nenhum medicamento cadastrado no CRM está acabando nos próximos 7
            dias.
          </p>
        </div>
      ) : (
        <div className="divide-y">
          {alerts.map(alert => (
            <div
              key={`${alert.treatmentId}-${alert.dataFimPrevisto}`}
              className="flex flex-col gap-3 p-4 transition-colors hover:bg-muted/30 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-start gap-3">
                <span
                  className={cn(
                    "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full",
                    dotClass(alert)
                  )}
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-medium text-gray-900">
                      {alert.customerName}
                    </p>
                    <Badge
                      variant="outline"
                      className={cn("font-medium", badgeClass(alert))}
                    >
                      {daysLabel(alert)}
                    </Badge>
                  </div>
                  <p className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
                    <Pill className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{alert.medication}</span>
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Phone className="h-3 w-3" />
                      {alert.customerPhone}
                    </span>
                    <span className="flex items-center gap-1">
                      <CalendarClock className="h-3 w-3" />
                      Previsão: {formatDateBR(alert.dataFimPrevisto)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="sm"
                  className="gap-1.5"
                  onClick={() => openConversation(alert)}
                  disabled={createConversation.isPending}
                >
                  <MessageCircle className="h-4 w-4" />
                  Abrir conversa
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => handleAcknowledge(alert)}
                  disabled={acknowledge.isPending}
                >
                  <Check className="h-4 w-4" />
                  Concluir
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
