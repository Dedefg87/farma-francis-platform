import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Inbox,
  Mail,
  MapPin,
  Phone,
  Pill,
} from "lucide-react";
import { formatDate, initials, RefillBadge, StatusBadge } from "./crm-shared";

type CustomersTableProps = {
  rows: any[];
  pagination?: {
    total: number;
    totalPages: number;
    currentPage: number;
    pageSize: number;
  };
  isLoading: boolean;
  page: number;
  onPageChange: (page: number) => void;
  onOpenDetails: (customerId: number) => void;
  onOpenMedications: (customerId: number, name: string, phone: string) => void;
  onCopyPhone: (phone: string) => void;
};

export default function CustomersTable({
  rows,
  pagination,
  isLoading,
  page,
  onPageChange,
  onOpenDetails,
  onOpenMedications,
  onCopyPhone,
}: CustomersTableProps) {
  const pageSize = pagination?.pageSize ?? 25;

  return (
    <Card className="border-border/70 shadow-sm">
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <div>
          <CardTitle className="text-base">Base de clientes</CardTitle>
          <CardDescription>
            {pagination
              ? `${pagination.total} cliente(s) encontrado(s)`
              : "Carregando clientes..."}
          </CardDescription>
        </div>
        <Badge variant="secondary" className="font-normal">
          Página {pagination?.currentPage ?? page} de{" "}
          {pagination?.totalPages || 1}
        </Badge>
      </CardHeader>
      <CardContent className="pt-0">
        {isLoading ? (
          <div className="space-y-2 py-2">
            {Array.from({ length: 6 }).map((_, index) => (
              <div
                key={index}
                className="flex items-center gap-3 rounded-lg border p-3"
              >
                <Skeleton className="h-9 w-9 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-1/3" />
                  <Skeleton className="h-3 w-1/4" />
                </div>
                <Skeleton className="h-6 w-24" />
              </div>
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Inbox className="h-6 w-6" />
            </div>
            <p className="text-sm font-medium">Nenhum cliente encontrado</p>
            <p className="text-xs text-muted-foreground">
              Ajuste a busca ou cadastre um novo cliente.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="min-w-[220px]">Cliente</TableHead>
                    <TableHead>Medicamentos</TableHead>
                    <TableHead>Localização</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Cadastro</TableHead>
                    <TableHead className="text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(row => {
                    const customer = row.customer ?? {};
                    return (
                      <TableRow key={customer.id} className="group">
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <Avatar className="h-9 w-9 border">
                              {customer.photoUrl ? (
                                <AvatarImage
                                  src={customer.photoUrl}
                                  alt={customer.name}
                                />
                              ) : null}
                              <AvatarFallback className="bg-primary/10 text-xs font-semibold text-primary">
                                {initials(customer.name)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenDetails(Number(customer.id))
                                }
                                className="truncate text-left font-medium text-foreground hover:text-primary"
                              >
                                {customer.name}
                              </button>
                              <div className="mt-0.5 flex flex-col gap-0.5 text-xs text-muted-foreground">
                                {customer.phone ? (
                                  <button
                                    type="button"
                                    onClick={() => onCopyPhone(customer.phone)}
                                    className="flex items-center gap-1 hover:text-primary"
                                  >
                                    <Phone className="h-3 w-3" />
                                    {customer.phone}
                                    <Copy className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-60" />
                                  </button>
                                ) : null}
                                {customer.email ? (
                                  <span className="flex items-center gap-1">
                                    <Mail className="h-3 w-3" />
                                    <span className="max-w-[220px] truncate">
                                      {customer.email}
                                    </span>
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          {row.treatmentsCount > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className="gap-1 font-medium"
                              >
                                <Pill className="h-3 w-3" />
                                {row.treatmentsCount}
                              </Badge>
                              <RefillBadge
                                nextRefillDate={row.nextRefillDate}
                                overdueTreatments={row.overdueTreatments}
                              />
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              Não cadastrado
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {customer.city || customer.state ? (
                            <span className="flex items-center gap-1 text-sm text-muted-foreground">
                              <MapPin className="h-3.5 w-3.5" />
                              {[customer.city, customer.state]
                                .filter(Boolean)
                                .join(" / ")}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              —
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={customer.status} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                          {formatDate(customer.createdAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onOpenDetails(Number(customer.id))}
                            >
                              <Eye className="mr-1.5 h-4 w-4" />
                              Detalhes
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                onOpenMedications(
                                  Number(customer.id),
                                  customer.name || "Cliente",
                                  customer.phone || ""
                                )
                              }
                            >
                              <Pill className="mr-1.5 h-4 w-4" />
                              Medicamentos
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {pagination && pagination.totalPages > 1 ? (
              <div className="mt-4 flex items-center justify-between">
                <p className="text-xs text-muted-foreground">
                  Mostrando {(pagination.currentPage - 1) * pageSize + 1}–
                  {Math.min(
                    pagination.currentPage * pageSize,
                    pagination.total
                  )}{" "}
                  de {pagination.total}
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => onPageChange(Math.max(1, page - 1))}
                  >
                    <ChevronLeft className="mr-1 h-4 w-4" />
                    Anterior
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= pagination.totalPages}
                    onClick={() => onPageChange(page + 1)}
                  >
                    Próxima
                    <ChevronRight className="ml-1 h-4 w-4" />
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
