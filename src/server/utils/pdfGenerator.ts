import PDFDocument from 'pdfkit';
import { formatNgnFromKobo } from '../domain/allocationEngine.ts';
import type { ReconciliationSummary } from '../domain/ledgerService.ts';

export interface ReceiptPdfInput {
  receiptNumber: string;
  issuedAt: string;
  accountHolder: string;
  accountEmail: string;
  transactionId: string;
  providerReference: string;
  txType: string;
  destination: string;
  amountKobo: number;
  currency: string;
  status: string;
  provider: string;
  timestamp: string;
}

export interface StatementPdfInput {
  accountHolder: string;
  accountEmail: string;
  generatedAt: string;
  fromDate?: string;
  toDate?: string;
  reconciliation: ReconciliationSummary;
  transactions: Array<{
    id: string;
    txType: string;
    destinationLabel: string;
    amountKobo: number;
    status: string;
    providerReference: string;
    createdAt: string;
  }>;
}

function collectPdfBuffer(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 44 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    draw(doc);
    doc.end();
  });
}

export async function generateReceiptPdfBuffer(input: ReceiptPdfInput): Promise<Buffer> {
  return collectPdfBuffer((doc) => {
    // Header bar
    doc.rect(44, 44, doc.page.width - 88, 64).fill('#0F172A');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text('PaySplit Transaction Receipt', 60, 62);
    doc
      .fillColor('#94A3B8')
      .font('Helvetica')
      .fontSize(9)
      .text(`Receipt No: ${input.receiptNumber}`, 60, 86);

    doc.moveDown(3);

    // Amount highlight box
    doc
      .roundedRect(44, 128, doc.page.width - 88, 68, 6)
      .fillAndStroke('#F8FAFC', '#CBD5E1');
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(9)
      .text('AMOUNT', 60, 142);
    doc
      .fillColor('#0D7A5F')
      .font('Helvetica-Bold')
      .fontSize(22)
      .text(formatNgnFromKobo(input.amountKobo), 60, 158);
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(10)
      .text(`STATUS: ${input.status.toUpperCase()}`, doc.page.width - 210, 162, {
        width: 150,
        align: 'right',
      });

    let y = 218;
    const rows: Array<[string, string]> = [
      ['Account Holder', `${input.accountHolder} (${input.accountEmail})`],
      ['Destination', input.destination],
      ['Transaction Type', input.txType.replaceAll('_', ' ')],
      ['Transaction ID', input.transactionId],
      ['Provider Reference', input.providerReference || '-'],
      ['Payment Rail', input.provider.replaceAll('_', ' ')],
      ['Currency', input.currency || 'NGN'],
      ['Recorded Timestamp', new Date(input.timestamp).toUTCString()],
      ['Receipt Issued', new Date(input.issuedAt).toUTCString()],
    ];

    for (const [label, value] of rows) {
      doc
        .moveTo(44, y)
        .lineTo(doc.page.width - 44, y)
        .strokeColor('#E2E8F0')
        .lineWidth(0.5)
        .stroke();
      doc
        .fillColor('#475569')
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(label, 48, y + 10, { width: 165 });
      doc
        .fillColor('#0F172A')
        .font('Helvetica')
        .fontSize(9.5)
        .text(value, 220, y + 10, { width: doc.page.width - 270 });
      y += 30;
    }

    doc
      .moveTo(44, y)
      .lineTo(doc.page.width - 44, y)
      .strokeColor('#E2E8F0')
      .lineWidth(0.5)
      .stroke();

    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8.5)
      .text(
        'Generated from PaySplit double-entry ledger records. All monetary activity occurred in configured sandbox/ledger environment.',
        44,
        y + 24,
        { width: doc.page.width - 88 },
      );
  });
}

export async function generateStatementPdfBuffer(input: StatementPdfInput): Promise<Buffer> {
  return collectPdfBuffer((doc) => {
    doc.rect(44, 44, doc.page.width - 88, 66).fill('#0F172A');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text('PaySplit Account Statement', 60, 60);
    const rangeLabel =
      input.fromDate || input.toDate
        ? `Period: ${input.fromDate || 'Inception'} to ${input.toDate || 'Present'}`
        : `Generated: ${new Date(input.generatedAt).toUTCString()}`;
    doc
      .fillColor('#CBD5E1')
      .font('Helvetica')
      .fontSize(9)
      .text(`${input.accountHolder} (${input.accountEmail})  •  ${rangeLabel}`, 60, 86);

    // Reconciliation KPI summary box
    const r = input.reconciliation;
    const balanced = r.equationBalanced && r.entriesBalanced && r.projectionsMatchLedger;
    doc
      .roundedRect(44, 126, doc.page.width - 88, 76, 6)
      .fillAndStroke('#F8FAFC', '#CBD5E1');

    const kpis: Array<[string, string]> = [
      ['Total Salary Inflows', formatNgnFromKobo(r.externalFundingKobo)],
      ['Collection Balance', formatNgnFromKobo(r.collectionKobo)],
      ['Wallets Balance', formatNgnFromKobo(r.savingsKobo)],
      ['External Disbursements', formatNgnFromKobo(r.externalDisbursementKobo)],
    ];

    const colWidth = (doc.page.width - 112) / 4;
    kpis.forEach(([label, val], idx) => {
      const x = 56 + idx * colWidth;
      doc.fillColor('#64748B').font('Helvetica').fontSize(8).text(label, x, 138, { width: colWidth - 6 });
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text(val, x, 154, { width: colWidth - 6 });
    });

    doc
      .fillColor(balanced ? '#0D7A5F' : '#B91C1C')
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(
        `Double-Entry Ledger Status: ${balanced ? 'BALANCED & RECONCILED' : 'ATTENTION REQUIRED'}  |  Clearing Reserved: ${formatNgnFromKobo(r.allocationClearingKobo)}`,
        56,
        180,
      );

    // Table header
    let y = 222;
    const drawTableHeader = (topY: number) => {
      doc.rect(44, topY, doc.page.width - 88, 22).fill('#E2E8F0');
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8.5);
      doc.text('Date', 50, topY + 7, { width: 82 });
      doc.text('Type', 134, topY + 7, { width: 88 });
      doc.text('Destination', 224, topY + 7, { width: 136 });
      doc.text('Status', 362, topY + 7, { width: 66 });
      doc.text('Amount', 430, topY + 7, { width: doc.page.width - 482, align: 'right' });
    };

    drawTableHeader(y);
    y += 26;

    if (input.transactions.length === 0) {
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(9.5)
        .text('No transactions recorded for this period.', 50, y + 8);
    } else {
      for (const tx of input.transactions) {
        if (y > doc.page.height - 72) {
          doc.addPage();
          y = 48;
          drawTableHeader(y);
          y += 26;
        }
        doc.fillColor('#334155').font('Helvetica').fontSize(8.2);
        doc.text(new Date(tx.createdAt).toISOString().slice(0, 10), 50, y, { width: 82 });
        doc.text(tx.txType.replaceAll('_', ' '), 134, y, { width: 88 });
        doc.text(tx.destinationLabel.slice(0, 32), 224, y, { width: 136 });
        doc.text(tx.status, 362, y, { width: 66 });
        doc
          .fillColor('#0F172A')
          .font('Helvetica-Bold')
          .text(formatNgnFromKobo(tx.amountKobo), 430, y, {
            width: doc.page.width - 482,
            align: 'right',
          });
        doc
          .moveTo(44, y + 15)
          .lineTo(doc.page.width - 44, y + 15)
          .strokeColor('#F1F5F9')
          .lineWidth(0.5)
          .stroke();
        y += 20;
      }
    }
  });
}
