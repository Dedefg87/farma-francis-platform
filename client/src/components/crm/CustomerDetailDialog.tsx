import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  Copy,
  Mail,
  MapPin,
  Phone,
  Pill,
  StickyNote,
  Tag as TagIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  daysUntil,
  formatCurrency,
  formatDate,
  InfoField,
  initials,
  StatusBadge,
} from "./crm-shared";

type CustomerDetailDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerId: number | null;
  fallbackCustomer?: any;
  onEditMedications: (customerId: number, name: string, phone: string) => void;
};

export default function CustomerDetailDialog({
  open,
  onOpenChange,
  customerId,
  fallbackCustomer,
  onEditMedications,
}: CustomerDetailDialogProps) {
  const { data: fullData, isLoading } = trpc.crm.getCustomerFullData.useQuery(
    { customerId: customerId! },
    { enabled: !!customerId }
  );

  const detailCustomer: any = fullData ?? null;
  const detailTreatments = (fullData?.treatments ?? []) as any[];
  const detailTags = (fullData?.tags ?? []) as any[];

  const copyPhone = (phone: string) => {
    navigator.clipboard.writeText(phone).catch(() => {});
    toast.success("Telefone copiado!");
  };

  const resolvedId = Number(
    detailCustomer?.id || fallbackCustomer?.id || customerId
  );
  const resolvedName =
    detailCustomer?.name || fallbackCustomer?.name || "Cliente";
  const resolvedPhone = detailCustomer?.phone || fallbackCustomer?.phone || "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <Avatar className="h-11 w-11 border">
              {detailCustomer?.photoUrl ? (
                <AvatarImage
                  src={detailCustomer.photoUrl}
                  alt={detailCustomer?.name || "Cliente"}
                />
              ) : null}
              <AvatarFallback className="bg-primary/10 text-sm font-semibold text-primary">
                {initials(detailCustomer?.name || fallbackCustomer?.name)}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <DialogTitle className="truncate">{resolvedName}</DialogTitle>
              <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {detailCustomer?.phone ? (
                  <span className="flex items-center gap-1">
                    <Phone className="h-3 w-3" />
                    {detailCustomer.phone}
                    <button
                      type="button"
                      onClick={() => copyPhone(detailCustomer.phone)}
                      className="ml-0.5 text-muted-foreground transition-colors hover:text-primary"
                      title="Copiar telefone"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                  </span>
                ) : null}
                {detailCustomer?.email ? (
                  <span className="flex items-center gap-1">
                    <Mail className="h-3 w-3" />
                    {detailCustomer.email}
                  </span>
                ) : null}
              </DialogDescription>
            </div>
            <div className="ml-auto">
              <StatusBadge
                status={detailCustomer?.status || fallbackCustomer?.status}
              />
            </div>
          </div>
        </DialogHeader>

        {isLoading ? (
          <div className="space-y-3 py-4">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <Tabs defaultValue="resumo" className="py-2">
            <TabsList className="w-full justify-start">
              <TabsTrigger value="resumo">Resumo</TabsTrigger>
              <TabsTrigger value="medicamentos">
                Medicamentos ({detailTreatments.length})
              </TabsTrigger>
              <TabsTrigger value="etiquetas">
                Etiquetas ({detailTags.length})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="resumo" className="space-y-5 pt-3">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <InfoField
                  label="CPF/CNPJ"
                  value={detailCustomer?.cpfCnpj || "—"}
                />
                <InfoField
                  label="Nascimento"
                  value={formatDate(detailCustomer?.birthDate)}
                />
                <InfoField
                  label="Cadastro"
                  value={formatDate(detailCustomer?.createdAt)}
                />
                <InfoField
                  label="Última compra"
                  value={formatDate(
                    detailCustomer?.lastPurchaseAt ||
                      fallbackCustomer?.lastPurchaseDate
                  )}
                />
                <InfoField
                  label="Valor total (LTV)"
                  value={formatCurrency(detailCustomer?.ltvValue)}
                />
                <InfoField
                  label="Origem"
                  value={detailCustomer?.source || "—"}
                />
              </div>

              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  Endereço
                </p>
                <p className="mt-1 flex items-start gap-1.5 text-sm">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  {[
                    detailCustomer?.address,
                    detailCustomer?.city,
                    detailCustomer?.state,
                    detailCustomer?.zipCode,
                  ]
                    .filter(Boolean)
                    .join(", ") || "—"}
                </p>
              </div>

              {detailCustomer?.notes ? (
                <div>
                  <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    <StickyNote className="h-3.5 w-3.5" />
                    Observações
                  </p>
                  <div className="mt-2 whitespace-pre-wrap rounded-lg bg-muted/50 p-3 text-sm">
                    {detailCustomer.notes}
                  </div>
                </div>
              ) : null}
            </TabsContent>

            <TabsContent value="medicamentos" className="space-y-2 pt-3">
              {detailTreatments.length === 0 ? (
                <div className="flex flex-col items-center gap-1 py-10 text-center">
                  <Pill className="h-6 w-6 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    Nenhum medicamento cadastrado pelo atendimento.
                  </p>
                </div>
              ) : (
                detailTreatments.map((treatment: any) => {
                  const days = daysUntil(treatment.dataFimPrevisto);
                  const overdue = days !== null && days < 0;
                  const soon = days !== null && days >= 0 && days <= 7;
                  return (
                    <div
                      key={treatment.id}
                      className={cn(
                        "rounded-lg border p-3",
                        overdue && "border-red-200 bg-red-50/40",
                        soon && !overdue && "border-amber-200 bg-amber-50/40"
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-medium">
                          <Pill className="h-4 w-4 text-primary" />
                          {treatment.nomeMedicamento}
                        </div>
                        {overdue ? (
                          <Badge
                            variant="outline"
                            className="border-red-200 bg-red-50 text-red-700"
                          >
                            Vencido
                          </Badge>
                        ) : soon ? (
                          <Badge
                            variant="outline"
                            className="border-amber-200 bg-amber-50 text-amber-700"
                          >
                            {days === 0 ? "Acaba hoje" : `Acaba em ${days}d`}
                          </Badge>
                        ) : (
                          <Badge variant="outline">
                            {formatDate(treatment.dataFimPrevisto)}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-3 text-xs text-muted-foreground sm:grid-cols-4">
                        <div>
                          <p className="text-[11px] uppercase tracking-wide">
                            Por dia
                          </p>
                          <p className="mt-0.5 text-sm text-foreground">
                            {treatment.posologiaDiaria ?? "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-wide">
                            Qtd. caixa
                          </p>
                          <p className="mt-0.5 text-sm text-foreground">
                            {treatment.qtdCaixa ?? "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-wide">
                            Última compra
                          </p>
                          <p className="mt-0.5 text-sm text-foreground">
                            {formatDate(treatment.dataUltimaCompra)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-wide">
                            Fim previsto
                          </p>
                          <p className="mt-0.5 text-sm text-foreground">
                            {formatDate(treatment.dataFimPrevisto)}
                          </p>
                        </div>
                      </div>
                      {treatment.observacoes ? (
                        <p className="mt-2 text-xs text-muted-foreground">
                          {treatment.observacoes}
                        </p>
                      ) : null}
                    </div>
                  );
                })
              )}
            </TabsContent>

            <TabsContent value="etiquetas" className="pt-3">
              {detailTags.length === 0 ? (
                <div className="flex flex-col items-center gap-1 py-10 text-center">
                  <TagIcon className="h-6 w-6 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    Nenhuma etiqueta atribuída.
                  </p>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {detailTags.map((tag: any) => (
                    <Badge key={tag.id} variant="secondary" className="gap-1">
                      {tag.icon ? <span>{tag.icon}</span> : null}
                      {tag.name}
                    </Badge>
                  ))}
                </div>
              )}
            </TabsContent>
          </Tabs>
        )}

        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            className="mr-auto"
            onClick={() => {
              if (!resolvedId) {
                toast.error("Cliente sem cadastro no CRM");
                return;
              }
              onEditMedications(resolvedId, resolvedName, resolvedPhone);
            }}
          >
            <Pill className="mr-2 h-4 w-4" />
            Editar medicamentos / lembretes
          </Button>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
