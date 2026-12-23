import crypto from 'crypto';
import { prisma } from '../../config/db';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { generateDocumentNumber } from '../../services/documentSequence.service';
import { EmailService } from '../../services/email.service';
import { PdfService } from '../../services/pdf.service';
import { OrderService } from '../orders/order.service';
import { CRMService } from './crm.service';

export interface LineItemInput {
  itemId?: string | null;
  productCode?: string | null;
  productName: string;
  hsnCode?: string | null;
  description?: string | null;
  quantity: number | string;
  unit?: string;
  unitRate: number | string;
  discountPercent?: number | string;
  taxRate?: number | string;
}

/**
 * Shared line-item tax & total calculator used across Quotations and Proforma Invoices.
 */
function calculateDocumentLines(rawItems: LineItemInput[], overallDiscountInput?: number | string) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    const err: any = new Error('At least one line item is required');
    err.statusCode = 400;
    throw err;
  }

  let subTotal = 0;
  let totalLineDiscount = 0;
  let totalTax = 0;

  const computedItems = rawItems.map((it) => {
    const productName = (it.productName || '').trim();
    if (!productName) {
      const err: any = new Error('Each line item must have a Product / Item Name');
      err.statusCode = 400;
      throw err;
    }
    const qty = Number(it.quantity) || 0;
    const rate = Number(it.unitRate) || 0;
    if (qty <= 0) {
      const err: any = new Error(`Quantity must be greater than 0 for "${productName}"`);
      err.statusCode = 400;
      throw err;
    }

    const gross = qty * rate;
    const discPercent = Math.max(0, Number(it.discountPercent || 0));
    const discAmt = gross * (discPercent / 100);
    const taxable = Math.max(0, gross - discAmt);
    const taxRate = Number(it.taxRate !== undefined ? it.taxRate : 18);
    const taxAmt = taxable * (taxRate / 100);
    const lineTotal = taxable + taxAmt;

    subTotal += gross;
    totalLineDiscount += discAmt;
    totalTax += taxAmt;

    return {
      productCode: it.productCode?.trim() || null,
      productName,
      hsnCode: it.hsnCode?.trim() || null,
      description: it.description?.trim() || null,
      quantity: qty,
      unit: (it.unit || 'KG').trim().toUpperCase(),
      unitRate: rate,
      discountPercent: discPercent,
      taxableAmount: Number(taxable.toFixed(2)),
      taxRate,
      taxAmount: Number(taxAmt.toFixed(2)),
      totalAmount: Number(lineTotal.toFixed(2))
    };
  });

  const extraDiscount = Math.max(0, Number(overallDiscountInput || 0));
  const discountAmount = Number((totalLineDiscount + extraDiscount).toFixed(2));
  const grandTotal = Math.max(0, Number((subTotal - discountAmount + totalTax).toFixed(2)));

  return {
    computedItems,
    subTotal: Number(subTotal.toFixed(2)),
    discountAmount,
    taxAmount: Number(totalTax.toFixed(2)),
    grandTotal
  };
}

function formatCompanyAddress(company: {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
}) {
  return [company.address, company.city, company.state, company.pincode]
    .map((p) => (p || '').trim())
    .filter(Boolean)
    .join(', ');
}

function serializeQuotation(q: any) {
  return {
    ...q,
    subTotal: Number(q.subTotal || 0),
    discountAmount: Number(q.discountAmount || 0),
    taxAmount: Number(q.taxAmount || 0),
    totalAmount: Number(q.totalAmount || 0),
    items: (q.items || []).map((it: any) => ({
      ...it,
      quantity: Number(it.quantity || 0),
      unitRate: Number(it.unitRate || 0),
      discountPercent: Number(it.discountPercent || 0),
      taxableAmount: Number(it.taxableAmount || 0),
      taxRate: Number(it.taxRate || 0),
      taxAmount: Number(it.taxAmount || 0),
      totalAmount: Number(it.totalAmount || 0)
    }))
  };
}

function serializePI(pi: any) {
  return {
    ...pi,
    subTotal: Number(pi.subTotal || 0),
    discountAmount: Number(pi.discountAmount || 0),
    taxAmount: Number(pi.taxAmount || 0),
    grandTotal: Number(pi.grandTotal || 0),
    advancePercent: Number(pi.advancePercent || 0),
    advanceAmount: Number(pi.advanceAmount || 0),
    paidAmount: Number(pi.paidAmount || 0),
    items: (pi.items || []).map((it: any) => ({
      ...it,
      quantity: Number(it.quantity || 0),
      unitRate: Number(it.unitRate || 0),
      discountPercent: Number(it.discountPercent || 0),
      taxableAmount: Number(it.taxableAmount || 0),
      taxRate: Number(it.taxRate || 0),
      taxAmount: Number(it.taxAmount || 0),
      totalAmount: Number(it.totalAmount || 0)
    }))
  };
}

export class QuotationPIService {
  // ==========================================
  // 1. LEAD QUOTATIONS CRUD & REVISIONS
  // ==========================================

  static async getLeadQuotations(companyId: string, leadId: string, actor?: AuthenticatedUser) {
    const lead = await prisma.lead.findFirst({
      where: { id: leadId, companyId }
    });
    if (!lead) {
      const err: any = new Error('Lead not found');
      err.statusCode = 404;
      throw err;
    }
    await CRMService.assertLeadAccess(lead, actor);

    const [quotations, emailLogs] = await Promise.all([
      prisma.quotation.findMany({
        where: { companyId, leadId },
        include: {
          items: true,
          proformaInvoices: { select: { id: true, piNumber: true, status: true, grandTotal: true } }
        },
        orderBy: [{ createdAt: 'desc' }, { revisionNo: 'desc' }]
      }),
      prisma.emailLog.findMany({
        where: { companyId, leadId },
        orderBy: { sentAt: 'desc' }
      })
    ]);

    return {
      quotations: quotations.map(serializeQuotation),
      emailLogs
    };
  }

