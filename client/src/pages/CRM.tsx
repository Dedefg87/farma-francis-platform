import FarmaDashboardLayout from "@/components/FarmaDashboardLayout";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  Calendar,
  Inbox,
  Pill,
  Plus,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import CRMPanel from "@/components/CRMPanel";
import CustomerDetailDialog from "@/components/crm/CustomerDetailDialog";
import NewCustomerDialog from "@/components/crm/NewCustomerDialog";
import CustomersTable from "@/components/crm/CustomersTable";
import {
  daysUntil,
  formatDate,
  StatCard,
  type StatusFilter,
} from "@/components/crm/crm-shared";
import { useEffect, useState } from "react";
import { toast } from "sonner";

const PAGE_SIZE = 25;

export default function CRM() {
  const utils = trpc.useUtils();

  const [page, setPage] = useState(1);
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(
    null
  );
  const [showCustomerDetails, setShowCustomerDetails] = useState(false);
  const [crmCustomer, setCrmCustomer] = useState<{
    id: number;
    name: string;
    phone: string;
  } | null>(null);
  const [isCustomerDialogOpen, setIsCustomerDialogOpen] = useState(false);

  // Busca com debounce (o servidor filtra por nome/email/telefone).
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const { data, isLoading, isFetching } = trpc.crm.list.useQuery({
    page,
    pageSize: PAGE_SIZE,
    search: debouncedSearch || undefined,
    status: statusFilter === "all" ? undefined : statusFilter,
  });

  const { data: stats } = trpc.crm.stats.useQuery();

  // Reposições que os atendentes cadastraram e vencem nos próximos 7 dias.
  const { data: upcoming = [] } = trpc.crm.getUpcomingTreatments.useQuery({
    daysAhead: 7,
  });

  const rows = (data?.customers ?? []) as any[];
  const pagination = data?.pagination;

  const refreshAll = () => {
    utils.crm.list.invalidate();
    utils.crm.stats.invalidate();
    utils.crm.getUpcomingTreatments.invalidate();
  };

  const openCustomerDetails = (customerId: number) => {
    setSelectedCustomerId(customerId);
    setShowCustomerDetails(true);
  };

  const openCrmReminders = (
    customerId: number,
    name: string,
    phone: string
  ) => {
    if (!customerId) {
      toast.error("Cliente sem cadastro no CRM");
      return;
    }
    setShowCustomerDetails(false);
    setCrmCustomer({ id: customerId, name, phone });
  };

  const copyPhone = (phone: string) => {
    navigator.clipboard.writeText(phone).catch(() => {});
    toast.success("Telefone copiado!");
  };

  const selectedRow = rows.find(row => row.customer?.id === selectedCustomerId);
  const fallbackCustomer = selectedRow
    ? {
        ...selectedRow.customer,
        lastPurchaseDate: selectedRow.lastPurchaseDate,
      }
    : undefined;

  return (
    <FarmaDashboardLayout>
      <div className="mx-auto w-full max-w-[1500px] space-y-6">
        {/* Cabeçalho */}
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Users className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                CRM
              </h1>
              <p className="text-sm text-muted-foreground">
                Clientes, medicamentos e reposições registrados pelo atendimento
              </p>
            </div>
          </div>

          <Button
            className="gap-2 shadow-sm"
            onClick={() => setIsCustomerDialogOpen(true)}
          >
            <Plus className="h-4 w-4" />
            Novo cliente
          </Button>
        </div>

        {/* Indicadores */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            icon={Users}
            label="Clientes cadastrados"
            value={stats?.totalCustomers ?? pagination?.total ?? 0}
            hint={`${stats?.activeCustomers ?? 0} ativos`}
          />
          <StatCard
            icon={Pill}
            label="Com medicamento"
            value={stats?.customersWithTreatments ?? 0}
            hint={`${stats?.activeTreatments ?? 0} tratamentos ativos`}
            tone="emerald"
          />
          <StatCard
            icon={Calendar}
            label="Reposições em 7 dias"
            value={stats?.upcomingTreatments ?? upcoming.length}
            hint="medicamentos acabando"
            tone="amber"
          />
          <StatCard
            icon={AlertTriangle}
            label="Tratamentos vencidos"
            value={stats?.overdueTreatments ?? 0}
            hint="precisam de atenção"
            tone="red"
          />
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-4">
            {/* Barra de filtros */}
            <div className="flex flex-col gap-3 rounded-xl border bg-card p-3 shadow-sm sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Buscar por nome, email ou telefone..."
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  className="pl-9"
                />
              </div>
              <div className="flex items-center gap-2">
                <Select
                  value={statusFilter}
                  onValueChange={value => {
                    setStatusFilter(value as StatusFilter);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="w-[160px]">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos os status</SelectItem>
                    <SelectItem value="active">Ativos</SelectItem>
                    <SelectItem value="inactive">Inativos</SelectItem>
                    <SelectItem value="blocked">Bloqueados</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={refreshAll}
                  title="Atualizar dados"
                >
                  <RefreshCw
                    className={cn("h-4 w-4", isFetching && "animate-spin")}
                  />
                </Button>
              </div>
            </div>

            <CustomersTable
              rows={rows}
              pagination={pagination}
              isLoading={isLoading}
              page={page}
              onPageChange={setPage}
              onOpenDetails={openCustomerDetails}
              onOpenMedications={openCrmReminders}
              onCopyPhone={copyPhone}
            />
          </div>

          {/* Painel lateral */}
          <aside className="space-y-4">
            <Card className="border-border/70 shadow-sm">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <span className="flex h-7 w-7 items-center justify-center rounded-md bg-amber-50 text-amber-600">
                    <Calendar className="h-4 w-4" />
                  </span>
                  Reposições próximas
                </CardTitle>
                <CardDescription>
                  Medicamentos que vencem nos próximos 7 dias
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-0">
                {upcoming.length === 0 ? (
                  <div className="flex flex-col items-center gap-1 py-8 text-center">
                    <Inbox className="h-6 w-6 text-muted-foreground" />
                    <p className="text-sm text-muted-foreground">
                      Nenhuma reposição nos próximos 7 dias.
                    </p>
                  </div>
                ) : (
                  <div className="max-h-[420px] space-y-1 overflow-y-auto pr-1">
                    {upcoming.map((item: any, index: number) => {
                      const days = daysUntil(item.treatment?.dataFimPrevisto);
                      return (
                        <button
                          key={item.treatment?.id ?? index}
                          type="button"
                          onClick={() =>
                            openCustomerDetails(Number(item.customer?.id))
                          }
                          className="flex w-full items-start justify-between gap-3 rounded-lg border border-transparent p-2.5 text-left transition-colors hover:border-border hover:bg-muted/50"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">
                              {item.customer?.name || "Cliente"}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {item.treatment?.nomeMedicamento || "Medicamento"}
                            </p>
                          </div>
                          <div className="shrink-0 text-right">
                            <Badge
                              variant="outline"
                              className={cn(
                                "font-medium",
                                days !== null && days <= 3
                                  ? "border-orange-200 bg-orange-50 text-orange-700"
                                  : "border-amber-200 bg-amber-50 text-amber-700"
                              )}
                            >
                              {days === null
                                ? formatDate(item.treatment?.dataFimPrevisto)
                                : days <= 0
                                  ? "Hoje"
                                  : `${days}d`}
                            </Badge>
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {formatDate(item.treatment?.dataFimPrevisto)}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
                {upcoming.length > 0 ? (
                  <p className="mt-3 border-t pt-3 text-[11px] text-muted-foreground">
                    Clique em um item para abrir o cliente e editar os
                    medicamentos.
                  </p>
                ) : null}
              </CardContent>
            </Card>

            <Card className="border-border/70 bg-muted/30 shadow-sm">
              <CardContent className="flex gap-3 p-4">
                <Pill className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Os medicamentos, posologias e datas de término são preenchidos
                  pelos atendentes durante o atendimento e aparecem aqui
                  automaticamente.
                </p>
              </CardContent>
            </Card>
          </aside>
        </div>

        <NewCustomerDialog
          open={isCustomerDialogOpen}
          onOpenChange={setIsCustomerDialogOpen}
        />

        <CustomerDetailDialog
          open={showCustomerDetails}
          onOpenChange={open => {
            setShowCustomerDetails(open);
            if (!open) setSelectedCustomerId(null);
          }}
          customerId={selectedCustomerId}
          fallbackCustomer={fallbackCustomer}
          onEditMedications={openCrmReminders}
        />

        {/* [CRM-INTERLINK] Mesmo painel usado no atendimento (/agent/messages) */}
        {crmCustomer ? (
          <CRMPanel
            customerId={crmCustomer.id}
            customerName={crmCustomer.name}
            customerPhone={crmCustomer.phone}
            open={!!crmCustomer}
            onOpenChange={open => {
              if (!open) {
                setCrmCustomer(null);
                refreshAll();
              }
            }}
          />
        ) : null}
      </div>
    </FarmaDashboardLayout>
  );
}
