import { formatBalance, type BalanceCurrency } from "@shared/balance-currency";

function toAsciiSafe(input: string): string {
  return String(input || "")
    .replace(/\u2014|\u2013/g, "-")
    .replace(/\u2212/g, "-")
    .replace(/\u2192/g, "->")
    .replace(/\u2194/g, "<->")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pdfEscape(input: string): string {
  return toAsciiSafe(input)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

type PdfLine = {
  text: string;
  size?: number;
  bold?: boolean;
  colorRgb?: [number, number, number];
  x?: number;
  gapAfter?: number;
};

function buildMultiPagePdf(lines: PdfLine[]): Blob {
  const PAGE_W = 612;
  const PAGE_H = 792;
  const LEFT = 48;
  const BOTTOM = 54;

  const pages: string[][] = [[]];
  let y = PAGE_H - 52;

  const ensurePage = (neededHeight: number) => {
    if (y - neededHeight < BOTTOM) {
      pages.push([]);
      y = PAGE_H - 52;
    }
  };

  for (const line of lines) {
    const fontSize = line.size ?? 10;
    const lineHeight = Math.round(fontSize * 1.45);
    const gap = line.gapAfter ?? 2;
    ensurePage(lineHeight + gap);

    const stream = pages[pages.length - 1];
    if (line.text === "---RULE---") {
      stream.push(`0.82 0.85 0.89 RG 0.7 w ${LEFT} ${y} m ${PAGE_W - LEFT} ${y} l S 0 0 0 RG`);
      y -= 10 + gap;
      continue;
    }

    const [r, g, b] = line.colorRgb ?? [0.09, 0.13, 0.21];
    const fontKey = line.bold ? "/F2" : "/F1";
    const xPos = line.x ?? LEFT;
    stream.push(
      `BT ${fontKey} ${fontSize} Tf ${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} rg 1 0 0 1 ${xPos} ${y} Tm (${pdfEscape(line.text)}) Tj ET`,
    );
    y -= lineHeight + gap;
  }

  // Stamp page footers
  pages.forEach((stream, idx) => {
    stream.push(
      `0.85 0.87 0.90 RG 0.5 w ${LEFT} 38 m ${PAGE_W - LEFT} 38 l S`,
      `BT /F1 8 Tf 0.45 0.49 0.56 rg 1 0 0 1 ${LEFT} 24 Tm (Veritas Wealth Private Custody · System-Verified Institutional Record) Tj ET`,
      `BT /F1 8 Tf 0.45 0.49 0.56 rg 1 0 0 1 ${PAGE_W - LEFT - 62} 24 Tm (Page ${idx + 1} of ${pages.length}) Tj ET`,
    );
  });

  // Objects:
  // 1: Catalog, 2: Pages, 3: Helvetica (/F1), 4: Helvetica-Bold (/F2), then per page: Page obj + Content obj
  const objects: string[] = [];
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  const pageObjNums: number[] = [];
  let nextObjNum = 5;
  const pageEntries: string[] = [];

  for (const stream of pages) {
    const pageNum = nextObjNum++;
    const contentNum = nextObjNum++;
    pageObjNums.push(pageNum);
    const contentBody = stream.join("\n");
    pageEntries.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`,
    );
    pageEntries.push(
      `${contentNum} 0 obj\n<< /Length ${contentBody.length} >>\nstream\n${contentBody}\nendstream\nendobj\n`,
    );
  }

  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjNums.length} >>\nendobj\n`);
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);
  objects.push(`4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n`);
  objects.push(...pageEntries);

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += `0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  return new Blob([pdf], { type: "application/pdf" });
}

export function triggerPdfDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function generateAccountStatementPdf(params: {
  clientName: string;
  clientRef?: string | null;
  accountTitle: string;
  accountNumber?: string | null;
  currency: BalanceCurrency;
  currentBalance: number | string;
  transactions: Array<{
    id: number;
    createdAt: string | Date | null;
    transactionType?: string;
    description?: string | null;
    amount: string | number;
    status: string;
    fromAccountId?: number | null;
    toAccountId?: number | null;
  }>;
  accountId?: number;
}): Blob {
  const generated = new Date().toISOString().slice(0, 10);
  const lines: PdfLine[] = [
    { text: "VERITAS WEALTH · OFFICIAL ACCOUNT STATEMENT", size: 15, bold: true, colorRgb: [0.06, 0.14, 0.28], gapAfter: 4 },
    { text: `Statement Date: ${generated}   |   Client: ${params.clientName}${params.clientRef ? ` (${params.clientRef})` : ""}`, size: 9.5, colorRgb: [0.35, 0.4, 0.48], gapAfter: 8 },
    { text: "---RULE---", gapAfter: 6 },
    { text: `Account: ${params.accountTitle}${params.accountNumber ? ` (#${params.accountNumber})` : ""}`, size: 11, bold: true },
    { text: `Reporting Currency: ${params.currency}   |   Closing Cash Balance: ${formatBalance(params.currentBalance, params.currency)}`, size: 10.5, bold: true, colorRgb: [0.05, 0.35, 0.24], gapAfter: 10 },
    { text: "---RULE---", gapAfter: 6 },
    { text: "DATE          TYPE         STATUS       AMOUNT                DESCRIPTION", size: 9, bold: true, colorRgb: [0.25, 0.3, 0.38], gapAfter: 4 },
  ];

  if (params.transactions.length === 0) {
    lines.push({ text: "No posted transactions in this reporting period.", size: 9.5, colorRgb: [0.45, 0.48, 0.55] });
  } else {
    for (const txn of params.transactions) {
      const dt = txn.createdAt ? new Date(txn.createdAt).toISOString().slice(0, 10) : "----------";
      const kind = String(txn.transactionType || "transfer").slice(0, 11).padEnd(12, " ");
      const st = String(txn.status || "completed").slice(0, 11).padEnd(12, " ");
      const isCredit = params.accountId ? txn.toAccountId === params.accountId : false;
      const sign = isCredit ? "+" : txn.fromAccountId === params.accountId ? "-" : "";
      const amtStr = `${sign}${formatBalance(txn.amount, params.currency)}`.slice(0, 20).padEnd(21, " ");
      const desc = (txn.description || "Ledger entry").slice(0, 48);
      lines.push({ text: `${dt}    ${kind} ${st} ${amtStr} ${desc}`, size: 8.5, gapAfter: 1 });
    }
  }

  return buildMultiPagePdf(lines);
}

export function generateWireReceiptPdf(params: {
  clientName: string;
  clientRef?: string | null;
  transactionId: number;
  transactionType: string;
  status: string;
  amount: string | number;
  currency: BalanceCurrency;
  description?: string | null;
  fromAccountLabel?: string;
  toAccountLabel?: string;
  reference?: string | null;
  createdAt?: string | Date | null;
}): Blob {
  const dateStr = params.createdAt ? new Date(params.createdAt).toISOString().replace("T", " ").slice(0, 19) + " UTC" : new Date().toISOString().slice(0, 19) + " UTC";
  const lines: PdfLine[] = [
    { text: "VERITAS WEALTH · OFFICIAL WIRE & TRANSFER CONFIRMATION", size: 14, bold: true, colorRgb: [0.06, 0.14, 0.28], gapAfter: 4 },
    { text: `Reference: TXN-${params.transactionId}${params.reference ? ` / ${params.reference}` : ""}`, size: 10, colorRgb: [0.35, 0.4, 0.48], gapAfter: 8 },
    { text: "---RULE---", gapAfter: 8 },
    { text: `Settlement Amount: ${formatBalance(params.amount, params.currency)} (${params.currency})`, size: 13, bold: true, colorRgb: [0.05, 0.35, 0.24], gapAfter: 6 },
    { text: `Current Status: ${params.status.toUpperCase()}`, size: 10.5, bold: true, gapAfter: 10 },
    { text: `Client Name: ${params.clientName}${params.clientRef ? ` (${params.clientRef})` : ""}`, size: 10 },
    { text: `Instruction Type: ${params.transactionType}`, size: 10 },
    { text: `Timestamp (UTC): ${dateStr}`, size: 10 },
    ...(params.fromAccountLabel ? [{ text: `Source Account: ${params.fromAccountLabel}`, size: 10 }] : []),
    ...(params.toAccountLabel ? [{ text: `Destination / Beneficiary: ${params.toAccountLabel}`, size: 10 }] : []),
    { text: `Memo / Purpose: ${params.description || "Private banking instruction"}`, size: 10, gapAfter: 10 },
    { text: "---RULE---", gapAfter: 8 },
    { text: "Settlement Verification Stages:", size: 10.5, bold: true, gapAfter: 4 },
    { text: "[x] 1. Instruction Submitted & Authenticated", size: 9.5 },
    { text: `${params.status === "failed" ? "[!]" : "[x]"} 2. Compliance Screening & Balance Verification`, size: 9.5 },
    { text: `${params.status === "completed" ? "[x]" : "[ ]"} 3. Institutional Clearing & Final Settlement`, size: 9.5, gapAfter: 12 },
    { text: "This receipt reflects system-recorded custody ledger state at time of generation.", size: 8.5, colorRgb: [0.45, 0.49, 0.56] },
  ];

  return buildMultiPagePdf(lines);
}

export function generateConsolidatedTaxSummaryPdf(params: {
  clientName: string;
  clientRef?: string | null;
  year: string;
  currency: BalanceCurrency;
  totalCash: number;
  totalHoldingsValue: number;
  unrealizedPnl: number;
  realizedPnl: number;
  dividendsEarned: number;
  feesPaid: number;
  fixedTermPrincipal: number;
}): Blob {
  const lines: PdfLine[] = [
    { text: `VERITAS WEALTH · ${params.year} CONSOLIDATED PORTFOLIO & TAX SUMMARY`, size: 14, bold: true, colorRgb: [0.06, 0.14, 0.28], gapAfter: 4 },
    { text: `Client: ${params.clientName}${params.clientRef ? ` (${params.clientRef})` : ""}   |   Reporting Currency: ${params.currency}`, size: 9.5, colorRgb: [0.35, 0.4, 0.48], gapAfter: 8 },
    { text: "---RULE---", gapAfter: 8 },
    { text: "Balance Sheet & Custody Snapshot", size: 11.5, bold: true, gapAfter: 4 },
    { text: `Liquid Cash Balances: ${formatBalance(params.totalCash, params.currency)}`, size: 10 },
    { text: `Market Value of Securities: ${formatBalance(params.totalHoldingsValue, params.currency)}`, size: 10 },
    { text: `Fixed-Term Custody Principal: ${formatBalance(params.fixedTermPrincipal, params.currency)}`, size: 10, gapAfter: 8 },
    { text: "Income, Gains & Fee Activity Summary", size: 11.5, bold: true, gapAfter: 4 },
    { text: `Realized Capital Gains / (Losses): ${formatBalance(params.realizedPnl, params.currency)}`, size: 10 },
    { text: `Unrealized Market Appreciation: ${formatBalance(params.unrealizedPnl, params.currency)}`, size: 10 },
    { text: `Cash Dividends & Coupon Distributions: ${formatBalance(params.dividendsEarned, params.currency)}`, size: 10 },
    { text: `Custodial & Service Fees Assessed: ${formatBalance(params.feesPaid, params.currency)}`, size: 10, gapAfter: 10 },
    { text: "---RULE---", gapAfter: 6 },
    { text: "Informational custodial tax worksheet for private wealth reporting. Official tax slips published by your advisor appear in the Document Vault.", size: 8.5, colorRgb: [0.45, 0.49, 0.56] },
  ];
  return buildMultiPagePdf(lines);
}
