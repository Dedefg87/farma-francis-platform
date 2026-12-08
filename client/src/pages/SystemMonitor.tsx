import React, { useState, useCallback } from "react";
import { trpc } from "@/lib/trpc";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  HardDrive,
  Database,
  Trash2,
  RefreshCw,
  AlertTriangle,
  CheckCircle,
  XCircle,
  BarChart3,
  Clock,
  FileText,
  Settings,
  Shield,
  Activity,
  Download,
  ExternalLink,
  Info,
  Terminal,
  Server,
  MemoryStick,
} from "lucide-react";
import FarmaDashboardLayout from "@/components/FarmaDashboardLayout";

interface StorageData {
  success: boolean;
  source?: string;
  disk?: {
    filesystem: string;
    size: string;
    used: string;
    available: string;
    usePct: string;
    mounted: string;
  };
  appSize?: string;
  totalRows?: number;
  timestamp?: string;
  error?: string;
}

interface TableStat {
  table_name: string;
  size_mb: number;
  table_rows: number;
}

interface CleanResult {
  type: string;
  deleted: number;
  message: string;
  error?: string;
}

interface CleanResponse {
  success: boolean;
  results: CleanResult[];
  timestamp: string;
}

interface SystemInfoResponse {
  success: boolean;
  environment: string;
  nodeVersion: string;
  platform: string;
  uptime: number;
  memoryUsage: NodeJS.MemoryUsage;
  database: { size_mb: number; status: string };
  timestamp: string;
}

interface HealthResponse {
  success: boolean;
  db: string;
  timestamp: string;
}

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
};

const formatUptime = (seconds: number): string => {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  return parts.join(" ") || "< 1m";
};

const getPercentage = (used: string, total: string): number => {
  const u = parseFloat(used) || 0;
  const t = parseFloat(total) || 0;
  if (t === 0) return 0;
  return Math.min(100, (u / t) * 100);
};

const getStatusColor = (pct: number): string => {
  if (pct >= 90) return "text-red-600 bg-red-50";
  if (pct >= 75) return "text-yellow-600 bg-yellow-50";
  if (pct >= 50) return "text-blue-600 bg-blue-50";
  return "text-green-600 bg-green-50";
};

