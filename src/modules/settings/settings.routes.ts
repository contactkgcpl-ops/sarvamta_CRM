import { Router, Response, NextFunction } from 'express';
import { AuthRequest, authenticateToken } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/rbac.middleware';
import { EmailService } from '../../services/email.service';

const router = Router();

router.get(
  '/email',
  authenticateToken,
  requirePermission('SETTINGS', 'VIEW'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const config = await EmailService.getEmailConfig(req.user!.companyId);
      return res.json({ success: true, data: config });
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  '/email',
  authenticateToken,
  requirePermission('SETTINGS', 'EDIT'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const updated = await EmailService.upsertEmailConfig(req.user!.companyId, req.body);
      return res.json({
        success: true,
        message: 'Email SMTP settings saved successfully',
        data: updated
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/email/test',
  authenticateToken,
  requirePermission('SETTINGS', 'EDIT'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const recipient = req.body.toEmail || req.user!.email;
      const result = await EmailService.sendTestEmail(
        req.user!.companyId,
        recipient,
        req.user!.id
      );
      return res.json({
        success: true,
        message: `Test email sent successfully to ${recipient}`,
        data: result
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
