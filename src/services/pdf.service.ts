import PDFDocument from 'pdfkit';

export interface DocumentItem {
  name: string;
  code?: string;
  hsn?: string;
  quantity: number | string;
  unit?: string;
  unitRate: number | string;
  taxPercent?: number | string;
  taxAmount?: number | string;
  totalAmount: number | string;
}

export interface DocumentPdfPayload {
  docType: 'QUOTATION' | 'PROFORMA_INVOICE' | 'SALES_ORDER' | 'TAX_INVOICE' | 'PURCHASE_ORDER' | 'DELIVERY_CHALLAN';
  title: string;
  documentNumber: string;
  documentDate: string | Date;
  validUntil?: string | Date;
  deliveryDate?: string | Date;
  paymentTerms?: string;
  customerPoNumber?: string;
  customerPoDate?: string | Date;
  advancePercent?: number;
  advanceAmount?: number;
  paidAmount?: number;
  bankDetails?: string;
  company: {
    name: string;
    address?: string;
    gstin?: string;
    phone?: string;
    email?: string;
  };
  party: {
    type: 'CUSTOMER' | 'SUPPLIER';
    name: string;
    code?: string;
    address?: string;
    phone?: string;
    email?: string;
    gstin?: string;
  };
  items: DocumentItem[];
  subTotal: number | string;
  taxAmount: number | string;
  discountAmount?: number | string;
  grandTotal: number | string;
  notes?: string;
  terms?: string;
}

export class PdfService {
  public static async generateDocument(payload: DocumentPdfPayload): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      try {
        const doc = new PDFDocument({ margin: 40, size: 'A4' });
        const buffers: Buffer[] = [];

        doc.on('data', (chunk) => buffers.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(buffers)));
        doc.on('error', (err) => reject(err));

        const primaryColor = '#1e40af'; // Blue-800
        const darkText = '#1f2937';
        const lightGray = '#f3f4f6';
        const borderGray = '#e5e7eb';

        // 1. Header Banner
        doc.rect(40, 40, 515, 65).fill(primaryColor);
        doc.fillColor('#ffffff').fontSize(20).font('Helvetica-Bold').text(payload.title, 55, 55);
        doc.fontSize(10).font('Helvetica').text(`Ref: ${payload.documentNumber}`, 55, 82);

        // Company Details in Banner (right aligned)
        doc.fontSize(12).font('Helvetica-Bold').text(payload.company.name, 300, 50, { width: 240, align: 'right' });
        doc.fontSize(9).font('Helvetica').text(payload.company.address || 'Industrial Area, Phase II', 300, 68, { width: 240, align: 'right' });
        doc.text(`GSTIN: ${payload.company.gstin || '27AAACA1234A1Z5'} | Ph: ${payload.company.phone || '+91-9876543210'}`, 300, 82, { width: 240, align: 'right' });

        // 2. Document Details & Party Information Box
        let currentY = 120;
        doc.rect(40, currentY, 250, 95).strokeColor(borderGray).lineWidth(1).stroke();
        doc.rect(295, currentY, 260, 95).strokeColor(borderGray).lineWidth(1).stroke();

        // Bill To / Party
        doc.fillColor(primaryColor).fontSize(10).font('Helvetica-Bold').text(
          payload.party.type === 'SUPPLIER' ? 'SUPPLIER / VENDOR:' : 'BILL TO / CUSTOMER:',
          50,
          currentY + 10
        );
        doc.fillColor(darkText).fontSize(10).font('Helvetica-Bold').text(payload.party.name, 50, currentY + 25);
        doc.fontSize(8.5).font('Helvetica').fillColor('#4b5563');
        if (payload.party.code) doc.text(`Code: ${payload.party.code}`, 50, currentY + 40);
        if (payload.party.address) doc.text(`Address: ${payload.party.address.substring(0, 70)}`, 50, currentY + 52);
        if (payload.party.phone) doc.text(`Phone: ${payload.party.phone}`, 50, currentY + 65);
        if (payload.party.gstin) doc.text(`GSTIN: ${payload.party.gstin}`, 50, currentY + 77);

        // Document Meta
        doc.fillColor(primaryColor).fontSize(10).font('Helvetica-Bold').text('DOCUMENT DETAILS:', 305, currentY + 10);
        doc.fillColor(darkText).fontSize(9).font('Helvetica');
        const formattedDate = new Date(payload.documentDate).toLocaleDateString('en-IN', {
          year: 'numeric',
          month: 'short',
          day: 'numeric'
        });
        doc.text(`Date: ${formattedDate}`, 305, currentY + 26);
        let metaY = currentY + 40;
        if (payload.validUntil) {
          const vDate = new Date(payload.validUntil).toLocaleDateString('en-IN', {
            year: 'numeric',
            month: 'short',
            day: 'numeric'
          });
          doc.text(`Valid Until: ${vDate}`, 305, metaY);
          metaY += 13;
        }
        if (payload.deliveryDate) {
          const dDate = new Date(payload.deliveryDate).toLocaleDateString('en-IN', {
            year: 'numeric',
            month: 'short',
            day: 'numeric'
          });
          doc.text(`Delivery Date: ${dDate}`, 305, metaY);
          metaY += 13;
        }
        if (payload.customerPoNumber) {
          const poStr = payload.customerPoDate
            ? `${payload.customerPoNumber} (${new Date(payload.customerPoDate).toLocaleDateString('en-IN')})`
            : payload.customerPoNumber;
          doc.text(`Customer PO: ${poStr}`, 305, metaY);
          metaY += 13;
        }
        if (payload.paymentTerms) {
          doc.text(`Payment Terms: ${payload.paymentTerms.substring(0, 38)}`, 305, metaY);
          metaY += 13;
        }
        doc.text(`Status: OFFICIAL RECORD`, 305, Math.min(metaY, currentY + 80));