  static async createQuotation(
    companyId: string,
    leadId: string,
    userId: string,
    userName: string,
    data: {
      items: LineItemInput[];
      validUntil?: string;
      paymentTerms?: string;
      deliveryTerms?: string;
      termsAndConditions?: string;
      notes?: string;
      discountAmount?: number | string;
      parentQuotationId?: string;
    },
    actor?: AuthenticatedUser
  ) {
    const lead = await prisma.lead.findFirst({
      where: { id: leadId, companyId }
    });
    if (!lead) {
      const err: any = new Error('Lead not found');
      err.statusCode = 404;
      throw err;
    }
    await CRMService.assertLeadAccess(lead, actor);

    let revisionNo = 1;
    let parentQuotationId: string | null = null;
    if (data.parentQuotationId) {
      const parent = await prisma.quotation.findFirst({
        where: { id: data.parentQuotationId, companyId, leadId }
      });
      if (parent) {
        revisionNo = Number(parent.revisionNo || 1) + 1;
        parentQuotationId = parent.id;
      }
    }

    const { computedItems, subTotal, discountAmount, taxAmount, grandTotal } = calculateDocumentLines(
      data.items,
      data.discountAmount
    );

    const quotationNumber = await generateDocumentNumber(companyId, 'QUOTATION', 'QTN');
    const confirmationToken = crypto.randomBytes(24).toString('hex');

    const created = await prisma.quotation.create({
      data: {
        companyId,
        quotationNumber,
        revisionNo,
        parentQuotationId,
        customerId: lead.customerId || null,
        leadId: lead.id,
        validUntil: data.validUntil ? new Date(data.validUntil) : new Date(Date.now() + 15 * 86400000),
        subTotal,
        discountAmount,
        taxAmount,
        totalAmount: grandTotal,
        status: 'DRAFT',
        paymentTerms: data.paymentTerms?.trim() || '50% Advance, 50% Before Dispatch',
        deliveryTerms: data.deliveryTerms?.trim() || 'Ex-Works / Within 7-10 Days',
        termsAndConditions: data.termsAndConditions?.trim() || null,
        notes: data.notes?.trim() || null,
        confirmationToken,
        assignedToId: lead.assignedToId || userId,
        createdBy: userId,
        items: {
          create: computedItems.map((it) => ({
            ...it,
            itemId: null
          }))
        }
      },
      include: { items: true }
    });

    await prisma.leadActivity.create({
      data: {
        leadId: lead.id,
        activityType: 'QUOTATION_CREATED',
        newValue: created.quotationNumber,
        description: `Sales Quotation ${created.quotationNumber} (Rev ${revisionNo}) created for ₹${grandTotal.toLocaleString('en-IN')}`,
        performedById: userId,
        performedByName: userName
      }
    });

    return serializeQuotation(created);
  }

  static async updateQuotation(
    quotationId: string,
    companyId: string,
    userId: string,
    userName: string,
    data: {
      items?: LineItemInput[];
      validUntil?: string;
      paymentTerms?: string;
      deliveryTerms?: string;
      termsAndConditions?: string;
      notes?: string;
      discountAmount?: number | string;
    },
    actor?: AuthenticatedUser
  ) {
    const existing = await prisma.quotation.findFirst({
      where: { id: quotationId, companyId },
      include: { lead: true, items: true }
    });
    if (!existing) {
      const err: any = new Error('Quotation not found');
      err.statusCode = 404;
      throw err;
    }
    if (existing.lead) {
      await CRMService.assertLeadAccess(existing.lead, actor);
    }
    if (existing.status === 'CONVERTED') {
      const err: any = new Error('Converted quotation cannot be edited');
      err.statusCode = 400;
      throw err;
    }

    const itemsSource: LineItemInput[] =
      data.items && data.items.length > 0
        ? data.items
        : existing.items.map((it) => ({
            productCode: it.productCode,
            productName: it.productName,
            hsnCode: it.hsnCode,
            description: it.description,
            quantity: Number(it.quantity),
            unit: it.unit,
            unitRate: Number(it.unitRate),
            discountPercent: Number(it.discountPercent),
            taxRate: Number(it.taxRate)
          }));

    const { computedItems, subTotal, discountAmount, taxAmount, grandTotal } = calculateDocumentLines(
      itemsSource,
      data.discountAmount !== undefined ? data.discountAmount : Number(existing.discountAmount)
    );

    const updated = await prisma.$transaction(async (tx) => {
      await tx.quotationItem.deleteMany({ where: { quotationId } });
      return tx.quotation.update({
        where: { id: quotationId },
        data: {
          validUntil: data.validUntil ? new Date(data.validUntil) : existing.validUntil,
          paymentTerms: data.paymentTerms !== undefined ? data.paymentTerms : existing.paymentTerms,
          deliveryTerms: data.deliveryTerms !== undefined ? data.deliveryTerms : existing.deliveryTerms,
          termsAndConditions:
            data.termsAndConditions !== undefined ? data.termsAndConditions : existing.termsAndConditions,
          notes: data.notes !== undefined ? data.notes : existing.notes,
          subTotal,
          discountAmount,
          taxAmount,
          totalAmount: grandTotal,
          items: { create: computedItems.map((it) => ({ ...it, itemId: null })) }
        },
        include: { items: true }
      });
    });

    if (existing.leadId) {
      await prisma.leadActivity.create({
        data: {
          leadId: existing.leadId,
          activityType: 'QUOTATION_UPDATED',
          newValue: updated.quotationNumber,
          description: `Quotation ${updated.quotationNumber} updated by ${userName} (Total: ₹${grandTotal.toLocaleString('en-IN')})`,
          performedById: userId,
          performedByName: userName
        }
      });
    }

    return serializeQuotation(updated);
  }

  // ==========================================
  // 2. QUOTATION PDF & SEND MAIL + CONFIRM LINK
  // ==========================================

