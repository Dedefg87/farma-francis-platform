import { jsPDF } from "jspdf";
import autoTable, { type RowInput } from "jspdf-autotable";

export type ReportType = "conversations" | "agents" | "hourly" | "employees";

export type ReportCell = string | number;

export interface ReportKpi {
  label: string;
  value: ReportCell;
  hint?: string;
}

export interface ReportSection {
  title: string;
  headers: string[];
  rows: ReportCell[][];
  emptyMessage?: string;
}

export interface ReportPayload {
  type: ReportType;
  title: string;
  subtitle?: string;
  periodLabel: string;
  kpis: ReportKpi[];
  sections: ReportSection[];
  generatedAt?: Date;
}

export const reportTitles: Record<ReportType, string> = {
  conversations: "Conversas & Canais",
  agents: "Desempenho de Agentes",
  hourly: "Contatos por Hora",
  employees: "Funcionários",
};

export function formatNumber(value: unknown): string {
  const n = Number(value);
  return Number.isFinite(n) ? new Intl.NumberFormat("pt-BR").format(n) : "0";
}

export function safeFilename(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9-_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

export function todayKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function protectCsvCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function csvCell(value: ReportCell | null | undefined): string {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "0";
  }
  const raw = value == null ? "" : String(value);
  const safe = protectCsvCell(raw);
  return `"${safe.replace(/"/g, '""')}"`;
}

export function reportToCsv(payload: ReportPayload): string {
  const generatedAt = (payload.generatedAt ?? new Date()).toLocaleString(
    "pt-BR"
  );
  const lines: string[] = [];

  lines.push(["Relatório", payload.title].map(csvCell).join(","));
  lines.push(["Período", payload.periodLabel].map(csvCell).join(","));
  lines.push(["Gerado em", generatedAt].map(csvCell).join(","));
  lines.push(["Sistema", "Farma Francis"].map(csvCell).join(","));
  lines.push("");

  if (payload.kpis.length > 0) {
    lines.push(csvCell("Indicadores"));
    lines.push(["Métrica", "Valor", "Detalhe"].map(csvCell).join(","));
    payload.kpis.forEach(kpi => {
      lines.push([kpi.label, kpi.value, kpi.hint ?? ""].map(csvCell).join(","));
    });
    lines.push("");
  }

  payload.sections.forEach(section => {
    lines.push(csvCell(section.title));
    lines.push(section.headers.map(csvCell).join(","));
    if (section.rows.length === 0) {
      lines.push(csvCell(section.emptyMessage ?? "Nenhum dado no período"));
    } else {
      section.rows.forEach(row => lines.push(row.map(csvCell).join(",")));
    }
    lines.push("");
  });

  return `\uFEFF${lines.join("\r\n")}`;
}

export function downloadTextFile(
  content: string,
  filename: string,
  type = "text/csv;charset=utf-8;"
): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.visibility = "hidden";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportReportCsv(payload: ReportPayload): void {
  const stamp = todayKey(payload.generatedAt);
  const name = safeFilename(payload.title) || payload.type;
  downloadTextFile(
    reportToCsv(payload),
    `farma_francis_${name}_${safeFilename(payload.periodLabel)}_${stamp}.csv`
  );
}

function pdfCell(value: ReportCell | null | undefined): string {
  return value == null ? "" : String(value);
}

function drawPageChrome(doc: jsPDF, payload: ReportPayload): void {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;

  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 58, "F");
  doc.setFillColor(13, 148, 136);
  doc.rect(0, 58, pageWidth, 3, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text("FARMA FRANCIS", margin, 24);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(203, 213, 225);
  doc.text(payload.title, margin, 42);

  doc.setTextColor(100, 116, 139);
  doc.setFontSize(8);
  doc.text("Relatório profissional", pageWidth - margin - 95, 22);
  doc.text(payload.periodLabel, pageWidth - margin - 95, 38);

  doc.setDrawColor(226, 232, 240);
  doc.line(margin, pageHeight - 30, pageWidth - margin, pageHeight - 30);
  doc.setTextColor(100, 116, 139);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.text(
    `Gerado em ${(payload.generatedAt ?? new Date()).toLocaleString("pt-BR")}`,
    margin,
    pageHeight - 16
  );
}

