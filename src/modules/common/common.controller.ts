import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { CommonService } from './common.service';

export class CommonController {
  static async search(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const results = await CommonService.globalSearch(req.user!.companyId, req.query.q as string, req.user);
      return res.json({ success: true, data: results });
    } catch (err) { next(err); }
  }

  static async getNotifications(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const list = await CommonService.getNotifications(req.user!.companyId, req.user!.id);
      return res.json({ success: true, data: list });
    } catch (err) { next(err); }
  }

  static async markNotificationRead(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const updated = await CommonService.markNotificationRead(req.params.id);
      return res.json({ success: true, data: updated });
    } catch (err) { next(err); }
  }
}

