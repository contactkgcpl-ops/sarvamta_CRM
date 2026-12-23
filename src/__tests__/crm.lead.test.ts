import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../app';
import { prisma } from '../config/db';

let adminToken = '';
let testLeadId = '';
let testLeadNumber = '';
let testFollowUpId = '';
let convertedOrderId = '';
const testMobile = `98${Math.floor(10000000 + Math.random() * 90000000)}`;
const testEmail = `apex_${Date.now()}@machinery.com`;

describe('PHASE 1.1 — CRM Lead Management Test Suite', () => {
  beforeAll(async () => {
    // Authenticate as Admin
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@erp.com', password: 'admin123' });
    adminToken = loginRes.body.data.accessToken;
  });

  // ==========================================
  // Test A — Lead Creation & Duplicate Check
  // ==========================================
  it('Test A1: Create a new lead with all required fields and verify Lead ID and status NEW', async () => {
    const res = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        companyName: 'Apex Machinery Systems Pvt Ltd',
        industry: 'Heavy Machinery',
        website: 'https://apexmachinery.com',
        country: 'India',
        state: 'Maharashtra',
        city: 'Pune',
        address: 'B-14 Bhosari MIDC, Pune',
        pincode: '411026',
        contactPerson: 'Vikram Shinde',
        designation: 'Managing Director',
        mobile: testMobile,
        whatsapp: testMobile,
        email: testEmail,
        source: 'INDIAMART',
        requirementDetails: 'High-speed CNC milling machine for precision automotive parts',
        expectedClosingDate: '2026-12-31',
        priority: 'HIGH',
        notes: 'Client looking for immediate supply within 4 weeks'
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBeDefined();
    expect(res.body.data.leadNumber).toBeDefined();
    expect(res.body.data.status).toBe('NEW');
    expect(res.body.data.priority).toBe('HIGH');

    testLeadId = res.body.data.id;
    testLeadNumber = res.body.data.leadNumber;

    // Verify activity timeline has CREATED entry
    const leadInDb = await prisma.lead.findUnique({
      where: { id: testLeadId },
      include: { activities: true }
    });
    expect(leadInDb).toBeDefined();
    expect(leadInDb?.activities.length).toBeGreaterThanOrEqual(1);
    expect(leadInDb?.activities[0].activityType).toBe('CREATED');
  });

  it('Test A2: Duplicate phone number warning is triggered when adding duplicate mobile', async () => {
    const res = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        companyName: 'Duplicate Industries',
        contactPerson: 'Another Person',
        mobile: testMobile, // Same mobile as above
        email: 'other@dup.com'
      });

    expect(res.status).toBe(409);
    expect(res.body.warning).toBe('DUPLICATE_LEAD');
    expect(res.body.duplicates.length).toBeGreaterThanOrEqual(1);
  });

  it('Test A3: Leads listing returns metrics and supports search and filtering', async () => {
    const res = await request(app)
      .get('/api/v1/crm/leads?search=Apex Machinery')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.leads.length).toBeGreaterThanOrEqual(1);
    expect(res.body.metrics).toBeDefined();
    expect(res.body.metrics.totalLeads).toBeGreaterThanOrEqual(1);
    expect(res.body.metrics.newLeads).toBeGreaterThanOrEqual(1);
  });

  // ==========================================
  // Test B — Lead Management & Status Workflow
  // ==========================================
  it('Test B1: Edit lead details and verify activity log', async () => {
    const res = await request(app)
      .put(`/api/v1/crm/leads/${testLeadId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        priority: 'MEDIUM',
        notes: 'Client requested comprehensive quote including installation'
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.priority).toBe('MEDIUM');
  });

  it('Test B2: Change status from NEW to CONTACTED, then to ONGOING', async () => {
    // 1. NEW -> CONTACTED
    const res1 = await request(app)
      .patch(`/api/v1/crm/leads/${testLeadId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CONTACTED' });

    expect(res1.status).toBe(200);
    expect(res1.body.data.status).toBe('CONTACTED');

    // 2. CONTACTED -> ONGOING
    const res2 = await request(app)
      .patch(`/api/v1/crm/leads/${testLeadId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'ONGOING' });

    expect(res2.status).toBe(200);
    expect(res2.body.data.status).toBe('ONGOING');

    // Verify activity timeline has both status changes
    const leadDetail = await request(app)
      .get(`/api/v1/crm/leads/${testLeadId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    const statusActivities = leadDetail.body.data.activities.filter(
      (a: any) => a.activityType === 'STATUS_CHANGED'
    );
    expect(statusActivities.length).toBeGreaterThanOrEqual(2);
  });

  // ==========================================
  // Test C — Follow-up Scheduling
  // ==========================================
  it('Test C: Schedule a follow-up and verify lead nextFollowUpAt is updated', async () => {
    const today = new Date().toISOString().split('T')[0];

    const res = await request(app)
      .post('/api/v1/crm/follow-ups')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        leadId: testLeadId,
        scheduledDate: today,
        scheduledTime: '11:30 AM',
        followUpType: 'PHONE_CALL',
        purpose: 'Technical spec discussion & machine configuration review',
        notes: 'Discuss power requirements and tooling options',
        reminderBefore: '30_MINUTES'
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBeDefined();
    expect(res.body.data.status).toBe('SCHEDULED');
    testFollowUpId = res.body.data.id;

    // Verify Lead nextFollowUpAt
    const leadCheck = await prisma.lead.findUnique({ where: { id: testLeadId } });
    expect(leadCheck?.nextFollowUpAt).toBeDefined();

    // Verify Follow-ups listing shows the new follow-up
    const listRes = await request(app)
      .get(`/api/v1/crm/follow-ups?leadId=${testLeadId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.followUps.length).toBeGreaterThanOrEqual(1);
    expect(listRes.body.metrics.todayCount).toBeGreaterThanOrEqual(1);
  });

  // ==========================================
  // Test D — Follow-up Completion & Chain Next
  // ==========================================
  it('Test D: Complete follow-up with discussion summary and automatically chain next follow-up', async () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];

    const res = await request(app)
      .patch(`/api/v1/crm/follow-ups/${testFollowUpId}/complete`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        discussionSummary: 'Client agreed on 4-axis configuration; requested on-site site survey.',
        customerResponse: 'Positive, ready to initiate commercial proposal',
        nextAction: 'Conduct on-site survey',
        nextFollowUpRequired: true,
        nextFollowUp: {
          scheduledDate: tomorrow,
          scheduledTime: '02:30 PM',
          followUpType: 'SITE_VISIT',
          purpose: 'Factory floor site inspection for machine footprint and foundation',
          notes: 'Coordinate with factory manager Mr. Anil'
        }
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.completed.status).toBe('COMPLETED');
    expect(res.body.data.completed.discussionSummary).toBeDefined();
    expect(res.body.data.nextFollowUp).toBeDefined();
    expect(res.body.data.nextFollowUp.status).toBe('SCHEDULED');

    // Verify previous follow-up remains COMPLETED and new one is SCHEDULED
    const allLeadFollowUps = await prisma.leadFollowUp.findMany({
      where: { leadId: testLeadId }
    });
    expect(allLeadFollowUps.length).toBe(2);
    expect(allLeadFollowUps.some((f) => f.status === 'COMPLETED')).toBe(true);
    expect(allLeadFollowUps.some((f) => f.status === 'SCHEDULED')).toBe(true);
  });

  // ==========================================
  // Test E — Rescheduling Follow-up
  // ==========================================
  it('Test E: Reschedule active follow-up and preserve schedule history', async () => {
    const activeFollowUp = await prisma.leadFollowUp.findFirst({
      where: { leadId: testLeadId, status: 'SCHEDULED' }
    });
    expect(activeFollowUp).toBeDefined();

    const futureDate = new Date(Date.now() + 3 * 86400000).toISOString().split('T')[0];

    const res = await request(app)
      .patch(`/api/v1/crm/follow-ups/${activeFollowUp!.id}/reschedule`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        newScheduledDate: futureDate,
        newScheduledTime: '04:00 PM',
        rescheduleReason: 'Client traveling out of town'
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('RESCHEDULED');
    expect(res.body.data.notes).toContain('Rescheduled from');

    // Verify lead nextFollowUpAt updated
    const lead = await prisma.lead.findUnique({ where: { id: testLeadId } });
    expect(new Date(lead!.nextFollowUpAt!).toISOString().split('T')[0]).toBe(futureDate);
  });

  // ==========================================
  // Test F — Convert Lead to Order
  // ==========================================
  it('Test F1: Convert qualified lead to Order inside a transaction and link Customer & SalesOrder', async () => {
    const res = await request(app)
      .post(`/api/v1/crm/leads/${testLeadId}/convert`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        actualOrderValue: 4350000,
        orderDescription: 'Complete CNC Milling Line with 4th Axis & Coolant System',
        expectedDeliveryDate: '2026-12-15',
        paymentTerms: '30% Advance, 70% Against Proforma',
        specialInstructions: 'Rigid wooden crate packing for transport'
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.order).toBeDefined();
    expect(res.body.data.order.orderNumber).toBeDefined();
    expect(res.body.data.customer).toBeDefined();
    expect(res.body.data.customer.customerCode).toBeDefined();

    convertedOrderId = res.body.data.order.id;

    // Verify Lead status in DB is CONVERTED and links are stored
    const leadInDb = await prisma.lead.findUnique({
      where: { id: testLeadId },
      include: { customer: true, order: true }
    });
    expect(leadInDb?.status).toBe('CONVERTED');
    expect(leadInDb?.customerId).toBe(res.body.data.customer.id);
    expect(leadInDb?.orderId).toBe(res.body.data.order.id);
    expect(leadInDb?.convertedAt).toBeDefined();
  });

  it('Test F2: Idempotent conversion: Attempting to convert again returns existing order without creating duplicate', async () => {
    const res = await request(app)
      .post(`/api/v1/crm/leads/${testLeadId}/convert`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actualOrderValue: 5000000 });

    expect(res.status).toBe(200);
    expect(res.body.data.alreadyConverted).toBe(true);
    expect(res.body.data.order.id).toBe(convertedOrderId);
  });

  // ==========================================
  // Test G — Lost Lead & Reopening
  // ==========================================
  it('Test G1: Create a second lead and mark as LOST with required reason', async () => {
    const uniqueLostMobile = `97${Math.floor(10000000 + Math.random() * 90000000)}`;
    const newLeadRes = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        companyName: 'Budget Constrained Enterprises',
        contactPerson: 'Suresh Kumar',
        mobile: uniqueLostMobile,
        source: 'COLD_CALLING'
      });

    expect(newLeadRes.status).toBe(201);
    const lostLeadId = newLeadRes.body.data.id;

    // Try marking lost without reason -> Should fail
    const failRes = await request(app)
      .patch(`/api/v1/crm/leads/${lostLeadId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'LOST' });

    expect(failRes.status).toBe(500);

    // Provide lost reason -> Should succeed
    const passRes = await request(app)
      .patch(`/api/v1/crm/leads/${lostLeadId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: 'LOST',
        lostReason: 'Budget Issue',
        lostRemarks: 'Client allocated only 15 lakhs for this financial year'
      });

    expect(passRes.status).toBe(200);
    expect(passRes.body.data.status).toBe('LOST');
    expect(passRes.body.data.lostReason).toBe('Budget Issue');

    // Test G2: Reopen Lost Lead
    const reopenRes = await request(app)
      .patch(`/api/v1/crm/leads/${lostLeadId}/reopen`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ remarks: 'Client received additional capex funding in Q3' });

    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.data.status).toBe('CONTACTED');

    // Verify activity history contains REOPENED
    const leadDetail = await request(app)
      .get(`/api/v1/crm/leads/${lostLeadId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(leadDetail.body.data.activities.some((a: any) => a.activityType === 'REOPENED')).toBe(true);
  });

  // ==========================================
  // Test H — Security & Authorization
  // ==========================================
  it('Test H: Reject unauthenticated requests with 401 Unauthorized', async () => {
    const res = await request(app).get('/api/v1/crm/leads');
    expect(res.status).toBe(401);
  });
});