        // 3. Table Header
        currentY = 230;
        doc.rect(40, currentY, 515, 22).fill(lightGray);
        doc.fillColor(darkText).fontSize(8.5).font('Helvetica-Bold');
        doc.text('#', 45, currentY + 6, { width: 20 });
        doc.text('Item Description', 70, currentY + 6, { width: 175 });
        doc.text('Qty', 250, currentY + 6, { width: 45, align: 'right' });
        doc.text('Unit', 300, currentY + 6, { width: 40 });
        doc.text('Rate', 345, currentY + 6, { width: 55, align: 'right' });
        doc.text('Tax', 405, currentY + 6, { width: 50, align: 'right' });
        doc.text('Amount', 460, currentY + 6, { width: 90, align: 'right' });

        // 4. Line Items
        currentY += 24;
        doc.font('Helvetica').fontSize(8.5);

        payload.items.forEach((item, index) => {
          if (currentY > 700) {
            doc.addPage();
            currentY = 50;
          }

          const isEven = index % 2 === 1;
          if (isEven) {
            doc.rect(40, currentY, 515, 20).fill('#fafafa');
          }

          doc.fillColor(darkText);
          doc.text(String(index + 1), 45, currentY + 5, { width: 20 });
          doc.text(item.name + (item.code ? ` (${item.code})` : ''), 70, currentY + 5, { width: 175 });
          doc.text(Number(item.quantity).toLocaleString(), 250, currentY + 5, { width: 45, align: 'right' });
          doc.text(item.unit || 'PCS', 300, currentY + 5, { width: 40 });
          doc.text(Number(item.unitRate).toFixed(2), 345, currentY + 5, { width: 55, align: 'right' });
          doc.text(item.taxAmount ? Number(item.taxAmount).toFixed(2) : '0.00', 405, currentY + 5, { width: 50, align: 'right' });
          doc.text(Number(item.totalAmount).toFixed(2), 460, currentY + 5, { width: 90, align: 'right' });

          currentY += 20;
        });

        // 5. Divider
        doc.rect(40, currentY + 5, 515, 1).fill(borderGray);
        currentY += 15;

        // 6. Summary & Totals
        const summaryY = currentY;
        // Notes, Bank Details & Terms on left
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor(primaryColor).text('Terms & Conditions:', 40, summaryY);
        doc.font('Helvetica').fillColor('#4b5563').fontSize(8);
        doc.text(payload.terms || '1. Goods once sold will not be taken back without prior approval.\n2. Payment terms as agreed upon.\n3. Subject to jurisdiction of local courts.', 40, summaryY + 14, { width: 270 });

        if (payload.bankDetails) {
          doc.fontSize(8.5).font('Helvetica-Bold').fillColor(primaryColor).text('Bank Details:', 40, summaryY + 66);
          doc.font('Helvetica').fillColor('#4b5563').fontSize(7.5);
          doc.text(payload.bankDetails, 40, summaryY + 79, { width: 270 });
        }

        // Totals Box on right
        const hasAdvance = payload.docType === 'PROFORMA_INVOICE' && Number(payload.advanceAmount || 0) > 0;
        const boxHeight = hasAdvance ? 114 : 90;
        const totalsX = 330;
        doc.rect(totalsX, summaryY, 225, boxHeight).strokeColor(borderGray).lineWidth(1).stroke();
        
        doc.fontSize(8.5).font('Helvetica').fillColor(darkText);
        doc.text('Sub Total:', totalsX + 15, summaryY + 10);
        doc.text(Number(payload.subTotal).toFixed(2), totalsX + 110, summaryY + 10, { width: 95, align: 'right' });

        if (Number(payload.discountAmount || 0) > 0) {
          doc.text('Discount:', totalsX + 15, summaryY + 26);
          doc.text(`-${Number(payload.discountAmount).toFixed(2)}`, totalsX + 110, summaryY + 26, { width: 95, align: 'right' });
        }

        doc.text('Tax (GST):', totalsX + 15, summaryY + 42);
        doc.text(Number(payload.taxAmount).toFixed(2), totalsX + 110, summaryY + 42, { width: 95, align: 'right' });

        doc.rect(totalsX, summaryY + 60, 225, 30).fill(lightGray);
        doc.font('Helvetica-Bold').fontSize(10).fillColor(primaryColor);
        doc.text('Grand Total (INR):', totalsX + 15, summaryY + 70);
        doc.text(Number(payload.grandTotal).toLocaleString('en-IN', { minimumFractionDigits: 2 }), totalsX + 110, summaryY + 70, { width: 95, align: 'right' });

        if (hasAdvance) {
          doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#047857');
          const pctLabel = payload.advancePercent ? `Advance (${Number(payload.advancePercent)}%):` : 'Advance Payable:';
          doc.text(pctLabel, totalsX + 15, summaryY + 97);
          doc.text(Number(payload.advanceAmount).toLocaleString('en-IN', { minimumFractionDigits: 2 }), totalsX + 110, summaryY + 97, { width: 95, align: 'right' });
        }

        // 7. Signature / Stamp Block
        const sigY = summaryY + (hasAdvance ? 135 : 120);
        doc.fontSize(8.5).font('Helvetica').fillColor('#6b7280');
        doc.text('Prepared By: System Generated ERP', 40, sigY + 20);
        
        doc.text(`For ${payload.company.name}`, 360, sigY);
        doc.rect(360, sigY + 15, 170, 35).strokeColor(borderGray).stroke();
        doc.text('Authorized Signatory', 360, sigY + 55, { width: 170, align: 'center' });

        doc.end();
      } catch (error) {
        reject(error);
      }
    });
  }
}