  private static async buildQuotationPdfBuffer(quotationId: string, companyId: string) {
    const quotation = await prisma.quotation.findFirst({
      where: { id: quotationId, companyId },
      include: { company: true, lead: true, customer: true, items: true }
    });
    if (!quotation) {
      const err: any = new Error('Quotation not found');
      err.statusCode = 404;
      throw err;
    }

    const partyName = quotation.lead?.companyName || quotation.lead?.leadName || quotation.customer?.name || 'Customer';
    const partyAddress = quotation.lead
      ? formatCompanyAddress(quotation.lead)
      : formatCompanyAddress(quotation.customer || {});

    const buffer = await PdfService.generateDocument({
      docType: 'QUOTATION',
      title: quotation.revisionNo > 1 ? `SALES QUOTATION (REV ${quotation.revisionNo})` : 'SALES QUOTATION',
      documentNumber: quotation.quotationNumber,
      documentDate: quotation.quotationDate,
      validUntil: quotation.validUntil,
      paymentTerms: quotation.paymentTerms || undefined,
      customerPoNumber: quotation.customerPoNumber || undefined,
      customerPoDate: quotation.customerPoDate || undefined,
      company: {
        name: quotation.company.name,
        address: formatCompanyAddress(quotation.company),
        gstin: quotation.company.taxNumber || undefined,
        phone: quotation.company.phone,
        email: quotation.company.email
      },
      party: {
        type: 'CUSTOMER',
        name: partyName,
        code: quotation.lead?.leadNumber || quotation.customer?.customerCode,
        address: partyAddress || undefined,
        phone: quotation.lead?.mobile || quotation.customer?.phone,
        email: quotation.lead?.email || quotation.customer?.email || undefined,
        gstin: quotation.customer?.gstin || undefined
      },
      items: quotation.items.map((it) => ({
        name: it.productName,
        code: it.productCode || undefined,
        hsn: it.hsnCode || undefined,
        quantity: Number(it.quantity),
        unit: it.unit,
        unitRate: Number(it.unitRate),
        taxPercent: Number(it.taxRate),
        taxAmount: Number(it.taxAmount),
        totalAmount: Number(it.totalAmount)
      })),
      subTotal: Number(quotation.subTotal),
      discountAmount: Number(quotation.discountAmount),
      taxAmount: Number(quotation.taxAmount),
      grandTotal: Number(quotation.totalAmount),
      terms: quotation.termsAndConditions || undefined,
      notes: quotation.notes || undefined
    });

    return { quotation, buffer };
  }

  static async getQuotationPdf(quotationId: string, companyId: string, actor?: AuthenticatedUser) {
    const q = await prisma.quotation.findFirst({
      where: { id: quotationId, companyId },
      include: { lead: true }
    });
    if (!q) {
      const err: any = new Error('Quotation not found');
      err.statusCode = 404;
      throw err;
    }
    if (q.lead) await CRMService.assertLeadAccess(q.lead, actor);
    return this.buildQuotationPdfBuffer(quotationId, companyId);
  }

  static async sendQuotationEmail(
    quotationId: string,
    companyId: string,
    userId: string,
    userName: string,
    data: {
      toEmail?: string;
      ccEmail?: string;
      subject?: string;
      message?: string;
      includeConfirmButtons?: boolean;
      frontendOrigin?: string;
    },
    actor?: AuthenticatedUser
  ) {
    const { quotation, buffer } = await this.getQuotationPdf(quotationId, companyId, actor);
    const toEmail = (data.toEmail || quotation.lead?.email || quotation.customer?.email || '').trim();
    if (!toEmail) {
      const err: any = new Error('Customer email address is required to send quotation');
      err.statusCode = 400;
      throw err;
    }

    const token = quotation.confirmationToken || crypto.randomBytes(24).toString('hex');
    if (!quotation.confirmationToken) {
      await prisma.quotation.update({
        where: { id: quotation.id },
        data: { confirmationToken: token }
      });
    }

    const baseOrigin = (data.frontendOrigin || 'http://localhost:5173').replace(/\/$/, '');
    const confirmUrl = `${baseOrigin}/quotation-confirm/${token}?decision=CONFIRM`;
    const revisionUrl = `${baseOrigin}/quotation-confirm/${token}?decision=REVISION_REQUESTED`;
    const includeButtons = data.includeConfirmButtons !== false;

    const subject =
      data.subject?.trim() ||
      `Quotation ${quotation.quotationNumber} from ${quotation.company.name}`;
    const customMsg =
      data.message?.trim() ||
      `Dear ${quotation.lead?.contactPerson || quotation.lead?.companyName || 'Customer'},\n\nPlease find attached our Sales Quotation ${quotation.quotationNumber} (Total: ₹${Number(quotation.totalAmount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}).\n\nKindly review the quotation and confirm to proceed further.`;

    const htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; color: #1e293b; border: 1px solid #e2e8f0;">
        <div style="background: #1e40af; color: #ffffff; padding: 18px 24px;">
          <h2 style="margin: 0; font-size: 18px;">${quotation.company.name}</h2>
          <p style="margin: 4px 0 0; font-size: 12px; opacity: 0.9;">Sales Quotation: ${quotation.quotationNumber}${quotation.revisionNo > 1 ? ` (Rev ${quotation.revisionNo})` : ''}</p>
        </div>
        <div style="padding: 24px;">
          <p style="white-space: pre-line; font-size: 14px; line-height: 1.6; margin-top: 0;">${customMsg}</p>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 14px; margin: 18px 0; font-size: 13px;">
            <div><strong>Quotation No:</strong> ${quotation.quotationNumber}</div>
            <div><strong>Grand Total:</strong> ₹${Number(quotation.totalAmount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
            <div><strong>Valid Until:</strong> ${new Date(quotation.validUntil).toLocaleDateString('en-IN')}</div>
          </div>
          ${
            includeButtons
              ? `<div style="margin: 24px 0;">
                  <a href="${confirmUrl}" style="display:inline-block; background:#059669; color:#ffffff; text-decoration:none; padding:11px 22px; font-weight:bold; font-size:13px; margin-right:10px;">✓ Confirm Quotation</a>
                  <a href="${revisionUrl}" style="display:inline-block; background:#f1f5f9; color:#334155; border:1px solid #cbd5e1; text-decoration:none; padding:10px 18px; font-weight:bold; font-size:13px;">Request Changes</a>
                </div>`
              : ''
          }
          <p style="font-size: 12px; color: #64748b; margin-bottom: 0;">Regards,<br/><strong>${userName}</strong><br/>${quotation.company.name}</p>
        </div>
      </div>
    `;

    const mailResult = await EmailService.sendMail({
      companyId,
      toEmail,
      ccEmail: data.ccEmail,
      subject,
      htmlBody,
      textBody: `${customMsg}\n\nConfirm here: ${confirmUrl}`,
      entityType: 'QUOTATION',
      entityId: quotation.id,
      leadId: quotation.leadId || undefined,
      sentById: userId,
      attachments: [
        {
          filename: `${quotation.quotationNumber.replace(/\//g, '_')}.pdf`,
          content: buffer,
          contentType: 'application/pdf'
        }
      ]
    });

    const nextStatus = quotation.status === 'DRAFT' || quotation.status === 'REVISION_REQUESTED' ? 'SENT' : quotation.status;
    const updatedQuotation = await prisma.quotation.update({
      where: { id: quotation.id },
      data: {
        status: nextStatus,
        sentAt: new Date(),
        sentToEmail: toEmail
      },
      include: { items: true }
    });

    if (quotation.leadId && quotation.lead && !['CONVERTED', 'LOST'].includes(quotation.lead.status)) {
      await prisma.lead.update({
        where: { id: quotation.leadId },
        data: { status: 'PROPOSAL_SENT' }
      });
    }

    if (quotation.leadId) {
      await prisma.leadActivity.create({
        data: {
          leadId: quotation.leadId,
          activityType: 'QUOTATION_EMAILED',
          newValue: toEmail,
          description: `Quotation ${quotation.quotationNumber} emailed to ${toEmail} by ${userName}`,
          performedById: userId,
          performedByName: userName
        }
      });
    }

    return {
      quotation: serializeQuotation(updatedQuotation),
      emailLog: mailResult.log
    };
  }

