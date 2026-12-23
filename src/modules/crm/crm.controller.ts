import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { CRMService } from './crm.service';
import { logActivity } from '../../services/audit.service';

export class CRMController {
  // ==========================================
  // LEADS
  // ==========================================

  static async getLeads(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await CRMService.getLeads(req.user!.companyId, req.query, req.user);
      return res.json({ success: true, data: result.leads, ...result });
    } catch (err) {
      next(err);
    }
  }

  static async getLeadMetrics(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const metrics = await CRMService.getLeadMetrics(req.user!.companyId, req.user);
      return res.json({ success: true, data: metrics });
    } catch (err) {
      next(err);
    }
  }

  static async getAssignees(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const assignees = await CRMService.getAssignees(req.user!.companyId);
      return res.json({ success: true, data: assignees });
    } catch (err) {
      next(err);
    }
  }

  static async checkDuplicateLead(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { mobile, email, excludeId } = req.query;
      const result = await CRMService.checkDuplicateLead(req.user!.companyId, {
        mobile: mobile as string,
        email: email as string,
        excludeId: excludeId as string
      });
      return res.json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  }

  static async getLeadById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const lead = await CRMService.getLeadById(req.params.id, req.user!.companyId, req.user);
      return res.json({ success: true, data: lead });
    } catch (err) {
      next(err);
    }
  }

  static async createLead(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const ignoreDuplicateWarning = req.body.ignoreDuplicateWarning === true;

      const lead = await CRMService.createLead(
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        ignoreDuplicateWarning
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'CREATE_LEAD',
        entityId: lead.id,
        entityType: 'Lead'
      });

      return res.status(201).json({
        success: true,
        message: 'Lead created successfully',
        data: lead
      });
    } catch (err: any) {
      if (err.isDuplicate) {
        return res.status(409).json({
          success: false,
          warning: 'DUPLICATE_LEAD',
          message: err.message,
          duplicates: err.duplicates
        });
      }
      next(err);
    }
  }

  static async updateLead(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const lead = await CRMService.updateLead(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'UPDATE_LEAD',
        entityId: lead.id,
        entityType: 'Lead'
      });

      return res.json({ success: true, message: 'Lead updated successfully', data: lead });
    } catch (err) {
      next(err);
    }
  }

  static async updateLeadStatus(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const lead = await CRMService.updateLeadStatus(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'UPDATE_LEAD_STATUS',
        entityId: lead.id,
        entityType: 'Lead'
      });

      return res.json({
        success: true,
        message: `Lead status updated to ${lead.status}`,
        data: lead
      });
    } catch (err) {
      next(err);
    }
  }

  static async reopenLead(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const lead = await CRMService.reopenLead(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'REOPEN_LEAD',
        entityId: lead.id,
        entityType: 'Lead'
      });

      return res.json({
        success: true,
        message: 'Lead reopened successfully',
        data: lead
      });
    } catch (err) {
      next(err);
    }
  }

  static async addLeadNote(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const note = await CRMService.addLeadNote(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body.note,
        req.user
      );

      return res.status(201).json({
        success: true,
        message: 'Note added to lead',
        data: note
      });
    } catch (err) {
      next(err);
    }
  }

  static async convertLead(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const result = await CRMService.convertLeadToOrder(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body,
        req.user
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'CONVERT_LEAD_TO_ORDER',
        entityId: req.params.id,
        entityType: 'Lead'
      });

      return res.json({
        success: true,
        message: result.message,
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async exportLeadsExcel(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const buffer = await CRMService.exportLeadsToExcel(req.user!.companyId, req.query, req.user);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="leads_export.xlsx"');
      return res.send(buffer);
    } catch (err) {
      next(err);
    }
  }

  // ==========================================
  // FOLLOW-UPS
  // ==========================================

  static async getFollowUps(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await CRMService.getFollowUps(req.user!.companyId, req.query);
      return res.json({ success: true, data: result.followUps, ...result });
    } catch (err) {
      next(err);
    }
  }

  static async getFollowUpById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const followUp = await CRMService.getFollowUpById(req.params.id, req.user!.companyId);
      return res.json({ success: true, data: followUp });
    } catch (err) {
      next(err);
    }
  }

  static async createFollowUp(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const followUp = await CRMService.createFollowUp(
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'SCHEDULE_FOLLOW_UP',
        entityId: followUp.id,
        entityType: 'LeadFollowUp'
      });

      return res.status(201).json({
        success: true,
        message: 'Follow-up scheduled successfully',
        data: followUp
      });
    } catch (err) {
      next(err);
    }
  }

  static async completeFollowUp(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const result = await CRMService.completeFollowUp(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'COMPLETE_FOLLOW_UP',
        entityId: req.params.id,
        entityType: 'LeadFollowUp'
      });

      return res.json({
        success: true,
        message: 'Follow-up marked as completed',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async rescheduleFollowUp(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const followUp = await CRMService.rescheduleFollowUp(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'RESCHEDULE_FOLLOW_UP',
        entityId: req.params.id,
        entityType: 'LeadFollowUp'
      });

      return res.json({
        success: true,
        message: 'Follow-up rescheduled successfully',
        data: followUp
      });
    } catch (err) {
      next(err);
    }
  }

  static async cancelFollowUp(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userName = `${req.user!.firstName} ${req.user!.lastName}`;
      const followUp = await CRMService.cancelFollowUp(
        req.params.id,
        req.user!.companyId,
        req.user!.id,
        userName,
        req.body.cancelReason
      );

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'CRM',
        action: 'CANCEL_FOLLOW_UP',
        entityId: req.params.id,
        entityType: 'LeadFollowUp'
      });

      return res.json({
        success: true,
        message: 'Follow-up cancelled',
        data: followUp
      });
    } catch (err) {
      next(err);
    }
  }

  // ==========================================
  // CUSTOMERS & QUOTATIONS
  // ==========================================

  static async getCustomers(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const customers = await CRMService.getCustomers(req.user!.companyId, req.query);
      return res.json({ success: true, data: customers });
    } catch (err) {
      next(err);
    }
  }

  static async createCustomer(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const customer = await CRMService.createCustomer(req.user!.companyId, req.body);
      return res.status(201).json({ success: true, message: 'Customer registered', data: customer });
    } catch (err) {
      next(err);
    }
  }

  static async getCustomerById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const customer = await CRMService.getCustomerById(req.params.id);
      return res.json({ success: true, data: customer });
    } catch (err) {
      next(err);
    }
  }

  static async getQuotations(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const quotations = await CRMService.getQuotations(req.user!.companyId);
      return res.json({ success: true, data: quotations });
    } catch (err) {
      next(err);
    }
  }

  static async createQuotation(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const quotation = await CRMService.createQuotation(req.user!.companyId, req.user!.id, req.body);
      return res.status(201).json({ success: true, message: 'Quotation created', data: quotation });
    } catch (err) {
      next(err);
    }
  }

  static async updateQuotationStatus(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const quotation = await CRMService.updateQuotationStatus(req.params.id, req.body.status);
      return res.json({ success: true, message: `Quotation status updated`, data: quotation });
    } catch (err) {
      next(err);
    }
  }
}
