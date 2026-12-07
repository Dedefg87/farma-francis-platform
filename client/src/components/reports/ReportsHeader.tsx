import { Button } from "@/components/ui/button";
import { Download, FileDown, RefreshCw, Sparkles } from "lucide-react";

export function ReportsHeader({
  exportingPdf,
  onCsv,
  onPdf,
  onRefresh,
}: {
  exportingPdf: boolean;
  onCsv: () => void;
  onPdf: () => void;
  onRefresh: () => void;
}) {
  return (
    <header className="overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 p-6 text-white shadow-sm md:p-8">
      <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
        <div className="max-w-2xl">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300">
            <Sparkles className="h-3.5 w-3.5" />
            Central de inteligência
          </div>
          <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
            Relatórios
          </h1>
          <p className="mt-3 text-sm leading-6 text-slate-300 md:text-base">
            Análise gerencial com dados reais da operação. Exporte CSV para
            detalhamento ou PDF com layout profissional.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={onRefresh}
            className="border-white/15 bg-white/5 text-white hover:bg-white/10 hover:text-white"
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Atualizar
          </Button>
          <Button
            variant="outline"
            onClick={onCsv}
            className="border-white/15 bg-white/5 text-white hover:bg-white/10 hover:text-white"
          >
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <Button
            onClick={onPdf}
            disabled={exportingPdf}
            className="bg-teal-500 text-slate-950 hover:bg-teal-400"
          >
            <FileDown className="mr-2 h-4 w-4" />
            {exportingPdf ? "Gerando PDF..." : "Exportar PDF"}
          </Button>
        </div>
      </div>
    </header>
  );
}