  // ==========================================
  // 3. MANUAL CONFIRMATION & OPTIONAL CUSTOMER PO
  // ==========================================

  static async confirmQuotationManual(
    quotationId: string,
    companyId: string,
    userId: string,
    userName: string,
    data: {
      remarks?: string;
      customerPoNumber?: string;
      customerPoDate?: string;
      customerPoAttachment?: string;
    },
    actor?: AuthenticatedUser
  ) {
    const existing = await prisma.quotation.findFirst({
      where: { id: quotationId, companyId },
      include: { lead: true }
    });
    if (!existing) {
      const err: any = new Error('Quotation not found');
      err.statusCode = 404;
      throw err;
    }
    if (existing.lead) await CRMService.assertLeadAccess(existing.lead, actor);
    if (existing.status === 'CONVERTED') {
      const err: any = new Error('Quotation is already converted to an order');
      err.statusCode = 400;
      throw err;
    }

    const updated = await prisma.quotation.update({
      where: { id: quotationId },
      data: {
        status: 'ACCEPTED',
        acceptedAt: new Date(),
        confirmationType: 'MANUAL',
        confirmationRemarks: data.remarks?.trim() || 'Confirmed manually by sales team',
        customerPoNumber: data.customerPoNumber?.trim() || existing.customerPoNumber,
        customerPoDate: data.customerPoDate ? new Date(data.customerPoDate) : existing.customerPoDate,
        customerPoAttachment: data.customerPoAttachment || existing.customerPoAttachment
      },
      include: { items: true }
    });

    if (existing.leadId) {
      if (existing.lead && !['CONVERTED', 'LOST'].includes(existing.lead.status)) {
        await prisma.lead.update({
          where: { id: existing.leadId },
          data: { status: 'NEGOTIATION' }
        });
      }
      await prisma.leadActivity.create({
        data: {
          leadId: existing.leadId,
          activityType: 'QUOTATION_CONFIRMED',
          newValue: updated.quotationNumber,
          description: `Quotation ${updated.quotationNumber} confirmed manually by ${userName}${data.customerPoNumber ? ` (PO: ${data.customerPoNumber})` : ''}`,
          performedById: userId,
          performedByName: userName
        }
      });
    }

    return serializeQuotation(updated);
  }

  static async attachCustomerPo(
    quotationId: string,
    companyId: string,
    userId: string,
    userName: string,
    data: { customerPoNumber: string; customerPoDate?: string; customerPoAttachment?: string },
    actor?: AuthenticatedUser
  ) {
    if (!data.customerPoNumber?.trim()) {
      const err: any = new Error('Customer PO Number is required');
      err.statusCode = 400;
      throw err;
    }
    const existing = await prisma.quotation.findFirst({
      where: { id: quotationId, companyId },
      include: { lead: true }
    });
    if (!existing) {
      const err: any = new Error('Quotation not found');
      err.statusCode = 404;
      throw err;
    }
    if (existing.lead) await CRMService.assertLeadAccess(existing.lead, actor);

    const updated = await prisma.quotation.update({
      where: { id: quotationId },
      data: {
        customerPoNumber: data.customerPoNumber.trim(),
        customerPoDate: data.customerPoDate ? new Date(data.customerPoDate) : new Date(),
        customerPoAttachment: data.customerPoAttachment ?? existing.customerPoAttachment
      },
      include: { items: true }
    });

    if (existing.leadId) {
      await prisma.leadActivity.create({
        data: {
          leadId: existing.leadId,
          activityType: 'CUSTOMER_PO_RECEIVED',
          newValue: data.customerPoNumber.trim(),
          description: `Customer PO "${data.customerPoNumber.trim()}" recorded for ${existing.quotationNumber}`,
          performedById: userId,
          performedByName: userName
        }
      });
    }

    return serializeQuotation(updated);
  }

