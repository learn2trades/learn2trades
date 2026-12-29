import { PDFDocument, StandardFonts } from "pdf-lib";
import { prisma } from "../lib/prisma.js";

export class DocumentError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function paiseRupees(paise: number) {
  return `Rs. ${(paise / 100).toFixed(2)}`;
}

async function buildPdf(title: string, lines: string[]) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(title, { x: 40, y: 790, size: 18, font });
  page.drawText("Learn 2 Trades — Company GST placeholder: [COMPANY GSTIN]", { x: 40, y: 766, size: 9, font });
  lines.forEach((line, index) => page.drawText(line, { x: 40, y: 735 - index * 22, size: 11, font, maxWidth: 515 }));
  return pdf.save();
}

export async function generateInvoicePdf(invoiceId: string, ownerUserId?: string) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      order: { include: { user: true, package: true } },
    },
  });
  if (!invoice) throw new DocumentError(404, "Invoice not found");
  if (ownerUserId && invoice.order.userId !== ownerUserId) throw new DocumentError(403, "Invoice access denied");
  return buildPdf("GST Tax Invoice", [
    `Invoice: ${invoice.invoiceNo}`,
    `Member: ${invoice.order.user.fullName} (${invoice.order.user.userId})`,
    `Package: ${invoice.order.package.name}`,
    `HSN/SAC: ${invoice.order.package.hsnSacCode}`,
    `GST rate: ${Number(invoice.order.gstRate).toFixed(2)}%`,
    `Amount: ${paiseRupees(invoice.amountPaise)}`,
    `Issued: ${invoice.issuedAt.toISOString()}`,
  ]);
}

export async function generateCreditNotePdf(creditNoteId: string, ownerUserId?: string) {
  const credit = await prisma.creditNote.findUnique({
    where: { id: creditNoteId },
  });
  if (!credit) throw new DocumentError(404, "Credit note not found");
  if (ownerUserId && credit.recipientUserId !== ownerUserId) throw new DocumentError(403, "Credit note access denied");
  return buildPdf("GST Credit Note", [
    `Credit note: ${credit.creditNoteNo}`,
    `Recipient: ${credit.recipientName}`,
    `Original invoice: ${credit.invoiceNo ?? "N/A"}`,
    `Net amount: ${paiseRupees(credit.amountPaise)}`,
    `Refund fee: ${paiseRupees(credit.feePaise)}`,
    `GST rate: ${Number(credit.gstRate).toFixed(2)}%`,
    `Issued: ${credit.issuedAt.toISOString()}`,
  ]);
}