function lastAutoTableY(doc: jsPDF, fallback: number): number {
  const withAutoTable = doc as jsPDF & {
    lastAutoTable?: { finalY?: number };
  };
  return withAutoTable.lastAutoTable?.finalY ?? fallback;
}

function renderTable(
  doc: jsPDF,
  payload: ReportPayload,
  startY: number,
  head: string[],
  body: RowInput[],
  options?: { landscape?: boolean }
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;

  autoTable(doc, {
    startY,
    head: [head],
    body,
    margin: { left: margin, right: margin, top: 72, bottom: 42 },
    tableWidth: pageWidth - margin * 2,
    theme: "grid",
    showHead: "everyPage",
    rowPageBreak: "avoid",
    styles: {
      font: "helvetica",
      fontSize: options?.landscape ? 7.5 : 8,
      cellPadding: 5,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.4,
      valign: "middle",
      overflow: "linebreak",
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 8,
      cellPadding: 6,
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    bodyStyles: { fillColor: [255, 255, 255] },
    didDrawPage: () => drawPageChrome(doc, payload),
  });

  const finalY = lastAutoTableY(doc, startY);
  return Math.min(finalY + 18, pageHeight - 42);
}

export async function exportReportPdf(payload: ReportPayload): Promise<void> {
  const generatedAt = payload.generatedAt ?? new Date();
  const normalizedPayload = { ...payload, generatedAt };
  const isWide =
    payload.type === "agents" ||
    payload.type === "employees" ||
    payload.type === "hourly";

  const doc = new jsPDF({
    orientation: isWide ? "landscape" : "portrait",
    unit: "pt",
    format: "a4",
    compress: true,
  });

  doc.setProperties({
    title: `${payload.title} — Farma Francis`,
    subject: payload.subtitle ?? `Relatório ${payload.periodLabel}`,
    author: "Farma Francis",
    creator: "Farma Francis Reports",
    keywords: `relatório, ${payload.type}, ${payload.periodLabel}`,
  });

  drawPageChrome(doc, normalizedPayload);

  const pageHeight = doc.internal.pageSize.getHeight();
  const pageWidth = doc.internal.pageSize.getWidth();
  let cursorY = 78;

  doc.setTextColor(15, 23, 42);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.text(payload.title, 36, cursorY);
  cursorY += 18;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(
    payload.subtitle ?? `Análise gerencial • Período: ${payload.periodLabel}`,
    36,
    cursorY
  );
  cursorY += 18;

  if (payload.kpis.length > 0) {
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("Indicadores principais", 36, cursorY);
    cursorY += 10;
    cursorY = renderTable(
      doc,
      normalizedPayload,
      cursorY,
      ["Métrica", "Valor", "Detalhe"],
      payload.kpis.map(kpi => [kpi.label, pdfCell(kpi.value), kpi.hint ?? ""]),
      { landscape: isWide }
    );
  }

  for (const section of payload.sections) {
    if (cursorY > pageHeight - 120) {
      doc.addPage();
      drawPageChrome(doc, normalizedPayload);
      cursorY = 78;
    }

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(section.title, 36, cursorY + 4);
    cursorY += 12;

    if (section.rows.length === 0) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      doc.text(
        section.emptyMessage ?? "Nenhum dado no período",
        36,
        cursorY + 16
      );
      cursorY += 32;
      continue;
    }

    const body: RowInput[] = section.rows.map(row => row.map(pdfCell));
    cursorY = renderTable(
      doc,
      normalizedPayload,
      cursorY,
      section.headers,
      body,
      { landscape: isWide }
    );
  }

  // Numeração final + rodapé coerente em todas as páginas
  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page++) {
    doc.setPage(page);
    const pHeight = doc.internal.pageSize.getHeight();
    const pWidth = doc.internal.pageSize.getWidth();
    doc.setTextColor(100, 116, 139);
    doc.setFontSize(8);
    doc.text(`Página ${page} de ${totalPages}`, pWidth - 36 - 58, pHeight - 16);
  }

  const stamp = todayKey(generatedAt);
  const name = safeFilename(payload.title) || payload.type;
  doc.save(
    `farma_francis_${name}_${safeFilename(payload.periodLabel)}_${stamp}.pdf`
  );
}