export default function SystemMonitor() {
  const [cleanResults, setCleanResults] = useState<CleanResult[]>([]);
  const [cleaning, setCleaning] = useState(false);
  const [cleaningDb, setCleaningDb] = useState(false);
  const [dbConfirmOpen, setDbConfirmOpen] = useState(false);
  const [selectedCleanTypes, setSelectedCleanTypes] = useState<string[]>([]);
  const [lastCleanTimestamp, setLastCleanTimestamp] = useState<string | null>(
    null
  );

  const {
    data: storage,
    isLoading: storageLoading,
    error: storageError,
    refetch: refetchStorage,
  } = trpc.system.getStorage.useQuery(undefined, {
    refetchInterval: 30000,
    refetchOnWindowFocus: false,
  });

  const {
    data: dbSize,
    isLoading: dbSizeLoading,
    refetch: refetchDbSize,
  } = trpc.system.getDatabaseSize.useQuery(undefined, {
    refetchInterval: 60000,
    refetchOnWindowFocus: false,
  });

  const {
    data: tablesData,
    isLoading: tablesLoading,
    error: tablesError,
    refetch: refetchTables,
  } = trpc.system.getTableStats.useQuery(undefined, {
    refetchInterval: 60000,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const {
    data: systemInfo,
    isLoading: infoLoading,
    refetch: refetchSystemInfo,
  } = trpc.system.getSystemInfo.useQuery(undefined, {
    refetchInterval: 60000,
    refetchOnWindowFocus: false,
  });

  const {
    data: health,
    isLoading: healthLoading,
    refetch: refetchHealth,
  } = trpc.system.getHealth.useQuery(undefined, {
    refetchInterval: 15000,
    refetchOnWindowFocus: false,
  });

  const cleanMutation = trpc.system.clean.useMutation({
    onSuccess: data => {
      if (data.success) {
        setCleanResults(data.results);
        setLastCleanTimestamp(data.timestamp);
        toast.success("Limpeza concluída com sucesso!");
        refetchStorage();
        refetchDbSize();
        refetchTables();
      } else {
        toast.error("Erro na limpeza");
      }
      setCleaning(false);
    },
    onError: () => {
      toast.error("Erro ao executar limpeza");
      setCleaning(false);
    },
  });

  const cleanDbMutation = trpc.system.cleanDatabase.useMutation({
    onSuccess: data => {
      if (data.success) {
        setCleanResults(prev => [...prev, ...data.results]);
        setLastCleanTimestamp(data.timestamp);
        toast.success("Banco de dados limpo com sucesso!");
        refetchStorage();
        refetchDbSize();
        refetchTables();
      } else {
        toast.error(data.message || "Erro ao limpar banco de dados");
      }
      setCleaningDb(false);
      setDbConfirmOpen(false);
    },
    onError: () => {
      toast.error("Erro ao executar limpeza do banco");
      setCleaningDb(false);
      setDbConfirmOpen(false);
    },
  });

  const handleClean = useCallback(async () => {
    setCleaning(true);
    cleanMutation.mutate({
      types: selectedCleanTypes.length ? selectedCleanTypes : undefined,
    });
  }, [selectedCleanTypes, cleanMutation]);

  const handleCleanDatabase = useCallback(async () => {
    setCleaningDb(true);
    cleanDbMutation.mutate({ confirm: true });
  }, [cleanDbMutation]);

  const handleRefreshAll = useCallback(() => {
    refetchStorage();
    refetchDbSize();
    refetchTables();
    refetchSystemInfo();
    refetchHealth();
  }, [
    refetchStorage,
    refetchDbSize,
    refetchTables,
    refetchSystemInfo,
    refetchHealth,
  ]);

  const tables = tablesData?.tables || [];
  const totalTablesSize = tables.reduce((acc, t) => acc + (t.size_mb || 0), 0);
  const topTables = [...tables]
    .sort((a, b) => (b.size_mb || 0) - (a.size_mb || 0))
    .slice(0, 15);

  const safeStorage = storage || {
    disk: {},
    appSize: "N/A",
    timestamp: new Date().toISOString(),
  };
  const safeDisk = safeStorage.disk || {};
  const safeAppSize = safeStorage.appSize || "N/A";
  const safeTimestamp = safeStorage.timestamp
    ? new Date(safeStorage.timestamp)
    : new Date();
  const usePct = getPercentage(safeDisk.used || "0", safeDisk.size || "0");

  const isLoading = storageLoading || dbSizeLoading || tablesLoading;

  if (isLoading) {
    return (
      <FarmaDashboardLayout>
        <div className="container mx-auto py-8">
          <div className="flex items-center justify-center h-64">
            <RefreshCw className="h-8 w-8 animate-spin text-primary" />
            <span className="ml-3 text-lg text-muted-foreground">
              Carregando monitor do sistema...
            </span>
          </div>
        </div>
      </FarmaDashboardLayout>
    );
  }

  return (
    <FarmaDashboardLayout>
      <div className="container mx-auto max-w-7xl py-8 space-y-6 px-4">
        {/* Header */}
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-primary mb-1">
              <Activity className="h-4 w-4" />
              Monitoramento do Sistema
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-foreground">
              Status e Manutenção
            </h1>
            <p className="mt-2 max-w-2xl text-muted-foreground">
              Acompanhe uso de recursos, saúde do banco de dados e execute
              limpezas programadas. Dados atualizados em tempo real.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              onClick={handleRefreshAll}
              disabled={storageLoading}
            >
              <RefreshCw
                className={`h-4 w-4 ${storageLoading ? "animate-spin" : ""}`}
              />
              <span className="hidden sm:inline">Atualizar</span>
            </Button>
          </div>
        </div>

        {/* Health Status Bar */}
        <Card
          className={
            health?.db === "ok"
              ? "border-green-200 bg-green-50"
              : "border-red-200 bg-red-50"
          }
        >
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div
                  className={`p-2 rounded-lg ${health?.db === "ok" ? "bg-green-100" : "bg-red-100"}`}
                >
                  {health?.db === "ok" ? (
                    <CheckCircle className="h-5 w-5 text-green-600" />
                  ) : (
                    <XCircle className="h-5 w-5 text-red-600" />
                  )}
                </div>
                <div>
                  <p className="font-semibold text-foreground">
                    {health?.db === "ok"
                      ? "Sistema Operacional"
                      : "Problema Detectado"}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Banco de dados:{" "}
                    {health?.db === "ok" ? "Conectado" : "Indisponível"} •
                    Última verificação:{" "}
                    {health?.timestamp
                      ? new Date(health.timestamp).toLocaleTimeString()
                      : "—"}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={refetchHealth}
                disabled={healthLoading}
              >
                <RefreshCw
                  className={`h-4 w-4 ${healthLoading ? "animate-spin" : ""}`}
                />
                Verificar novamente
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Storage Error Alert */}
        {storageError && (
          <Card className="border-red-200 bg-red-50">
            <CardContent className="p-4">
              <div className="flex items-center gap-3 text-red-700">
                <AlertTriangle className="h-5 w-5 flex-shrink-0" />
                <div>
                  <p className="font-semibold">
                    Erro ao carregar dados de armazenamento
                  </p>
                  <p className="text-sm mt-1">{storageError.message}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Overview KPIs */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Disco (Banco de Dados)
              </CardTitle>
              <HardDrive className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-foreground">
                {safeDisk.size || "N/A"}
              </div>
              <p className="text-xs text-muted-foreground">
                Total alocado no MySQL
              </p>
              <Progress value={usePct} className="mt-2" />
              <p className="text-xs text-muted-foreground mt-1">
                {usePct.toFixed(1)}% utilizado
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Tamanho do Banco
              </CardTitle>
              <Database className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-foreground">
                {dbSize?.size_mb !== undefined
                  ? formatBytes(dbSize.size_mb * 1024 * 1024)
                  : "N/A"}
              </div>
              <p className="text-xs text-muted-foreground">
                {tables.length} tabelas •{" "}
                {tables
                  .reduce((acc, t) => acc + (t.table_rows || 0), 0)
                  .toLocaleString()}{" "}
                linhas
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Memória do Processo
              </CardTitle>
              <MemoryStick className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-foreground">
                {systemInfo?.memoryUsage
                  ? formatBytes(systemInfo.memoryUsage.heapUsed)
                  : "N/A"}
              </div>
              <p className="text-xs text-muted-foreground">
                RSS:{" "}
                {systemInfo?.memoryUsage
                  ? formatBytes(systemInfo.memoryUsage.rss)
                  : "N/A"}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Uptime do Servidor
              </CardTitle>
              <Clock className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-foreground">
                {systemInfo?.uptime ? formatUptime(systemInfo.uptime) : "N/A"}
              </div>
              <p className="text-xs text-muted-foreground">
                Node {systemInfo?.nodeVersion || "—"} •{" "}
                {systemInfo?.platform || "—"}
              </p>
            </CardContent>
          </Card>
        </div>

        {/* System Cleanup Panel */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Trash2 className="h-5 w-5" />
                <CardTitle className="flex items-center gap-2">
                  Limpeza do Sistema
                </CardTitle>
              </div>
            </div>
            <CardDescription>
              Remova dados descartáveis para liberar espaço. As ações são
              seguras e não afetam dados críticos (clientes, conversas ativas,
              vendas).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {/* Warning */}
              <div className="flex items-start gap-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
                <AlertTriangle className="h-5 w-5 text-yellow-600 flex-shrink-0 mt-0.5" />
                <div className="text-sm text-yellow-800">
                  <p className="font-semibold">Como funciona</p>
                  <p>
                    A limpeza é seletiva por tipo e período. Logs e sessões
                    antigas são removidos; dados de clientes, vendas e conversas
                    ativas NÃO são tocados.
                  </p>
                </div>
              </div>

              {/* Clean Type Selectors */}
              <div className="space-y-2">
                <Label className="text-sm font-medium text-foreground">
                  Tipos de limpeza:
                </Label>
                <div className="flex flex-wrap gap-2">
                  {[
                    {
                      value: "logs",
                      label: "Logs do sistema",
                      desc: "> 30 dias",
                      icon: FileText,
                    },
                    {
                      value: "sessions",
                      label: "Sessões expiradas",
                      desc: "> 7 dias",
                      icon: Clock,
                    },
                    {
                      value: "messages",
                      label: "Mensagens antigas",
                      desc: "> 90 dias",
                      icon: Terminal,
                    },
                    {
                      value: "executions",
                      label: "Execuções de fluxos",
                      desc: "> 30 dias",
                      icon: Activity,
                    },
                    {
                      value: "broadcast",
                      label: "Broadcasts enviados",
                      desc: "> 30 dias",
                      icon: ExternalLink,
                    },
                    {
                      value: "notifications",
                      label: "Notificações antigas",
                      desc: "> 30 dias",
                      icon: Info,
                    },
                  ].map(({ value, label, desc, icon: Icon }) => (
                    <label
                      key={value}
                      className="flex items-center gap-2 px-3 py-2 border rounded-lg cursor-pointer transition-colors hover:bg-accent hover:border-primary/50"
                    >
                      <input
                        type="checkbox"
                        checked={selectedCleanTypes.includes(value)}
                        onChange={e =>
                          setSelectedCleanTypes(prev =>
                            e.target.checked
                              ? [...prev, value]
                              : prev.filter(v => v !== value)
                          )
                        }
                        className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                      />
                      <Icon className="h-4 w-4 text-muted-foreground" />
                      <div>
                        <span className="font-medium">{label}</span>
                        <span className="text-xs text-muted-foreground ml-2">
                          ({desc})
                        </span>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              {/* Action Buttons */}
              <Separator className="my-4" />
              <div className="flex flex-wrap gap-3">
                <Button
                  onClick={handleClean}
                  disabled={cleaning}
                  className="flex-1 min-w-[180px]"
                >
                  {cleaning ? (
                    <>
                      <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                      Limpando...
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-4 w-4 mr-2" />
                      Executar Limpeza Selecionada
                    </>
                  )}
                </Button>

                <AlertDialog
                  open={dbConfirmOpen}
                  onOpenChange={setDbConfirmOpen}
                >
                  <AlertDialogTrigger asChild>
                    <Button variant="destructive" disabled={cleaningDb}>
                      <Shield className="h-4 w-4 mr-2" />
                      Limpeza Completa do Banco
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Confirmar limpeza completa do banco?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        Esta ação IRÁ APAGAR TODOS OS DADOS das seguintes
                        tabelas descartáveis:
                        <ul className="list-disc list-inside mt-3 space-y-1 text-sm">
                          <li>system_logs, audit_logs, crm_audit_logs</li>
                          <li>
                            workflow_executions, execution_data, execution_logs
                          </li>
                          <li>flow_executions</li>
                          <li>notifications</li>
                          <li>sessions</li>
                          <li>broadcast_messages, broadcast_members_sent</li>
                          <li>webhook_logs, quick_replies_cache</li>
                          <li>processed_webhook_messages, received_messages</li>
                        </ul>
                        <p className="mt-3 font-semibold text-red-600">
                          ESTA AÇÃO NÃO PODE SER DESFEITA!
                        </p>
                        <p className="mt-2 text-sm text-muted-foreground">
                          Dados de clientes, conversas, vendas, tickets,
                          produtos e Baby Shower NÃO serão afetados.
                        </p>
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancelar</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={handleCleanDatabase}
                        className="bg-red-600 hover:bg-red-700"
                        disabled={cleaningDb}
                      >
                        {cleaningDb ? (
                          <>
                            <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                            Limpando banco...
                          </>
                        ) : (
                          "Confirmar Limpeza Total"
                        )}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>

              {/* Clean Results */}
              {cleanResults.length > 0 && (
                <div className="border-t pt-4 mt-4">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="font-semibold">
                      Resultados da Última Limpeza
                    </h4>
                    {lastCleanTimestamp && (
                      <span className="text-xs text-muted-foreground">
                        {new Date(lastCleanTimestamp).toLocaleString()}
                      </span>
                    )}
                  </div>
                  <div className="space-y-2 max-h-60 overflow-y-auto">
                    {cleanResults.map((result, idx) => (
                      <div
                        key={idx}
                        className={`flex items-center justify-between p-3 rounded-lg ${
                          result.deleted > 0
                            ? "bg-green-50 border border-green-100"
                            : "bg-muted/30"
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          {result.deleted > 0 ? (
                            <CheckCircle className="h-5 w-5 text-green-600" />
                          ) : result.error ? (
                            <XCircle className="h-5 w-5 text-red-500" />
                          ) : (
                            <Info className="h-5 w-5 text-gray-400" />
                          )}
                          <div>
                            <p className="font-medium text-sm capitalize">
                              {result.type.replace(/_/g, " ")}
                            </p>
                            <p className="text-xs text-muted-foreground font-mono">
                              {result.message}
                            </p>
                          </div>
                        </div>
                        <div className="text-right">
                          <span className="font-mono text-lg font-semibold">
                            {result.deleted.toLocaleString()}
                          </span>
                          <p className="text-xs text-muted-foreground">itens</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Database Tables */}
        <Card>
          <CardHeader>
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <Database className="h-5 w-5" />
                <CardTitle className="flex items-center gap-2">
                  Tabelas do Banco de Dados
                </CardTitle>
              </div>
              <div className="text-sm text-muted-foreground">
                Total:{" "}
                <strong>{formatBytes(totalTablesSize * 1024 * 1024)}</strong> em{" "}
                {tables.length} tabela{tables.length !== 1 ? "s" : ""}
              </div>
            </div>
            <CardDescription>
              Tabelas ordenadas por tamanho. Útil para identificar crescimento
              anômalo.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {tablesError && (
              <div className="mb-4 p-4 bg-red-50 border border-red-100 rounded-lg">
                <p className="text-sm font-medium text-red-800">Erro ao carregar tabelas</p>
                <p className="text-xs text-red-700 mt-1">{tablesError.message}</p>
                <Button variant="outline" size="sm" className="mt-2" onClick={() => refetchTables()}>
                  <RefreshCw className="h-3 w-3 mr-1" /> Tentar novamente
                </Button>
              </div>
            )}
            {!tablesError && tables.length === 0 ? (
              <div className="text-center py-12">
                <Database className="h-16 w-16 mx-auto mb-4 opacity-30" />
                <p className="text-muted-foreground">
                  Nenhuma tabela encontrada.
                </p>
                <p className="text-xs mt-2">
                  Faça login como administrador para ver estatísticas do banco.
                </p>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50">
                        <th className="text-left p-3 font-medium">Tabela</th>
                        <th className="text-right p-3 font-medium tabular-nums">
                          Linhas
                        </th>
                        <th className="text-right p-3 font-medium tabular-nums">
                          Tamanho
                        </th>
                        <th className="text-right p-3 font-medium tabular-nums">
                          % do Total
                        </th>
                        <th className="text-right p-3 font-medium tabular-nums">
                          Linhas/MB
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {topTables.map(table => {
                        const size = Number(table.size_mb) || 0;
                        const rows = Number(table.table_rows) || 0;
                        const percent =
                          totalTablesSize > 0
                            ? ((size / totalTablesSize) * 100).toFixed(1)
                            : "0.0";
                        const ratio = size > 0 ? (rows / size).toFixed(0) : "—";
                        return (
                          <tr
                            key={table.table_name}
                            className="border-b border-slate-100 hover:bg-slate-50/50"
                          >
                            <td className="p-3 font-mono text-xs text-foreground">
                              {table.table_name}
                            </td>
                            <td className="text-right p-3 tabular-nums text-muted-foreground">
                              {rows.toLocaleString()}
                            </td>
                            <td className="text-right p-3 tabular-nums font-medium">
                              {formatBytes(size * 1024 * 1024)}
                            </td>
                            <td className="text-right p-3 tabular-nums">
                              <span
                                className={getStatusColor(Number(percent))}
                                className="rounded-full px-2 py-0.5 text-xs font-medium"
                              >
                                {percent}%
                              </span>
                            </td>
                            <td className="text-right p-3 tabular-nums text-muted-foreground">
                              {ratio}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {tables.length > 15 && (
                  <p className="text-xs text-muted-foreground mt-3">
                    Mostrando as 15 maiores tabelas de {tables.length} total.
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>

        {/* System Information */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Server className="h-5 w-5" />
              <CardTitle>Informações do Sistema</CardTitle>
            </div>
            <CardDescription>
              Detalhes técnicos do ambiente de execução.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
              <InfoRow
                label="Ambiente"
                value={systemInfo?.environment || "—"}
                icon={<Settings className="h-4 w-4" />}
              />
              <InfoRow
                label="Node.js"
                value={systemInfo?.nodeVersion || "—"}
                icon={<Terminal className="h-4 w-4" />}
              />
              <InfoRow
                label="Plataforma"
                value={systemInfo?.platform || "—"}
                icon={<Server className="h-4 w-4" />}
              />
              <InfoRow
                label="Uptime"
                value={
                  systemInfo?.uptime ? formatUptime(systemInfo.uptime) : "—"
                }
                icon={<Clock className="h-4 w-4" />}
              />
              <InfoRow
                label="Memória Heap"
                value={
                  systemInfo?.memoryUsage
                    ? formatBytes(systemInfo.memoryUsage.heapUsed)
                    : "—"
                }
                icon={<MemoryStick className="h-4 w-4" />}
              />
              <InfoRow
                label="Memória RSS"
                value={
                  systemInfo?.memoryUsage
                    ? formatBytes(systemInfo.memoryUsage.rss)
                    : "—"
                }
                icon={<MemoryStick className="h-4 w-4" />}
              />
              <InfoRow
                label="Banco de Dados"
                value={`${systemInfo?.database?.size_mb || 0} MB (${systemInfo?.database?.status || "—"})`}
                icon={<Database className="h-4 w-4" />}
              />
              <InfoRow
                label="Última Atualização"
                value={safeTimestamp.toLocaleString()}
                icon={<RefreshCw className="h-4 w-4" />}
              />
            </div>
          </CardContent>
        </Card>

        {/* Storage Source Info */}
        <Card className="border-slate-200 bg-slate-50">
          <CardContent className="p-4">
            <div className="flex items-center gap-3 text-sm text-slate-600">
              <Info className="h-5 w-5 flex-shrink-0" />
              <div>
                <p className="font-medium">Fonte dos dados de armazenamento</p>
                <p>
                  {safeStorage.source === "database"
                    ? "Dados obtidos via queries MySQL (information_schema)."
                    : "Usando fallback — banco indisponível."}
                  Fonte:{" "}
                  <code className="font-mono ml-1">
                    {safeStorage.source || "unknown"}
                  </code>
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </FarmaDashboardLayout>
  );
}

function InfoRow({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-lg">
      <span className="text-slate-400">{icon}</span>
      <div>
        <p className="text-xs text-slate-500 uppercase tracking-wider">
          {label}
        </p>
        <p className="font-mono text-sm text-foreground">{value}</p>
      </div>
    </div>
  );
}
