import { Router, Request, Response, NextFunction } from 'express';
import { QuotationPIService } from './quotation-pi.service';

const router = Router();

router.get('/:token', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await QuotationPIService.getPublicQuotationByToken(req.params.token);
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/:token/respond', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const decision = req.body.decision === 'REVISION_REQUESTED' ? 'REVISION_REQUESTED' : 'CONFIRM';
    const data = await QuotationPIService.respondPublicQuotationByToken(req.params.token, {
      decision,
      remarks: req.body.remarks,
      customerPoNumber: req.body.customerPoNumber,
      customerPoDate: req.body.customerPoDate
    });
    return res.json({
      success: true,
      message:
        decision === 'CONFIRM'
          ? `Quotation ${data.quotationNumber} confirmed successfully!`
          : `Revision request recorded for ${data.quotationNumber}.`,
      data
    });
  } catch (err) {
    next(err);
  }
});

export default router;
