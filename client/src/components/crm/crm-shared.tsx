import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ComponentType, ReactNode } from "react";

export type StatusFilter = "all" | "active" | "inactive" | "blocked";

export function formatDate(value: unknown): string {
  if (!value) return "—";
  const date = new Date(value as any);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("pt-BR");
}

export function formatCurrency(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return number.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function daysUntil(value: unknown): number | null {
  if (!value) return null;
  const date = new Date(value as any);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(date);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

export function initials(name?: string | null): string {
  if (!name) return "?";
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(part => part[0]?.toUpperCase() ?? "")
    .join("");
}

const statusConfig: Record<
  string,
  { label: string; className: string; dot: string }
> = {
  active: {
    label: "Ativo",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
    dot: "bg-emerald-500",
  },
  inactive: {
    label: "Inativo",
    className: "border-slate-200 bg-slate-50 text-slate-600",
    dot: "bg-slate-400",
  },
  blocked: {
    label: "Bloqueado",
    className: "border-red-200 bg-red-50 text-red-700",
    dot: "bg-red-500",
  },
};

export function StatusBadge({ status }: { status?: string | null }) {
  const config = statusConfig[status || "active"] ?? statusConfig.active;
  return (
    <Badge
      variant="outline"
      className={cn("gap-1.5 font-medium", config.className)}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", config.dot)} />
      {config.label}
    </Badge>
  );
}

export function RefillBadge({
  nextRefillDate,
  overdueTreatments,
}: {
  nextRefillDate?: unknown;
  overdueTreatments?: number;
}) {
  if (overdueTreatments && overdueTreatments > 0) {
    return (
      <Badge
        variant="outline"
        className="gap-1.5 border-red-200 bg-red-50 text-red-700"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
        {overdueTreatments} vencido{overdueTreatments > 1 ? "s" : ""}
      </Badge>
    );
  }
  const days = daysUntil(nextRefillDate);
  if (days === null)
    return <span className="text-xs text-muted-foreground">—</span>;
  if (days <= 0) {
    return (
      <Badge
        variant="outline"
        className="border-orange-200 bg-orange-50 text-orange-700"
      >
        Acaba hoje
      </Badge>
    );
  }
  if (days <= 3) {
    return (
      <Badge
        variant="outline"
        className="border-orange-200 bg-orange-50 text-orange-700"
      >
        Acaba em {days}d
      </Badge>
    );
  }
  if (days <= 7) {
    return (
      <Badge
        variant="outline"
        className="border-amber-200 bg-amber-50 text-amber-700"
      >
        Acaba em {days}d
      </Badge>
    );
  }
  return (
    <span className="text-xs text-muted-foreground">
      {formatDate(nextRefillDate)}
    </span>
  );
}

export function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  tone = "blue",
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: "blue" | "amber" | "red" | "emerald";
}) {
  const tones = {
    blue: "bg-primary/10 text-primary",
    amber: "bg-amber-50 text-amber-600",
    red: "bg-red-50 text-red-600",
    emerald: "bg-emerald-50 text-emerald-600",
  };
  return (
    <Card className="border-border/70 shadow-sm">
      <CardContent className="flex items-start justify-between gap-4 p-5">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {label}
          </p>
          <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground">
            {value}
          </p>
          {hint ? (
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {hint}
            </p>
          ) : null}
        </div>
        <div
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg",
            tones[tone]
          )}
        >
          <Icon className="h-5 w-5" />
        </div>
      </CardContent>
    </Card>
  );
}

export function InfoField({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: ReactNode;
  icon?: ComponentType<{ className?: string }>;
}) {
  return (
    <div>
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <div className="mt-1 flex items-center gap-1.5 text-sm text-foreground">
        {Icon ? <Icon className="h-3.5 w-3.5 text-muted-foreground" /> : null}
        <span className="min-w-0 break-words">{value}</span>
      </div>
    </div>
  );
}
