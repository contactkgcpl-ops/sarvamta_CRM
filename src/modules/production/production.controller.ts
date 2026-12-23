import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { ProductionService } from './production.service';
import { logActivity } from '../../services/audit.service';

export class ProductionController {
  // BOM
  static async getBOMs(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const boms = await ProductionService.getBOMs(req.user!.companyId);
      return res.json({ success: true, data: boms });
    } catch (err) { next(err); }
  }

  static async createBOM(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const bom = await ProductionService.createBOM(req.user!.companyId, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'PRODUCTION',
        action: 'CREATE_BOM',
        entityId: bom.id,
        entityType: 'BOM'
      });
      return res.status(201).json({ success: true, message: 'BOM recipe created', data: bom });
    } catch (err) { next(err); }
  }

  // Orders
  static async getOrders(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const orders = await ProductionService.getOrders(req.user!.companyId);
      return res.json({ success: true, data: orders });
    } catch (err) { next(err); }
  }

  static async createOrder(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const order = await ProductionService.createOrder(req.user!.companyId, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'PRODUCTION',
        action: 'CREATE_PRODUCTION_ORDER',
        entityId: order.id,
        entityType: 'ProductionOrder'
      });
      return res.status(201).json({ success: true, message: 'Production order planned', data: order });
    } catch (err) { next(err); }
  }

  static async checkOrderMRP(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const mrp = await ProductionService.checkOrderMRP(req.params.id);
      return res.json({ success: true, data: mrp });
    } catch (err) { next(err); }
  }

  // Material Issue
  static async issueMaterials(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const issue = await ProductionService.issueMaterials(req.user!.companyId, req.user!.id, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'PRODUCTION',
        action: 'MATERIAL_ISSUE',
        entityId: issue.id,
        entityType: 'MaterialIssue'
      });
      return res.status(201).json({
        success: true,
        message: 'Raw materials successfully issued and deducted from stock batches',
        data: issue
      });
    } catch (err) { next(err); }
  }

  // Completion & Finished Goods Receipt
  static async completeProduction(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await ProductionService.completeProduction(req.user!.companyId, req.user!.id, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'PRODUCTION',
        action: 'COMPLETE_PRODUCTION',
        entityId: result.order.id,
        entityType: 'ProductionOrder'
      });
      return res.json({
        success: true,
        message: `Production completed: Finished goods batch ${result.batchNumber} added to inventory with batch costing`,
        data: result
      });
    } catch (err) { next(err); }
  }
}

