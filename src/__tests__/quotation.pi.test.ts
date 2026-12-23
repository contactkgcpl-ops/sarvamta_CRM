import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from '../app';
import { prisma } from '../config/db';
import { env } from '../config/env';
import { getCurrentFinancialYear } from '../services/documentSequence.service';

let companyId = '';
let userId = '';
let roleId = '';
let token = '';
let leadId = '';
let customerId = '';
let quote1Id = '';
let quote2Id = '';
let quote2Token = '';
let piId = '';
let orderId = '';

describe('CRM Quotation, SMTP Email Settings, Dual Confirmation, Optional PO & PI Flow', () => {
  beforeAll(async () => {
    await prisma.company.deleteMany({ where: { name: { startsWith: 'Test Quotation Co ' } } });
    const suffix = Date.now();
    const company = await prisma.company.create({
      data: {
        name: `Test Quotation Co ${suffix}`,
        code: `TQ${String(suffix).slice(-6)}`,
        email: `company_${suffix}@example.com`,
        phone: '9999999999',
        address: '101 Test Industrial Estate',
        state: 'Gujarat',
        city: 'Ahmedabad',
        pincode: '380001'
      }
    });
    companyId = company.id;

    const role = await prisma.role.create({
      data: {
        companyId,
        name: 'SUPER_ADMIN',
        code: 'SUPER_ADMIN',
        description: 'Test Super Admin'
      }
    });
    roleId = role.id;

    const user = await prisma.user.create({
      data: {
        companyId,
        email: `testadmin_${suffix}@example.com`,
        passwordHash: 'not-used-jwt-signed',
        firstName: 'Test',
        lastName: 'Admin',
        isActive: true,
        userRoles: {
          create: { roleId }
        }
      }
    });
    userId = user.id;

    token = jwt.sign({ userId }, env.JWT_SECRET, { expiresIn: '1h' });

    const fy = getCurrentFinancialYear();
    const seqNum = 9000 + (suffix % 900);
    await prisma.documentSequence.createMany({
      data: [
        { companyId, documentType: 'LEAD', prefix: 'LD', nextNumber: seqNum, padding: 4, financialYear: fy },
        { companyId, documentType: 'QUOTATION', prefix: 'QTN', nextNumber: seqNum, padding: 4, financialYear: fy },
        { companyId, documentType: 'PROFORMA_INVOICE', prefix: 'PI', nextNumber: seqNum, padding: 4, financialYear: fy },
        { companyId, documentType: 'SALES_ORDER', prefix: 'SO', nextNumber: seqNum, padding: 4, financialYear: fy },
        { companyId, documentType: 'CUSTOMER', prefix: 'CUST', nextNumber: seqNum, padding: 4, financialYear: fy }
      ]
    });
  });

  afterAll(async () => {
    if (!companyId) return;
    await prisma.notification.deleteMany({ where: { companyId } });
    await prisma.emailLog.deleteMany({ where: { companyId } });
    await prisma.emailConfig.deleteMany({ where: { companyId } });
    await prisma.orderActivity.deleteMany({ where: { order: { companyId } } });
    await prisma.orderDocument.deleteMany({ where: { order: { companyId } } });
    await prisma.salesOrderItem.deleteMany({ where: { salesOrder: { companyId } } });
    await prisma.proformaInvoiceItem.deleteMany({ where: { proformaInvoice: { companyId } } });
    await prisma.proformaInvoice.deleteMany({ where: { companyId } });
    await prisma.salesOrder.deleteMany({ where: { companyId } });
    await prisma.quotationItem.deleteMany({ where: { quotation: { companyId } } });
    await prisma.quotation.deleteMany({ where: { companyId } });
    await prisma.leadActivity.deleteMany({ where: { lead: { companyId } } });
    await prisma.leadFollowUp.deleteMany({ where: { lead: { companyId } } });
    await prisma.lead.deleteMany({ where: { companyId } });
    await prisma.customer.deleteMany({ where: { companyId } });
    await prisma.documentSequence.deleteMany({ where: { companyId } });
    await prisma.userRole.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { companyId } });
    await prisma.role.deleteMany({ where: { companyId } });
    await prisma.company.deleteMany({ where: { id: companyId } });
  });

  it('1. Saves Gmail App Password and Custom Domain SMTP settings with password masking', async () => {
    const gmailRes = await request(app)
      .put('/api/v1/settings/email')
      .set('Authorization', `Bearer ${token}`)
      .send({
        providerType: 'GMAIL',
        fromName: 'Test Spices Sales',
        fromEmail: 'sales@gmail.com',
        smtpUser: 'sales@gmail.com',
        smtpPass: 'abcd efgh ijkl mnop',
        isActive: true
      });

    expect(gmailRes.status).toBe(200);
    expect(gmailRes.body.data.providerType).toBe('GMAIL');
    expect(gmailRes.body.data.hasPassword).toBe(true);
    expect(gmailRes.body.data.smtpPass).toBe('••••••••••••');

    const customRes = await request(app)
      .put('/api/v1/settings/email')
      .set('Authorization', `Bearer ${token}`)
      .send({
        providerType: 'CUSTOM_SMTP',
        fromName: 'Acme Corp',
        fromEmail: 'quotes@acmecorp.in',
        smtpHost: 'mail.acmecorp.in',
        smtpPort: 465,
        smtpSecure: true,
        smtpUser: 'quotes@acmecorp.in',
        smtpPass: 'supersecret123',
        isActive: true
      });

    expect(customRes.status).toBe(200);
    expect(customRes.body.data.providerType).toBe('CUSTOM_SMTP');
    expect(customRes.body.data.smtpHost).toBe('mail.acmecorp.in');
    expect(customRes.body.data.hasPassword).toBe(true);

    const getRes = await request(app)
      .get('/api/v1/settings/email')
      .set('Authorization', `Bearer ${token}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.smtpHost).toBe('mail.acmecorp.in');
  });

  it('2. Creates a Lead and generates free-text Quotation + Revision', async () => {
    const leadRes = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyName: 'Royal Masale Distributors',
        contactPerson: 'Suresh Patel',
        mobile: '9876543210',
        email: 'suresh@royalmasale.in',
        state: 'Gujarat',
        city: 'Rajkot',
        requirementDetails: 'Need 500 KG Red Chilli and 200 KG Turmeric Powder'
      });

    expect(leadRes.status).toBe(201);
    leadId = leadRes.body.data.id;

    const q1Res = await request(app)
      .post(`/api/v1/crm/leads/${leadId}/quotations`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        paymentTerms: '50% Advance, 50% Against Dispatch',
        deliveryTerms: 'Within 7 working days',
        items: [
          {
            productCode: 'RM-RCH',
            productName: 'Kashmiri Red Chilli Powder (25 KG Bag)',
            hsnCode: '0904',
            quantity: 500,
            unit: 'KG',
            unitRate: 320,
            taxRate: 5
          }
        ]
      });

    expect(q1Res.status).toBe(201);
    expect(q1Res.body.data.revisionNo).toBe(1);
    expect(q1Res.body.data.confirmationToken).toBeDefined();
    expect(Number(q1Res.body.data.totalAmount)).toBe(168000);
    quote1Id = q1Res.body.data.id;

    const q2Res = await request(app)
      .post(`/api/v1/crm/leads/${leadId}/quotations`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        parentQuotationId: quote1Id,
        paymentTerms: '30% Advance, 70% Against Dispatch',
        items: [
          {
            productCode: 'RM-RCH',
            productName: 'Kashmiri Red Chilli Powder (25 KG Bag)',
            hsnCode: '0904',
            quantity: 500,
            unit: 'KG',
            unitRate: 310,
            taxRate: 5
          }
        ]
      });

    expect(q2Res.status).toBe(201);
    expect(q2Res.body.data.revisionNo).toBe(2);
    quote2Id = q2Res.body.data.id;
    quote2Token = q2Res.body.data.confirmationToken;
  });

  it('3. Downloads Quotation PDF buffer', async () => {
    const pdfRes = await request(app)
      .get(`/api/v1/crm/quotations/${quote2Id}/pdf`)
      .set('Authorization', `Bearer ${token}`)
      .buffer(true);

    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.body.slice(0, 4).toString()).toBe('%PDF');
  });

  it('4. Confirms Quotation via Public Link AND tests Manual Confirm + Optional Customer PO', async () => {
    const publicGet = await request(app).get(`/api/v1/public/quotations/${quote2Token}`);
    expect(publicGet.status).toBe(200);
    expect(publicGet.body.data.quotationNumber).toBeDefined();

    const confirmRes = await request(app)
      .post(`/api/v1/public/quotations/${quote2Token}/respond`)
      .send({
        decision: 'CONFIRM',
        remarks: 'Rates approved by purchase head'
      });

    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.data.status).toBe('ACCEPTED');
    const dbQuote2 = await prisma.quotation.findUnique({ where: { id: quote2Id } });
    expect(dbQuote2?.confirmationType).toBe('EMAIL_LINK');

    // Attach optional Customer PO later
    const poRes = await request(app)
      .patch(`/api/v1/crm/quotations/${quote2Id}/po`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        customerPoNumber: 'PO/RMD/2026/088',
        customerPoDate: '2026-12-23'
      });

    expect(poRes.status).toBe(200);
    expect(poRes.body.data.customerPoNumber).toBe('PO/RMD/2026/088');

    // Manual confirm works on quote1 without PO
    const manualRes = await request(app)
      .post(`/api/v1/crm/quotations/${quote1Id}/confirm`)
      .set('Authorization', `Bearer ${token}`)
      .send({ remarks: 'Confirmed via phone' });

    expect(manualRes.status).toBe(200);
    expect(manualRes.body.data.status).toBe('ACCEPTED');
    expect(manualRes.body.data.confirmationType).toBe('MANUAL');
  });

  it('5. Creates PI from Quotation (with/without PO), downloads PI PDF, records payment, and converts to Sales Order', async () => {
    // Create PI without requiring PO (using quote1 which has no PO)
    const piNoPoRes = await request(app)
      .post('/api/v1/crm/proforma-invoices')
      .set('Authorization', `Bearer ${token}`)
      .send({
        quotationId: quote1Id,
        advancePercent: 30,
        bankDetails: 'HDFC Bank - A/C 1234567890'
      });
    expect(piNoPoRes.status).toBe(201);
    expect(piNoPoRes.body.data.customerPoNumber).toBeNull();

    // Create PI for quote2 (with PO)
    const piRes = await request(app)
      .post('/api/v1/crm/proforma-invoices')
      .set('Authorization', `Bearer ${token}`)
      .send({
        quotationId: quote2Id,
        advancePercent: 50,
        bankDetails: 'HDFC Bank - A/C 1234567890'
      });

    expect(piRes.status).toBe(201);
    expect(piRes.body.data.piNumber).toMatch(/^PI\//);
    expect(piRes.body.data.customerPoNumber).toBe('PO/RMD/2026/088');
    expect(Number(piRes.body.data.advanceAmount)).toBe(81375);
    piId = piRes.body.data.id;

    // PI PDF
    const piPdfRes = await request(app)
      .get(`/api/v1/crm/proforma-invoices/${piId}/pdf`)
      .set('Authorization', `Bearer ${token}`)
      .buffer(true);
    expect(piPdfRes.status).toBe(200);
    expect(piPdfRes.headers['content-type']).toContain('application/pdf');
    expect(piPdfRes.body.slice(0, 4).toString()).toBe('%PDF');

    // Record Advance Payment
    const payRes = await request(app)
      .patch(`/api/v1/crm/proforma-invoices/${piId}/payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 81375 });
    expect(payRes.status).toBe(200);
    expect(payRes.body.data.status).toBe('PARTIAL_PAID');

    // Convert PI to Sales Order
    const convertRes = await request(app)
      .post(`/api/v1/crm/proforma-invoices/${piId}/convert-to-order`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

    expect(convertRes.status).toBe(201);
    expect(convertRes.body.data.orderNumber).toBeDefined();
    expect(convertRes.body.data.quotationId).toBe(quote2Id);
    expect(Number(convertRes.body.data.paidAmount)).toBe(81375);
    expect(Number(convertRes.body.data.remainingAmount)).toBe(81375);
    expect(convertRes.body.data.paymentStatus).toBe('PARTIALLY_PAID');
    orderId = convertRes.body.data.id;
    customerId = convertRes.body.data.customerId;

    // Recording balance on PI post-conversion syncs to linked Sales Order too
    const postPayRes = await request(app)
      .patch(`/api/v1/crm/proforma-invoices/${piId}/payment`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 81375 });
    expect(postPayRes.status).toBe(200);
    const updatedOrder = await prisma.salesOrder.findUnique({ where: { id: orderId } });
    expect(Number(updatedOrder?.paidAmount)).toBe(162750);
    expect(Number(updatedOrder?.remainingAmount)).toBe(0);
    expect(updatedOrder?.paymentStatus).toBe('PAID');

    // Verify Lead is now CONVERTED
    const leadCheck = await prisma.lead.findUnique({ where: { id: leadId } });
    expect(leadCheck?.status).toBe('CONVERTED');
    expect(leadCheck?.customerId).toBe(customerId);
    expect(orderId).toBeDefined();
  });
});
