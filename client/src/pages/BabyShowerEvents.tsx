import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FarmaDashboardLayout } from "@/components/FarmaDashboardLayout";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import {
  Calendar,
  Copy,
  ExternalLink,
  Gift,
  Package,
  Plus,
  Settings,
  Trash2,
  Users,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "wouter";

interface BabyShowerEventSummary {
  event: {
    id: number | string;
    eventName: string;
    eventCode: string;
    status: string;
    walletBalance?: string | number | null;
    totalGuests?: number | null;
    totalDiapersCount?: number | null;
    availableDiapersCount?: number | null;
    eventDate?: string | Date | null;
    createdAt?: string | Date | null;
    publicLink?: string | null;
  };
  motherName?: string | null;
  motherPhone?: string | null;
}

const money = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function formatMoney(value: unknown): string {
  const amount = Number(value || 0);
  return money.format(Number.isFinite(amount) ? amount : 0);
}

function statusLabel(status: string): string {
  if (status === "active") return "Ativo";
  if (status === "closed") return "Encerrado";
  if (status === "cancelled") return "Cancelado";
  return status || "—";
}

export default function BabyShowerEvents() {
  const [, navigate] = useLocation();
  const { data, isLoading, refetch } = trpc.babyShower.listEvents.useQuery({
    limit: 50,
  });
  const { data: productCatalog = [], refetch: refetchProducts } =
    trpc.babyShower.listProductCatalog.useQuery();
  const deleteMutation = trpc.babyShower.deleteEvent.useMutation({
    onSuccess: () => {
      toast.success(
        "Evento removido; produtos permaneceram no catálogo permanente."
      );
      refetch();
      refetchProducts();
    },
    onError: error => toast.error(`Erro ao apagar evento: ${error.message}`),
  });

  const events = (data || []) as BabyShowerEventSummary[];
  const activeEvents = events.filter(
    item => item.event.status === "active"
  ).length;
  const totalRaised = events.reduce(
    (sum, item) => sum + Number(item.event.walletBalance || 0),
    0
  );
  const totalGuests = events.reduce(
    (sum, item) => sum + Number(item.event.totalGuests || 0),
    0
  );

  const publicUrl = (item: BabyShowerEventSummary) =>
    item.event.publicLink ||
    `${window.location.origin}/cha-de-bebe/${item.event.eventCode}`;

  const copyLink = async (item: BabyShowerEventSummary) => {
    try {
      await navigator.clipboard.writeText(publicUrl(item));
      toast.success("Link copiado!");
    } catch {
      toast.error("Não foi possível copiar o link");
    }
  };

  const deleteEvent = (id: number, name: string) => {
    if (
      confirm(
        `Tem certeza que deseja apagar o evento "${name}"?\n\nCompras, retiradas e contagens deste evento serão removidas. Produtos permanentes permanecem no catálogo e são copiados para novos eventos.`
      )
    ) {
      deleteMutation.mutate({ id });
    }
  };

  return (
    <FarmaDashboardLayout>
      <div className="mx-auto w-full max-w-[1500px] space-y-6 pb-8">
        <header className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-950 p-6 text-white md:flex-row md:items-end">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-pink-300">
              Chá de Bebê
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">Eventos</h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-300">
              Gerencie listas, presentes, pagamentos, arrecadação e retiradas em
              um só lugar.
            </p>
          </div>
          <Button
            className="bg-pink-500 hover:bg-pink-400"
            onClick={() => navigate("/baby-shower/create")}
          >
            <Plus className="mr-2 h-4 w-4" /> Novo Evento
          </Button>
        </header>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[
            {
              label: "Eventos ativos",
              value: activeEvents,
              icon: Gift,
              hint: `${events.length} cadastrados`,
            },
            {
              label: "Total arrecadado",
              value: formatMoney(totalRaised),
              icon: Wallet,
              hint: "Eventos exibidos",
            },
            {
              label: "Convidados pagos",
              value: totalGuests,
              icon: Users,
              hint: "Total por evento",
            },
            {
              label: "Cadastros",
              value: events.length,
              icon: Calendar,
              hint: "Limite: 50 eventos",
            },
          ].map(card => {
            const Icon = card.icon;
            return (
              <Card key={card.label} className="border-slate-200 shadow-sm">
                <CardContent className="p-5">
                  <div className="flex items-start justify-between">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        {card.label}
                      </p>
                      <p className="mt-2 text-2xl font-bold text-slate-950">
                        {card.value}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">{card.hint}</p>
                    </div>
                    <div className="rounded-xl bg-pink-50 p-2.5 text-pink-600">
                      <Icon className="h-5 w-5" />
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>

        <Card className="overflow-hidden border-slate-200 shadow-sm">
          <CardHeader className="border-b border-slate-100">
            <CardTitle>Eventos de Chá de Bebê</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="py-12 text-center text-sm text-slate-500">
                Carregando eventos...
              </div>
            ) : events.length === 0 ? (
              <div className="py-14 text-center">
                <Gift className="mx-auto h-10 w-10 text-slate-300" />
                <h3 className="mt-3 font-semibold text-slate-800">
                  Nenhum evento criado ainda
                </h3>
                <p className="mt-1 text-sm text-slate-500">
                  Crie uma lista e compartilhe com sua família.
                </p>
                <Button
                  className="mt-4 bg-pink-500 hover:bg-pink-400"
                  onClick={() => navigate("/baby-shower/create")}
                >
                  <Plus className="mr-2 h-4 w-4" /> Criar Primeiro Evento
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {events.map(item => {
                  const id = Number(item.event.id);
                  return (
                    <div
                      key={String(item.event.id)}
                      className="p-4 transition-colors hover:bg-slate-50 md:p-5"
                    >
                      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate font-semibold text-slate-950">
                              {item.event.eventName}
                            </h3>
                            <Badge
                              variant={
                                item.event.status === "active"
                                  ? "default"
                                  : "secondary"
                              }
                            >
                              {statusLabel(item.event.status)}
                            </Badge>
                          </div>
                          <p className="mt-1 text-sm text-slate-500">
                            {item.motherName || "Responsável"} • Código{" "}
                            {item.event.eventCode}
                            {item.event.eventDate
                              ? ` • ${new Date(item.event.eventDate).toLocaleDateString("pt-BR")}`
                              : ""}
                          </p>
                          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
                            <span className="font-semibold text-emerald-700">
                              {formatMoney(item.event.walletBalance)}
                            </span>
                            <span className="text-slate-600">
                              {Number(item.event.totalGuests || 0)} convidados
                            </span>
                            <span className="text-slate-600">
                              {Number(item.event.availableDiapersCount || 0)}{" "}
                              disponíveis
                            </span>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => copyLink(item)}
                            title="Copiar link"
                          >
                            <Copy className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              window.open(publicUrl(item), "_blank")
                            }
                            title="Abrir página pública"
                          >
                            <ExternalLink className="h-4 w-4" />
                          </Button>
                          <Button
                            size="sm"
                            onClick={() =>
                              navigate(`/baby-shower/manage/${id}`)
                            }
                          >
                            <Settings className="mr-1 h-4 w-4" /> Gerenciar
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-red-600 hover:bg-red-50 hover:text-red-700"
                            onClick={() =>
                              deleteEvent(id, item.event.eventName)
                            }
                            disabled={deleteMutation.isPending}
                            title="Excluir evento"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-slate-200 shadow-sm">
          <CardHeader className="border-b border-slate-100">
            <div className="flex flex-col justify-between gap-2 md:flex-row md:items-center">
              <div>
                <CardTitle>Catálogo permanente de produtos</CardTitle>
                <p className="mt-1 text-sm text-slate-500">
                  Produtos não desaparecem quando um evento é apagado. Novos
                  eventos recebem estes itens; ajuste estoque, status e
                  disponibilidade por evento.
                </p>
              </div>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
                {productCatalog.length} produtos
              </span>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {productCatalog.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">
                Nenhum produto permanente. Adicione produtos em um evento.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[850px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50">
                      <th className="px-4 py-3 text-left">Produto</th>
                      <th className="px-4 py-3 text-left">Tipo</th>
                      <th className="px-4 py-3 text-right">Preço</th>
                      <th className="px-4 py-3 text-right">Conteúdo</th>
                      <th className="px-4 py-3 text-left">Estoque</th>
                      <th className="px-4 py-3 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productCatalog.map(pkg => {
                      const soldOut = pkg.stockLimit === 0;
                      const inactive = pkg.isActive !== 1;
                      const stock =
                        pkg.stockLimit == null
                          ? "Sem limite"
                          : soldOut
                            ? "Esgotado"
                            : `${pkg.stockLimit} por evento`;
                      return (
                        <tr
                          key={pkg.id}
                          className="border-b border-slate-100 last:border-0"
                        >
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-950">
                              {pkg.packageName}
                            </p>
                            {pkg.sizeLabel ? (
                              <p className="text-xs text-slate-500">
                                {pkg.sizeLabel}
                              </p>
                            ) : null}
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {pkg.giftType}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums">
                            {formatMoney(pkg.price)}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums">
                            {pkg.quantityRepresented || 1}
                          </td>
                          <td className="px-4 py-3">{stock}</td>
                          <td className="px-4 py-3">
                            <span
                              className={`rounded-full px-2 py-1 text-xs font-semibold ${
                                inactive
                                  ? "bg-slate-100 text-slate-500"
                                  : soldOut
                                    ? "bg-red-50 text-red-700"
                                    : "bg-emerald-50 text-emerald-700"
                              }`}
                            >
                              {inactive
                                ? "Inativo"
                                : soldOut
                                  ? "Sem estoque"
                                  : "Ativo"}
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
      </div>
    </FarmaDashboardLayout>
  );
}
