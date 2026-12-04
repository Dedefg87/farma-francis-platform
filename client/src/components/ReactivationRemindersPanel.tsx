import { useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  CalendarDays,
  Check,
  Gift,
  MessageCircle,
  Phone,
  Pill,
  RefreshCw,
  UserRoundSearch,
} from "lucide-react";

type ReactivationAlert = {
  customerId: number;
  customerName: string;
  customerPhone: string;
  lastInboundAt: string;
  daysInactive: number;
  lastMedication: string | null;
  lastTreatmentEnd: string | null;
};

function formatDateBR(value?: string | null): string {
  if (!value) return "—";
  const [year, month, day] = value.slice(0, 10).split("-");
  if (!year || !month || !day) return "—";
  return `${day}/${month}/${year}`;
}

function daysBadgeClass(days: number): string {
  if (days >= 80) return "border-red-200 bg-red-50 text-red-700";
  if (days >= 70) return "border-orange-200 bg-orange-50 text-orange-700";
  return "border-indigo-200 bg-indigo-50 text-indigo-700";
}

function dotClass(days: number): string {
  if (days >= 80) return "bg-red-500";
  if (days >= 70) return "bg-orange-500";
  return "bg-indigo-500";
}

export default function ReactivationRemindersPanel() {
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();

  const [pendingAlert, setPendingAlert] = useState<ReactivationAlert | null>(
    null
  );
  const [offer, setOffer] = useState("");

  const { data, isLoading, isFetching, refetch } =
    trpc.reminders.listReactivationAlerts.useQuery(
      { minDays: 60, maxDays: 90, limit: 50 },
      { refetchInterval: 120_000 }
    );

  const alerts = (data ?? []) as ReactivationAlert[];

  const createConversation = trpc.conversations.create.useMutation();
  const acknowledge = trpc.reminders.acknowledgeReactivationAlert.useMutation();
  const undoAck = trpc.reminders.undoReactivationAck.useMutation();

  const invalidate = () => utils.reminders.listReactivationAlerts.invalidate();

  const openConversation = (alert: ReactivationAlert) => {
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

  const openConclude = (alert: ReactivationAlert) => {
    setOffer("");
    setPendingAlert(alert);
  };

  const confirmContact = () => {
    if (!pendingAlert) return;
    const alert = pendingAlert;

    acknowledge.mutate(
      {
        customerId: alert.customerId,
        lastInboundAt: alert.lastInboundAt,
        offer: offer.trim() || undefined,
      },
      {
        onSuccess: () => {
          setPendingAlert(null);
          setOffer("");
          invalidate();
          toast.success("Reativação registrada", {
            description: `${alert.customerName} • ${alert.daysInactive} dias sem contato`,
            action: {
              label: "Desfazer",
              onClick: () => {
                undoAck.mutate(
                  {
                    customerId: alert.customerId,
                    lastInboundAt: alert.lastInboundAt,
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
          toast.error(`Erro ao concluir reativação: ${error.message}`);
        },
      }
    );
  };

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-3 border-b bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <UserRoundSearch className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-gray-900">
              Reativação de clientes
            </h2>
            <p className="text-sm text-muted-foreground">
              Sem contato entre 60 e 90 dias — ofereça uma condição especial
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className="border-indigo-200 bg-indigo-50 text-indigo-700"
          >
            60–90 dias
          </Badge>
          <Badge variant="secondary" className="font-normal">
            {alerts.length} para contatar
          </Badge>
          <Button
            variant="outline"
            size="icon"
            onClick={() => refetch()}
            title="Atualizar reativações"
          >
            <RefreshCw
              className={cn("h-4 w-4", isFetching && "animate-spin")}
            />
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3 p-4">
          {Array.from({ length: 3 }).map((_, index) => (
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
          <p className="text-sm font-medium">Nenhum cliente para reativar</p>
          <p className="text-xs text-muted-foreground">
            Nenhum cliente ficou entre 60 e 90 dias sem enviar mensagem.
          </p>
        </div>
      ) : (
        <div className="divide-y">
          {alerts.map(alert => (
            <div
              key={`${alert.customerId}-${alert.lastInboundAt}`}
              className="flex flex-col gap-3 p-4 transition-colors hover:bg-muted/30 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-start gap-3">
                <span
                  className={cn(
                    "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full",
                    dotClass(alert.daysInactive)
                  )}
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-medium text-gray-900">
                      {alert.customerName}
                    </p>
                    <Badge
                      variant="outline"
                      className={cn(
                        "font-medium",
                        daysBadgeClass(alert.daysInactive)
                      )}
                    >
                      {alert.daysInactive} dias sem contato
                    </Badge>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Phone className="h-3 w-3" />
                      {alert.customerPhone}
                    </span>
                    <span className="flex items-center gap-1">
                      <CalendarDays className="h-3 w-3" />
                      Último contato: {formatDateBR(alert.lastInboundAt)}
                    </span>
                    {alert.lastMedication ? (
                      <span className="flex items-center gap-1">
                        <Pill className="h-3 w-3" />
                        Último medicamento: {alert.lastMedication}
                      </span>
                    ) : null}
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
                  onClick={() => openConclude(alert)}
                >
                  <Gift className="h-4 w-4" />
                  Concluir
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog
        open={!!pendingAlert}
        onOpenChange={open => {
          if (!open) setPendingAlert(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Registrar contato de reativação</DialogTitle>
            <DialogDescription>
              {pendingAlert
                ? `${pendingAlert.customerName} • ${pendingAlert.daysInactive} dias sem contato`
                : ""}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <label className="text-sm font-medium text-gray-900">
              Oferta oferecida (opcional)
            </label>
            <Textarea
              value={offer}
              onChange={event => setOffer(event.target.value)}
              placeholder="Ex.: 15% de desconto na próxima compra, brinde, frete grátis..."
              rows={3}
              maxLength={500}
            />
            <p className="text-xs text-muted-foreground">
              Fica registrado no histórico do atendente para acompanhamento.
            </p>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setPendingAlert(null)}
              disabled={acknowledge.isPending}
            >
              Cancelar
            </Button>
            <Button onClick={confirmContact} disabled={acknowledge.isPending}>
              {acknowledge.isPending ? "Registrando..." : "Confirmar contato"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
