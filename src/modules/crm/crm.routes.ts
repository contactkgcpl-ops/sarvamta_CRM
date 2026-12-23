import { Router } from 'express';
import { CRMController } from './crm.controller';
import { QuotationPIController } from './quotation-pi.controller';
import { authenticateToken } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/rbac.middleware';

const router = Router();

// ==========================================
// LEADS ROUTES
// ==========================================
router.get('/assignees', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getAssignees);
router.get('/leads/metrics', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getLeadMetrics);
router.get('/leads/check-duplicate', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.checkDuplicateLead);
router.get('/leads/export/excel', authenticateToken, requirePermission('CRM', 'EXPORT'), CRMController.exportLeadsExcel);
router.get('/leads', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getLeads);
router.post('/leads', authenticateToken, requirePermission('CRM', 'CREATE'), CRMController.createLead);
router.get('/leads/:id', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getLeadById);
router.put('/leads/:id', authenticateToken, requirePermission('CRM', 'EDIT'), CRMController.updateLead);
router.patch('/leads/:id/status', authenticateToken, requirePermission('CRM', 'EDIT'), CRMController.updateLeadStatus);
router.patch('/leads/:id/reopen', authenticateToken, requirePermission('CRM', 'EDIT'), CRMController.reopenLead);
router.post('/leads/:id/notes', authenticateToken, requirePermission('CRM', 'EDIT'), CRMController.addLeadNote);
router.post('/leads/:id/convert', authenticateToken, requirePermission('CRM', 'EDIT'), CRMController.convertLead);

// ==========================================
// FOLLOW-UPS ROUTES
// ==========================================
router.get('/follow-ups', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getFollowUps);
router.get('/follow-ups/:id', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getFollowUpById);
router.post('/follow-ups', authenticateToken, requirePermission('CRM', 'CREATE'), CRMController.createFollowUp);
router.patch('/follow-ups/:id/complete', authenticateToken, requirePermission('CRM', 'EDIT'), CRMController.completeFollowUp);
router.patch('/follow-ups/:id/reschedule', authenticateToken, requirePermission('CRM', 'EDIT'), CRMController.rescheduleFollowUp);
router.patch('/follow-ups/:id/cancel', authenticateToken, requirePermission('CRM', 'EDIT'), CRMController.cancelFollowUp);

// ==========================================
// CUSTOMERS & QUOTATIONS
// ==========================================
router.get('/customers', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getCustomers);
router.post('/customers', authenticateToken, requirePermission('CRM', 'CREATE'), CRMController.createCustomer);
router.get('/customers/:id', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getCustomerById);

router.get('/quotations', authenticateToken, requirePermission('CRM', 'VIEW'), CRMController.getQuotations);
router.post('/quotations', authenticateToken, requirePermission('CRM', 'CREATE'), CRMController.createQuotation);
router.put('/quotations/:id/status', authenticateToken, requirePermission('CRM', 'APPROVE'), CRMController.updateQuotationStatus);

// Lead-scoped Quotations, Email Confirmation, Optional Customer PO & Proforma Invoices (PI)
router.get('/leads/:leadId/quotations', authenticateToken, requirePermission('CRM', 'VIEW'), QuotationPIController.getLeadQuotations);
router.post('/leads/:leadId/quotations', authenticateToken, requirePermission('CRM', 'CREATE'), QuotationPIController.createLeadQuotation);
router.put('/quotations/:id', authenticateToken, requirePermission('CRM', 'EDIT'), QuotationPIController.updateQuotation);
router.get('/quotations/:id/pdf', authenticateToken, requirePermission('CRM', 'VIEW'), QuotationPIController.downloadQuotationPdf);
router.post('/quotations/:id/send-email', authenticateToken, requirePermission('CRM', 'EDIT'), QuotationPIController.sendQuotationEmail);
router.post('/quotations/:id/confirm', authenticateToken, requirePermission('CRM', 'EDIT'), QuotationPIController.confirmQuotationManual);
router.patch('/quotations/:id/po', authenticateToken, requirePermission('CRM', 'EDIT'), QuotationPIController.attachCustomerPo);
router.post('/quotations/:id/convert-to-order', authenticateToken, requirePermission('CRM', 'EDIT'), QuotationPIController.convertQuotationToOrder);

router.get('/leads/:leadId/proforma-invoices', authenticateToken, requirePermission('CRM', 'VIEW'), QuotationPIController.getLeadProformaInvoices);
router.post('/proforma-invoices', authenticateToken, requirePermission('CRM', 'CREATE'), QuotationPIController.createProformaInvoice);
router.get('/proforma-invoices/:id/pdf', authenticateToken, requirePermission('CRM', 'VIEW'), QuotationPIController.downloadProformaInvoicePdf);
router.post('/proforma-invoices/:id/send-email', authenticateToken, requirePermission('CRM', 'EDIT'), QuotationPIController.sendProformaInvoiceEmail);
router.patch('/proforma-invoices/:id/payment', authenticateToken, requirePermission('CRM', 'EDIT'), QuotationPIController.recordProformaPayment);
router.post('/proforma-invoices/:id/convert-to-order', authenticateToken, requirePermission('CRM', 'EDIT'), QuotationPIController.convertProformaToOrder);

export default router;