  // ==========================================
  // 4. PUBLIC MAIL LINK CONFIRMATION (NO AUTH)
  // ==========================================

  static async getPublicQuotationByToken(token: string) {
    const quotation = await prisma.quotation.findUnique({
      where: { confirmationToken: token },
      include: {
        company: { select: { name: true, email: true, phone: true, logoUrl: true, address: true, city: true, state: true, taxNumber: true } },
        lead: { select: { companyName: true, leadName: true, contactPerson: true, email: true, mobile: true } },
        items: true
      }
    });

    if (!quotation) {
      const err: any = new Error('Invalid or expired quotation confirmation link');
      err.statusCode = 404;
      throw err;
    }

    return {
      quotationNumber: quotation.quotationNumber,
      revisionNo: quotation.revisionNo,
      quotationDate: quotation.quotationDate,
      validUntil: quotation.validUntil,
      status: quotation.status,
      paymentTerms: quotation.paymentTerms,
      deliveryTerms: quotation.deliveryTerms,
      termsAndConditions: quotation.termsAndConditions,
      subTotal: Number(quotation.subTotal),
      discountAmount: Number(quotation.discountAmount),
      taxAmount: Number(quotation.taxAmount),
      totalAmount: Number(quotation.totalAmount),
      acceptedAt: quotation.acceptedAt,
      confirmationType: quotation.confirmationType,
      confirmationRemarks: quotation.confirmationRemarks,
      customerPoNumber: quotation.customerPoNumber,
      company: quotation.company,
      customerName: quotation.lead?.companyName || quotation.lead?.leadName || 'Valued Customer',
      contactPerson: quotation.lead?.contactPerson || '',
      items: quotation.items.map((it) => ({
        productName: it.productName,
        productCode: it.productCode,
        quantity: Number(it.quantity),
        unit: it.unit,
        unitRate: Number(it.unitRate),
        discountPercent: Number(it.discountPercent),
        taxRate: Number(it.taxRate),
        taxAmount: Number(it.taxAmount),
        totalAmount: Number(it.totalAmount)
      }))
    };
  }

  static async respondPublicQuotationByToken(
    token: string,
    data: {
      decision: 'CONFIRM' | 'REVISION_REQUESTED';
      remarks?: string;
      customerPoNumber?: string;
      customerPoDate?: string;
    }
  ) {
    const quotation = await prisma.quotation.findUnique({
      where: { confirmationToken: token },
      include: { lead: true, company: { select: { name: true } } }
    });
    if (!quotation) {
      const err: any = new Error('Invalid or expired quotation confirmation link');
      err.statusCode = 404;
      throw err;
    }
    if (quotation.status === 'CONVERTED') {
      const err: any = new Error('This quotation has already been converted into an order.');
      err.statusCode = 400;
      throw err;
    }

    const isConfirm = data.decision === 'CONFIRM';
    const nextStatus = isConfirm ? 'ACCEPTED' : 'REVISION_REQUESTED';

    const updated = await prisma.quotation.update({
      where: { id: quotation.id },
      data: {
        status: nextStatus,
        acceptedAt: isConfirm ? new Date() : null,
        confirmationType: 'EMAIL_LINK',
        confirmationRemarks: data.remarks?.trim() || (isConfirm ? 'Confirmed via customer email link' : 'Revision requested via email link'),
        customerPoNumber: data.customerPoNumber?.trim() || quotation.customerPoNumber,
        customerPoDate: data.customerPoDate ? new Date(data.customerPoDate) : quotation.customerPoDate
      }
    });

    if (quotation.leadId) {
      await prisma.leadActivity.create({
        data: {
          leadId: quotation.leadId,
          activityType: isConfirm ? 'EMAIL_CONFIRMED' : 'REVISION_REQUESTED',
          newValue: updated.quotationNumber,
          description: isConfirm
            ? `Customer confirmed Quotation ${updated.quotationNumber} via Email Link${data.customerPoNumber ? ` (PO: ${data.customerPoNumber})` : ''}${data.remarks ? ` — "${data.remarks}"` : ''}`
            : `Customer requested revision on ${updated.quotationNumber} via Email Link: "${data.remarks || 'No remarks'}"`,
          performedByName: quotation.lead?.contactPerson || quotation.lead?.companyName || 'Customer'
        }
      });

      const notifyUserId = quotation.lead?.assignedToId || quotation.assignedToId || quotation.createdBy;
      if (notifyUserId) {
        await prisma.notification.create({
          data: {
            companyId: quotation.companyId,
            userId: notifyUserId,
            title: isConfirm
              ? `Quotation Confirmed: ${updated.quotationNumber}`
              : `Revision Requested: ${updated.quotationNumber}`,
            message: isConfirm
              ? `${quotation.lead?.companyName || 'Customer'} confirmed quotation ${updated.quotationNumber} via email.`
              : `${quotation.lead?.companyName || 'Customer'} requested changes on ${updated.quotationNumber}.`,
            type: isConfirm ? 'SUCCESS' : 'WARNING',
            link: `/leads/${quotation.leadId}`
          }
        });
      }
    }

    return {
      status: updated.status,
      quotationNumber: updated.quotationNumber,
      acceptedAt: updated.acceptedAt
    };
  }

  // ==========================================
  // 5. PROFORMA INVOICE (PI) WORKFLOW
  // ==========================================

  static async getLeadProformaInvoices(companyId: string, leadId: string, actor?: AuthenticatedUser) {
    const lead = await prisma.lead.findFirst({ where: { id: leadId, companyId } });
    if (!lead) {
      const err: any = new Error('Lead not found');
      err.statusCode = 404;
      throw err;
    }
    await CRMService.assertLeadAccess(lead, actor);

    const pis = await prisma.proformaInvoice.findMany({
      where: { companyId, leadId },
      include: {
        items: true,
        quotation: { select: { id: true, quotationNumber: true, status: true } },
        salesOrder: { select: { id: true, orderNumber: true, status: true } }
      },
      orderBy: { createdAt: 'desc' }
    });

    return pis.map(serializePI);
  }

