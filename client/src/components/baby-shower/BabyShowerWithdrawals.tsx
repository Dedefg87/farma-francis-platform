import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { CheckCircle, Package, PackageCheck, Truck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

interface BabyShowerWithdrawal {
  id: number | string;
  quantity: number;
  diaperSize?: string | null;
  requestedAt?: string | Date | null;
  createdAt?: string | Date | null;
  deliveryMethod?: string | null;
  notes?: string | null;
  status?: string | null;
}

const statusLabels: Record<string, string> = {
  requested: "Solicitada",
  preparing: "Em preparo",
  ready: "Pronta",
  delivered: "Entregue",
  cancelled: "Cancelada",
};

export function BabyShowerWithdrawals({
  eventId,
  availableDiapersCount,
  withdrawals,
  onChanged,
}: {
  eventId: number;
  availableDiapersCount: number;
  withdrawals: BabyShowerWithdrawal[];
  onChanged: () => void;
}) {
  const [quantity, setQuantity] = useState("1");
  const [diaperSize, setDiaperSize] = useState("");
  const [notes, setNotes] = useState("");
  const [deliveryMethod, setDeliveryMethod] = useState<"pickup" | "delivery">(
    "pickup"
  );

  const createWithdrawal = trpc.babyShower.createWithdrawal.useMutation({
    onSuccess: () => {
      toast.success("Retirada registrada e tarefa criada na operação.");
      setQuantity("1");
      setDiaperSize("");
      setNotes("");
      setDeliveryMethod("pickup");
      onChanged();
    },
    onError: err => toast.error(err.message),
  });

  const requestedQuantity = Math.max(0, Number(quantity) || 0);
  const canSubmit =
    requestedQuantity >= 1 &&
    requestedQuantity <= availableDiapersCount &&
    !createWithdrawal.isPending;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[360px_1fr]">
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
        <h3 className="flex items-center gap-2 font-semibold text-slate-950">
          <PackageCheck className="h-4 w-4 text-pink-600" />
          Nova retirada
        </h3>
        <p className="mt-1 text-xs text-slate-500">
          {availableDiapersCount} fraldas disponíveis para retirada.
        </p>

        <form
          className="mt-4 space-y-3"
          onSubmit={event => {
            event.preventDefault();
            if (!canSubmit) return;
            createWithdrawal.mutate({
              eventId,
              withdrawalType: "diapers",
              diaperSize: diaperSize.trim() || undefined,
              quantity: requestedQuantity,
              deliveryMethod,
              notes: notes.trim() || undefined,
            });
          }}
        >
          <div className="space-y-1.5">
            <Label>Quantidade *</Label>
            <Input
              type="number"
              min={1}
              max={Math.max(1, availableDiapersCount)}
              value={quantity}
              onChange={event => setQuantity(event.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label>Tamanho</Label>
            <Input
              value={diaperSize}
              onChange={event => setDiaperSize(event.target.value)}
              placeholder="P, M, G, GG..."
            />
          </div>
          <div className="space-y-1.5">
            <Label>Entrega</Label>
            <select
              value={deliveryMethod}
              onChange={event =>
                setDeliveryMethod(event.target.value as "pickup" | "delivery")
              }
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="pickup">Retirada na farmácia</option>
              <option value="delivery">Entrega</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label>Observações</Label>
            <Textarea
              value={notes}
              onChange={event => setNotes(event.target.value)}
              placeholder="Referência, tamanho ou instrução..."
              className="min-h-[90px]"
            />
          </div>
          <Button
            type="submit"
            className="w-full bg-pink-600 hover:bg-pink-700"
            disabled={!canSubmit}
          >
            <Truck className="mr-2 h-4 w-4" />
            {createWithdrawal.isPending
              ? "Registrando..."
              : "Registrar retirada"}
          </Button>
        </form>
      </div>

      <div className="rounded-xl border border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-100 p-4">
          <h3 className="font-semibold text-slate-950">
            Histórico de retiradas
          </h3>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
            {withdrawals.length}
          </span>
        </div>
        {withdrawals.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            <Package className="mx-auto mb-2 h-8 w-8 opacity-40" />
            Nenhuma retirada registrada.
          </div>
        ) : (
          <div className="max-h-[420px] overflow-y-auto">
            {withdrawals.map(item => (
              <div
                key={String(item.id)}
                className="border-b border-slate-100 p-4 last:border-0"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium text-slate-950">
                      {item.quantity} unidades
                      {item.diaperSize ? ` • Tam. ${item.diaperSize}` : ""}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {item.requestedAt || item.createdAt
                        ? new Date(
                            item.requestedAt || item.createdAt || ""
                          ).toLocaleString("pt-BR")
                        : "Data não informada"}
                      {" • "}
                      {item.deliveryMethod === "delivery"
                        ? "Entrega"
                        : "Retirada"}
                    </p>
                    {item.notes ? (
                      <p className="mt-2 text-sm text-slate-600">
                        {item.notes}
                      </p>
                    ) : null}
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-600">
                    {item.status === "delivered" ? (
                      <CheckCircle className="h-3 w-3" />
                    ) : null}
                    {statusLabels[item.status || "requested"] ??
                      item.status ??
                      "Solicitada"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
