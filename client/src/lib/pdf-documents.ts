import { jsPDF } from "jspdf";
import { formatBalance } from "@shared/balance-currency";

function drawHeader(doc: jsPDF, title: string, subtitle: string) {
  doc.setFillColor(10, 29, 55); // Swiss Navy #0A1D37
  doc.rect(0, 0, 210, 30, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text("VERITAS WEALTH", 14, 14);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text("Private Banking & Global Custody", 14, 21);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(title, 196, 14, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.text(subtitle, 196, 21, { align: "right" });

  doc.setTextColor(20, 24, 33);
}

function drawFooter(doc: jsPDF, pageNum: number, totalPages: number) {
  doc.setDrawColor(215, 220, 230);
  doc.line(14, 282, 196, 282);
  doc.setFontSize(7.5);
  doc.setTextColor(100, 110, 125);
  doc.text(
    "Veritas Wealth Private Banking · Confidential Client Statement · Regulated Custody",
    14,
    287,
  );
  doc.text(`Page ${pageNum} of ${totalPages}`, 196, 287, { align: "right" });
}

export interface MonthlyStatementPayload {
  statementPeriod: string;
  generatedAt: string;
  client: {
    name: string;
    email: string;
  };
  accounts: Array<{
    id: number;
    accountNumber: string;
    accountType: string;
    displayName?: string | null;
    currency: string;
    balance: string;
  }>;
  transactions: Array<{
    id: number;
    transactionType: string;
    status: string;
    amount: string;
    currency?: string;
    description: string;
    createdAt: string;
    fxRate?: string | null;
    fxFromCurrency?: string | null;
    fxToCurrency?: string | null;
  }>;
  holdings?: Array<{
    symbol: string;
    shares: string;
    currentPrice: string;
    currency?: string;
    fixedTermLabel?: string | null;
  }>;
}

export function downloadMonthlyStatementPdf(data: MonthlyStatementPayload) {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  drawHeader(doc, "MONTHLY ACCOUNT STATEMENT", `Period: ${data.statementPeriod}`);

  let y = 40;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("Client Holder", 14, y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.text(data.client.name, 14, y + 5);
  doc.text(data.client.email, 14, y + 10);

  doc.setFont("helvetica", "bold");
  doc.text("Statement Issue Date", 140, y);
  doc.setFont("helvetica", "normal");
  doc.text(new Date(data.generatedAt).toLocaleDateString("en-US", { dateStyle: "medium" }), 140, y + 5);

  y += 20;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.text("Account Summary", 14, y);
  y += 4;

  doc.setFillColor(242, 245, 250);
  doc.rect(14, y, 182, 7, "F");
  doc.setFontSize(8.5);
  doc.text("Account", 17, y + 5);
  doc.text("Number", 95, y + 5);
  doc.text("Currency", 140, y + 5);
  doc.text("Ending Balance", 193, y + 5, { align: "right" });
  y += 9;

  doc.setFont("helvetica", "normal");
  for (const acc of data.accounts) {
    if (y > 265) {
      doc.addPage();
      drawHeader(doc, "MONTHLY ACCOUNT STATEMENT", `Period: ${data.statementPeriod}`);
      y = 40;
    }
    doc.text((acc.displayName || acc.accountType).slice(0, 38), 17, y + 3);
    doc.text(String(acc.accountNumber), 95, y + 3);
    doc.text(acc.currency, 140, y + 3);
    doc.text(formatBalance(acc.balance, acc.currency as any), 193, y + 3, { align: "right" });
    doc.setDrawColor(235, 238, 244);
    doc.line(14, y + 5.5, 196, y + 5.5);
    y += 7.5;
  }

  if (data.holdings && data.holdings.length > 0) {
    y += 6;
    if (y > 255) {
      doc.addPage();
      drawHeader(doc, "MONTHLY ACCOUNT STATEMENT", `Period: ${data.statementPeriod}`);
      y = 40;
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("Custody & Investment Positions", 14, y);
    y += 4;
    doc.setFillColor(242, 245, 250);
    doc.rect(14, y, 182, 7, "F");
    doc.setFontSize(8.5);
    doc.text("Symbol", 17, y + 5);
    doc.text("Quantity", 70, y + 5);
    doc.text("Custody Term", 110, y + 5);
    doc.text("Market Value", 193, y + 5, { align: "right" });
    y += 9;
    doc.setFont("helvetica", "normal");
    for (const h of data.holdings) {
      if (y > 265) {
        doc.addPage();
        drawHeader(doc, "MONTHLY ACCOUNT STATEMENT", `Period: ${data.statementPeriod}`);
        y = 40;
      }
      const mktVal = Number(h.shares) * Number(h.currentPrice);
      doc.text(h.symbol, 17, y + 3);
      doc.text(Number(h.shares).toFixed(4), 70, y + 3);
      doc.text((h.fixedTermLabel || "Standard Liquidity").slice(0, 32), 110, y + 3);
      doc.text(formatBalance(mktVal, (h.currency || "USD") as any), 193, y + 3, { align: "right" });
      y += 6.5;
    }
  }

  y += 6;
  if (y > 250) {
    doc.addPage();
    drawHeader(doc, "MONTHLY ACCOUNT STATEMENT", `Period: ${data.statementPeriod}`);
    y = 40;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.text(`Ledger Activity (${data.transactions.length} entries)`, 14, y);
  y += 4;

  doc.setFillColor(242, 245, 250);
  doc.rect(14, y, 182, 7, "F");
  doc.setFontSize(8.5);
  doc.text("Date", 17, y + 5);
  doc.text("Description", 44, y + 5);
  doc.text("Status", 142, y + 5);
  doc.text("Amount", 193, y + 5, { align: "right" });
  y += 9;

  doc.setFont("helvetica", "normal");
  for (const tx of data.transactions) {
    if (y > 268) {
      doc.addPage();
      drawHeader(doc, "MONTHLY ACCOUNT STATEMENT", `Period: ${data.statementPeriod}`);
      y = 40;
    }
    doc.setFontSize(8);
    doc.text(new Date(tx.createdAt).toLocaleDateString("en-CA"), 17, y + 3);
    const fxNote = tx.fxRate && tx.fxFromCurrency && tx.fxToCurrency
      ? ` [FX 1 ${tx.fxFromCurrency}=${tx.fxRate} ${tx.fxToCurrency}]`
      : "";
    doc.text(`${tx.description}${fxNote}`.slice(0, 56), 44, y + 3);
    doc.text(String(tx.status).toUpperCase(), 142, y + 3);
    doc.text(formatBalance(tx.amount, (tx.currency || "USD") as any), 193, y + 3, { align: "right" });
    doc.setDrawColor(238, 241, 246);
    doc.line(14, y + 5.2, 196, y + 5.2);
    y += 7;
  }

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    drawFooter(doc, i, totalPages);
  }
  doc.save(`Veritas-Statement-${data.statementPeriod}.pdf`);
}

export interface TaxSummaryPayload {
  taxYear: number;
  generatedAt: string;
  client: { name: string; email: string };
  totalInterestAndYield: number;
  totalDividends: number;
  totalRealizedCapitalGain: number;
  totalFeesPaid: number;
  currency: string;
  realizedLots: Array<{
    symbol: string;
    soldShares: number;
    realizedPnl: number;
    method: string;
    soldAt: string;
    currency: string;
  }>;
  dividends: Array<{
    symbol: string;
    totalCredit: string;
    currency: string;
    distributedAt: string;
  }>;
}

export function downloadTaxSummaryPdf(data: TaxSummaryPayload) {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  drawHeader(doc, `CONSOLIDATED TAX SUMMARY (${data.taxYear})`, "Form 1099 / T5 Equivalent");

  let y = 40;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("Taxpayer / Account Holder", 14, y);
  doc.setFont("helvetica", "normal");
  doc.text(`${data.client.name} (${data.client.email})`, 14, y + 6);
  doc.text(`Issued: ${new Date(data.generatedAt).toLocaleDateString("en-US", { dateStyle: "long" })}`, 14, y + 12);

  y += 22;
  doc.setFillColor(245, 247, 252);
  doc.roundedRect(14, y, 182, 34, 2, 2, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("Annual Income & Capital Gains Summary", 18, y + 8);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  const curr = (data.currency || "USD") as any;
  doc.text("Fixed-Term Interest & Custody Yield:", 18, y + 16);
  doc.text(formatBalance(data.totalInterestAndYield, curr), 110, y + 16);
  doc.text("Qualified & Corporate Dividends:", 18, y + 22);
  doc.text(formatBalance(data.totalDividends, curr), 110, y + 22);
  doc.text("Net Realized Capital Gains / (Losses):", 18, y + 28);
  doc.text(formatBalance(data.totalRealizedCapitalGain, curr), 110, y + 28);

  y += 44;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text(`Realized Disposition Schedule (${data.realizedLots.length} dispositions)`, 14, y);
  y += 5;
  doc.setFillColor(242, 245, 250);
  doc.rect(14, y, 182, 7, "F");
  doc.setFontSize(8.5);
  doc.text("Security", 17, y + 5);
  doc.text("Method", 55, y + 5);
  doc.text("Shares Sold", 95, y + 5);
  doc.text("Date", 130, y + 5);
  doc.text("Realized Gain/Loss", 193, y + 5, { align: "right" });
  y += 9;
  doc.setFont("helvetica", "normal");

  for (const row of data.realizedLots) {
    if (y > 265) {
      doc.addPage();
      drawHeader(doc, `CONSOLIDATED TAX SUMMARY (${data.taxYear})`, "Form 1099 / T5 Equivalent");
      y = 40;
    }
    doc.text(row.symbol, 17, y + 3);
    doc.text(row.method.toUpperCase(), 55, y + 3);
    doc.text(Number(row.soldShares).toFixed(4), 95, y + 3);
    doc.text(new Date(row.soldAt).toLocaleDateString("en-CA"), 130, y + 3);
    doc.text(formatBalance(row.realizedPnl, (row.currency || curr) as any), 193, y + 3, { align: "right" });
    y += 7;
  }

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    drawFooter(doc, i, totalPages);
  }
  doc.save(`Veritas-Tax-Summary-${data.taxYear}.pdf`);
}

export function downloadWireReceiptPdf(
  txn: {
    id: number;
    transactionType: string;
    status: string;
    amount: string;
    description: string;
    createdAt: string;
    fromAccountId?: number | null;
    toAccountId?: number | null;
    currency?: string | null;
    fxRate?: string | null;
    fxFromCurrency?: string | null;
    fxToCurrency?: string | null;
    fxCreditedAmount?: string | null;
  },
  holderName: string,
  accountLabelText: string,
) {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  drawHeader(doc, "WIRE & TRANSFER RECEIPT", `Reference #VW-TXN-${txn.id}`);

  let y = 42;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text("Official Payment Confirmation", 14, y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.text(`Account Holder: ${holderName}`, 14, y + 8);
  doc.text(`Originating Account: ${accountLabelText}`, 14, y + 14);
  doc.text(`Settlement Reference: VW-TXN-${String(txn.id).padStart(8, "0")}`, 14, y + 20);
  doc.text(`SWIFT / Clearing Status: ${String(txn.status).toUpperCase()}`, 14, y + 26);
  doc.text(`Timestamp (UTC): ${new Date(txn.createdAt).toISOString()}`, 14, y + 32);

  y += 42;
  doc.setFillColor(242, 245, 250);
  doc.roundedRect(14, y, 182, 34, 2, 2, "F");
  doc.setFont("helvetica", "bold");
  doc.text("Transfer Amount:", 20, y + 10);
  doc.setFontSize(14);
  doc.text(formatBalance(txn.amount, (txn.currency || "USD") as any), 190, y + 10, { align: "right" });

  doc.setFontSize(9.5);
  doc.setFont("helvetica", "normal");
  doc.text(`Description: ${txn.description}`, 20, y + 19);
  if (txn.fxRate && txn.fxFromCurrency && txn.fxToCurrency) {
    doc.text(
      `FX Conversion: 1 ${txn.fxFromCurrency} = ${txn.fxRate} ${txn.fxToCurrency} (Credited ${txn.fxCreditedAmount ?? ""} ${txn.fxToCurrency})`,
      20,
      y + 27,
    );
  }

  drawFooter(doc, 1, 1);
  doc.save(`Veritas-Wire-Receipt-${txn.id}.pdf`);
}