  static async createProformaInvoice(
    companyId: string,
    userId: string,
    userName: string,
    data: {
      leadId?: string;
      quotationId?: string;
      dueDate?: string;
      customerPoNumber?: string;
      customerPoDate?: string;
      customerPoAttachment?: string;
      advancePercent?: number | string;
      bankDetails?: string;
      termsAndConditions?: string;
      notes?: string;
      discountAmount?: number | string;
      items?: LineItemInput[];
    },
    actor?: AuthenticatedUser
  ) {
    let quotation: any = null;
    if (data.quotationId) {
      quotation = await prisma.quotation.findFirst({
        where: { id: data.quotationId, companyId },
        include: { items: true, lead: true, customer: true }
      });
      if (!quotation) {
        const err: any = new Error('Source Quotation not found');
        err.statusCode = 404;
        throw err;
      }
    }

    const resolvedLeadId = data.leadId || quotation?.leadId || null;
    const lead = resolvedLeadId
      ? await prisma.lead.findFirst({ where: { id: resolvedLeadId, companyId }, include: { customer: true } })
      : null;
    if (lead) {
      await CRMService.assertLeadAccess(lead, actor);
    }

    const rawItems: LineItemInput[] =
      data.items && data.items.length > 0
        ? data.items
        : quotation?.items?.map((it: any) => ({
            productCode: it.productCode,
            productName: it.productName,
            hsnCode: it.hsnCode,
            description: it.description,
            quantity: Number(it.quantity),
            unit: it.unit,
            unitRate: Number(it.unitRate),
            discountPercent: Number(it.discountPercent),
            taxRate: Number(it.taxRate)
          })) || [];

    const { computedItems, subTotal, discountAmount, taxAmount, grandTotal } = calculateDocumentLines(
      rawItems,
      data.discountAmount !== undefined ? data.discountAmount : Number(quotation?.discountAmount || 0)
    );

    const advancePercent = Math.max(0, Math.min(100, Number(data.advancePercent !== undefined ? data.advancePercent : 100)));
    const advanceAmount = Number(((grandTotal * advancePercent) / 100).toFixed(2));
    const piNumber = await generateDocumentNumber(companyId, 'PROFORMA_INVOICE', 'PI');

    const company = await prisma.company.findUnique({ where: { id: companyId } });
    const customerName = lead?.companyName || lead?.leadName || quotation?.customer?.name || 'Customer';

    const created = await prisma.proformaInvoice.create({
      data: {
        companyId,
        piNumber,
        dueDate: data.dueDate ? new Date(data.dueDate) : new Date(Date.now() + 7 * 86400000),
        leadId: resolvedLeadId,
        quotationId: quotation?.id || null,
        customerId: lead?.customerId || quotation?.customerId || null,
        customerName,
        customerEmail: lead?.email || quotation?.customer?.email || null,
        customerPhone: lead?.mobile || quotation?.customer?.phone || null,
        customerGstin: quotation?.customer?.gstin || null,
        billingAddress: lead ? formatCompanyAddress(lead) : formatCompanyAddress(quotation?.customer || {}),
        customerPoNumber: data.customerPoNumber?.trim() || quotation?.customerPoNumber || null,
        customerPoDate: data.customerPoDate ? new Date(data.customerPoDate) : quotation?.customerPoDate || null,
        customerPoAttachment: data.customerPoAttachment || quotation?.customerPoAttachment || null,
        subTotal,
        discountAmount,
        taxAmount,
        grandTotal,
        advancePercent,
        advanceAmount,
        paidAmount: 0,
        status: 'DRAFT',
        bankDetails:
          data.bankDetails?.trim() ||
          `Payable in favour of ${company?.name || 'Company'} (NEFT / RTGS / UPI)`,
        termsAndConditions: data.termsAndConditions?.trim() || quotation?.termsAndConditions || null,
        notes: data.notes?.trim() || null,
        createdById: userId,
        items: { create: computedItems }
      },
      include: { items: true }
    });

    if (resolvedLeadId) {
      await prisma.leadActivity.create({
        data: {
          leadId: resolvedLeadId,
          activityType: 'PI_CREATED',
          newValue: created.piNumber,
          description: `Proforma Invoice ${created.piNumber} generated for ₹${grandTotal.toLocaleString('en-IN')} (${advancePercent}% Advance: ₹${advanceAmount.toLocaleString('en-IN')})`,
          performedById: userId,
          performedByName: userName
        }
      });
    }

    return serializePI(created);
  }

  static async getProformaInvoicePdf(piId: string, companyId: string, actor?: AuthenticatedUser) {
    const pi = await prisma.proformaInvoice.findFirst({
      where: { id: piId, companyId },
      include: { company: true, lead: true, items: true }
    });
    if (!pi) {
      const err: any = new Error('Proforma Invoice not found');
      err.statusCode = 404;
      throw err;
    }
    if (pi.lead) await CRMService.assertLeadAccess(pi.lead, actor);

    const buffer = await PdfService.generateDocument({
      docType: 'PROFORMA_INVOICE',
      title: 'PROFORMA INVOICE',
      documentNumber: pi.piNumber,
      documentDate: pi.piDate,
      validUntil: pi.dueDate || undefined,
      paymentTerms: `${Number(pi.advancePercent)}% Advance Payable`,
      customerPoNumber: pi.customerPoNumber || undefined,
      customerPoDate: pi.customerPoDate || undefined,
      advancePercent: Number(pi.advancePercent),
      advanceAmount: Number(pi.advanceAmount),
      paidAmount: Number(pi.paidAmount),
      bankDetails: pi.bankDetails || undefined,
      company: {
        name: pi.company.name,
        address: formatCompanyAddress(pi.company),
        gstin: pi.company.taxNumber || undefined,
        phone: pi.company.phone,
        email: pi.company.email
      },
      party: {
        type: 'CUSTOMER',
        name: pi.customerName,
        code: pi.lead?.leadNumber,
        address: pi.billingAddress || undefined,
        phone: pi.customerPhone || undefined,
        email: pi.customerEmail || undefined,
        gstin: pi.customerGstin || undefined
      },
      items: pi.items.map((it) => ({
        name: it.productName,
        code: it.productCode || undefined,
        hsn: it.hsnCode || undefined,
        quantity: Number(it.quantity),
        unit: it.unit,
        unitRate: Number(it.unitRate),
        taxPercent: Number(it.taxRate),
        taxAmount: Number(it.taxAmount),
        totalAmount: Number(it.totalAmount)
      })),
      subTotal: Number(pi.subTotal),
      discountAmount: Number(pi.discountAmount),
      taxAmount: Number(pi.taxAmount),
      grandTotal: Number(pi.grandTotal),
      terms: pi.termsAndConditions || undefined,
      notes: pi.notes || undefined
    });

    return { pi, buffer };
  }

