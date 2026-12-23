import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { QuotationPIService } from './quotation-pi.service';

export class QuotationPIController {
  static async getLeadQuotations(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await QuotationPIService.getLeadQuotations(
        req.user!.companyId,
        req.params.leadId,
        req.user
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async createLeadQuotation(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const quotation = await QuotationPIService.createQuotation(
        req.user!.companyId,
        req.params.leadId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );
      return res.status(201).json({
        success: true,
        message: `Quotation ${quotation.quotationNumber} created`,
        data: quotation
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateQuotation(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const quotation = await QuotationPIService.updateQuotation(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );
      return res.json({
        success: true,
        message: `Quotation ${quotation.quotationNumber} updated`,
        data: quotation
      });
    } catch (err) {
      next(err);
    }
  }

  static async downloadQuotationPdf(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { quotation, buffer } = await QuotationPIService.getQuotationPdf(
        req.params.id,
        req.user!.companyId,
        req.user
      );
      const safeName = quotation.quotationNumber.replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}.pdf"`);
      return res.send(buffer);
    } catch (err) {
      next(err);
    }
  }

  static async sendQuotationEmail(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const origin = req.headers.origin as string | undefined;
      const result = await QuotationPIService.sendQuotationEmail(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        { ...req.body, frontendOrigin: req.body.frontendOrigin || origin },
        req.user
      );
      return res.json({
        success: true,
        message: `Quotation emailed to ${result.quotation.sentToEmail}`,
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async confirmQuotationManual(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const quotation = await QuotationPIService.confirmQuotationManual(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );
      return res.json({
        success: true,
        message: `Quotation ${quotation.quotationNumber} confirmed`,
        data: quotation
      });
    } catch (err) {
      next(err);
    }
  }

  static async attachCustomerPo(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const quotation = await QuotationPIService.attachCustomerPo(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );
      return res.json({
        success: true,
        message: 'Customer PO attached to quotation',
        data: quotation
      });
    } catch (err) {
      next(err);
    }
  }

  static async convertQuotationToOrder(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const order = await QuotationPIService.convertToSalesOrder(
        req.user!.companyId,
        req.user!.id,
        userName,
        { ...req.body, quotationId: req.params.id },
        req.user
      );
      return res.status(201).json({
        success: true,
        message: `Sales Order ${order.orderNumber} created from quotation`,
        data: order
      });
    } catch (err) {
      next(err);
    }
  }

  // PROFORMA INVOICES
  static async getLeadProformaInvoices(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const pis = await QuotationPIService.getLeadProformaInvoices(
        req.user!.companyId,
        req.params.leadId,
        req.user
      );
      return res.json({ success: true, data: pis });
    } catch (err) {
      next(err);
    }
  }

  static async createProformaInvoice(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const pi = await QuotationPIService.createProformaInvoice(
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );
      return res.status(201).json({
        success: true,
        message: `Proforma Invoice ${pi.piNumber} generated`,
        data: pi
      });
    } catch (err) {
      next(err);
    }
  }

  static async downloadProformaInvoicePdf(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { pi, buffer } = await QuotationPIService.getProformaInvoicePdf(
        req.params.id,
        req.user!.companyId,
        req.user
      );
      const safeName = pi.piNumber.replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}.pdf"`);
      return res.send(buffer);
    } catch (err) {
      next(err);
    }
  }

  static async sendProformaInvoiceEmail(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const result = await QuotationPIService.sendProformaInvoiceEmail(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );
      return res.json({
        success: true,
        message: `Proforma Invoice emailed to ${result.proformaInvoice.sentToEmail}`,
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async recordProformaPayment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const pi = await QuotationPIService.recordProformaPayment(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );
      return res.json({
        success: true,
        message: 'Payment recorded on Proforma Invoice',
        data: pi
      });
    } catch (err) {
      next(err);
    }
  }

  static async convertProformaToOrder(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
      const order = await QuotationPIService.convertToSalesOrder(
        req.user!.companyId,
        req.user!.id,
        userName,
        { ...req.body, proformaInvoiceId: req.params.id },
        req.user
      );
      return res.status(201).json({
        success: true,
        message: `Sales Order ${order.orderNumber} created from Proforma Invoice`,
        data: order
      });
    } catch (err) {
      next(err);
    }
  }
}