  static async sendProformaInvoiceEmail(
    piId: string,
    companyId: string,
    userId: string,
    userName: string,
    data: { toEmail?: string; ccEmail?: string; subject?: string; message?: string },
    actor?: AuthenticatedUser
  ) {
    const { pi, buffer } = await this.getProformaInvoicePdf(piId, companyId, actor);
    const toEmail = (data.toEmail || pi.customerEmail || '').trim();
    if (!toEmail) {
      const err: any = new Error('Customer email address is required to send Proforma Invoice');
      err.statusCode = 400;
      throw err;
    }

    const subject = data.subject?.trim() || `Proforma Invoice ${pi.piNumber} from ${pi.company.name}`;
    const customMsg =
      data.message?.trim() ||
      `Dear ${pi.customerName},\n\nPlease find attached Proforma Invoice ${pi.piNumber} for ₹${Number(pi.grandTotal).toLocaleString('en-IN', { minimumFractionDigits: 2 })} (Advance Payable: ₹${Number(pi.advanceAmount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}).\n\nKindly arrange payment at the earliest so we can confirm and process your order.`;

    const htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; color: #1e293b; border: 1px solid #e2e8f0;">
        <div style="background: #1e40af; color: #ffffff; padding: 18px 24px;">
          <h2 style="margin: 0; font-size: 18px;">${pi.company.name}</h2>
          <p style="margin: 4px 0 0; font-size: 12px; opacity: 0.9;">Proforma Invoice: ${pi.piNumber}</p>
        </div>
        <div style="padding: 24px;">
          <p style="white-space: pre-line; font-size: 14px; line-height: 1.6; margin-top: 0;">${customMsg}</p>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 14px; margin: 18px 0; font-size: 13px;">
            <div><strong>PI Number:</strong> ${pi.piNumber}</div>
            ${pi.customerPoNumber ? `<div><strong>Customer PO:</strong> ${pi.customerPoNumber}</div>` : ''}
            <div><strong>Grand Total:</strong> ₹${Number(pi.grandTotal).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
            <div><strong>Advance Payable (${Number(pi.advancePercent)}%):</strong> ₹${Number(pi.advanceAmount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
          </div>
          <p style="font-size: 12px; color: #64748b; margin-bottom: 0;">Regards,<br/><strong>${userName}</strong><br/>${pi.company.name}</p>
        </div>
      </div>
    `;

    const mailResult = await EmailService.sendMail({
      companyId,
      toEmail,
      ccEmail: data.ccEmail,
      subject,
      htmlBody,
      textBody: customMsg,
      entityType: 'PROFORMA_INVOICE',
      entityId: pi.id,
      leadId: pi.leadId || undefined,
      sentById: userId,
      attachments: [
        {
          filename: `${pi.piNumber.replace(/\//g, '_')}.pdf`,
          content: buffer,
          contentType: 'application/pdf'
        }
      ]
    });

    const updatedPi = await prisma.proformaInvoice.update({
      where: { id: pi.id },
      data: {
        status: pi.status === 'DRAFT' ? 'SENT' : pi.status,
        sentAt: new Date(),
        sentToEmail: toEmail
      },
      include: { items: true }
    });

    if (pi.leadId) {
      await prisma.leadActivity.create({
        data: {
          leadId: pi.leadId,
          activityType: 'PI_EMAILED',
          newValue: toEmail,
          description: `Proforma Invoice ${pi.piNumber} emailed to ${toEmail} by ${userName}`,
          performedById: userId,
          performedByName: userName
        }
      });
    }

    return {
      proformaInvoice: serializePI(updatedPi),
      emailLog: mailResult.log
    };
  }

  static async recordProformaPayment(
    piId: string,
    companyId: string,
    userId: string,
    userName: string,
    data: { amount: number | string; remarks?: string },
    actor?: AuthenticatedUser
  ) {
    const amount = Number(data.amount || 0);
    if (amount <= 0) {
      const err: any = new Error('Payment amount must be greater than 0');
      err.statusCode = 400;
      throw err;
    }

    const pi = await prisma.proformaInvoice.findFirst({
      where: { id: piId, companyId },
      include: {
        lead: { select: { id: true, companyId: true, assignedToId: true, orderId: true } }
      }
    });
    if (!pi) {
      const err: any = new Error('Proforma Invoice not found');
      err.statusCode = 404;
      throw err;
    }
    if (pi.lead) await CRMService.assertLeadAccess(pi.lead, actor);

    const linkedOrderId = pi.salesOrderId || pi.lead?.orderId || null;
    const newPaid = Number((Number(pi.paidAmount || 0) + amount).toFixed(2));
    const grandTotal = Number(pi.grandTotal || 0);
    const nextStatus =
      pi.status === 'CONVERTED' || linkedOrderId
        ? 'CONVERTED'
        : newPaid >= grandTotal
        ? 'PAID'
        : 'PARTIAL_PAID';

    const updated = await prisma.proformaInvoice.update({
      where: { id: piId },
      data: {
        paidAmount: newPaid,
        status: nextStatus,
        ...(linkedOrderId && !pi.salesOrderId ? { salesOrderId: linkedOrderId } : {})
      },
      include: { items: true }
    });

    if (linkedOrderId) {
      await OrderService.recordPayment(
        linkedOrderId,
        companyId,
        {
          amount,
          paymentMode: 'PI_ADVANCE',
          referenceNumber: pi.piNumber,
          remarks: data.remarks || `Advance synced from Proforma Invoice ${pi.piNumber}`
        },
        userId,
        userName
      );
    }

    if (pi.leadId) {
      await prisma.leadActivity.create({
        data: {
          leadId: pi.leadId,
          activityType: 'PI_PAYMENT_RECORDED',
          newValue: String(amount),
          description: `Advance payment of ₹${amount.toLocaleString('en-IN')} recorded against ${pi.piNumber}${data.remarks ? ` (${data.remarks})` : ''}`,
          performedById: userId,
          performedByName: userName
        }
      });
    }

    return serializePI(updated);
  }

  // ==========================================
  // 6. CONVERT QUOTATION OR PI TO SALES ORDER
  // ==========================================

  static async convertToSalesOrder(
    companyId: string,
    userId: string,
    userName: string,
    params: {
      quotationId?: string;
      proformaInvoiceId?: string;
      deliveryDate?: string;
      paymentTerms?: string;
      specialInstructions?: string;
      customerPoNumber?: string;
    },
    actor?: AuthenticatedUser
  ) {
    let pi: any = null;
    let quotation: any = null;

    if (params.proformaInvoiceId) {
      pi = await prisma.proformaInvoice.findFirst({
        where: { id: params.proformaInvoiceId, companyId },
        include: { items: true, lead: true, quotation: { include: { items: true } }, customer: true }
      });
      if (!pi) {
        const err: any = new Error('Proforma Invoice not found');
        err.statusCode = 404;
        throw err;
      }
      quotation = pi.quotation;
    } else if (params.quotationId) {
      quotation = await prisma.quotation.findFirst({
        where: { id: params.quotationId, companyId },
        include: { items: true, lead: true, customer: true }
      });
      if (!quotation) {
        const err: any = new Error('Quotation not found');
        err.statusCode = 404;
        throw err;
      }
      pi = await prisma.proformaInvoice.findFirst({
        where: {
          companyId,
          quotationId: quotation.id,
          status: { notIn: ['CANCELLED'] }
        },
        include: { items: true, lead: true, quotation: { include: { items: true } }, customer: true },
        orderBy: [{ paidAmount: 'desc' }, { createdAt: 'desc' }]
      });
    } else {
      const err: any = new Error('quotationId or proformaInvoiceId is required');
      err.statusCode = 400;
      throw err;
    }

    const lead = pi?.lead || quotation?.lead;
    if (lead) {
      await CRMService.assertLeadAccess(lead, actor);
    }

    const sourceItems = pi?.items?.length ? pi.items : quotation?.items || [];
    const poNumber = params.customerPoNumber?.trim() || pi?.customerPoNumber || quotation?.customerPoNumber || null;
    const paidAdvance = pi ? Number(pi.paidAmount || 0) : 0;

    const order = await OrderService.createOrder(
      companyId,
      {
        leadId: lead?.id || undefined,
        quotationId: quotation?.id || undefined,
        customerId: lead?.customerId || pi?.customerId || quotation?.customerId || undefined,
        customerName: lead?.companyName || lead?.leadName || pi?.customerName || quotation?.customer?.name || 'Customer',
        contactPerson: lead?.contactPerson || lead?.leadName || quotation?.customer?.contactPerson,
        mobile: lead?.mobile || pi?.customerPhone || quotation?.customer?.phone || '0000000000',
        whatsapp: lead?.whatsapp || undefined,
        email: lead?.email || pi?.customerEmail || quotation?.customer?.email || undefined,
        billingAddress: pi?.billingAddress || lead?.address || undefined,
        shippingAddress: pi?.billingAddress || lead?.address || undefined,
        city: lead?.city || undefined,
        state: lead?.state || undefined,
        pincode: lead?.pincode || undefined,
        expectedDeliveryDate: params.deliveryDate || new Date(Date.now() + 14 * 86400000).toISOString(),
        paymentTerms: params.paymentTerms || quotation?.paymentTerms || 'NET_30',
        specialInstructions:
          params.specialInstructions ||
          (poNumber ? `Customer PO Ref: ${poNumber}` : undefined),
        advanceAmount: paidAdvance,
        advancePercentage: pi ? Number(pi.advancePercent || 0) : 0,
        overallDiscount: Number(pi?.discountAmount || quotation?.discountAmount || 0),
        items: sourceItems.map((it: any) => ({
          productCodeSnapshot: it.productCode || undefined,
          productNameSnapshot: it.productName,
          quantity: Number(it.quantity),
          unit: it.unit || 'KG',
          unitRate: Number(it.unitRate),
          discountPercent: Number(it.discountPercent || 0),
          taxRate: Number(it.taxRate !== undefined ? it.taxRate : 18)
        })),
        documents: poNumber
          ? [
              {
                documentType: 'PO',
                fileName: `Customer_PO_${poNumber}`,
                originalName: `Customer PO: ${poNumber}`,
                filePath: `/crm/po/${encodeURIComponent(poNumber)}`,
                fileType: 'application/pdf'
              }
            ]
          : undefined
      },
      userId,
      userName
    );

    if (pi) {
      await prisma.proformaInvoice.update({
        where: { id: pi.id },
        data: { status: 'CONVERTED', salesOrderId: order.id }
      });
    }
    if (lead?.id) {
      await prisma.proformaInvoice.updateMany({
        where: { companyId, leadId: lead.id, salesOrderId: null },
        data: { status: 'CONVERTED', salesOrderId: order.id }
      });
    }
    if (quotation) {
      await prisma.quotation.update({
        where: { id: quotation.id },
        data: { status: 'CONVERTED' }
      });
    }

    return order;
  }
}
