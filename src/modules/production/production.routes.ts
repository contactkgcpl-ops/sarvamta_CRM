import { Router } from 'express';
import { ProductionController } from './production.controller';
import { authenticateToken } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/rbac.middleware';

const router = Router();

// BOM
router.get('/bom', authenticateToken, requirePermission('PRODUCTION', 'VIEW'), ProductionController.getBOMs);
router.post('/bom', authenticateToken, requirePermission('PRODUCTION', 'CREATE'), ProductionController.createBOM);

// Orders
router.get('/orders', authenticateToken, requirePermission('PRODUCTION', 'VIEW'), ProductionController.getOrders);
router.post('/orders', authenticateToken, requirePermission('PRODUCTION', 'CREATE'), ProductionController.createOrder);
router.get('/orders/:id/mrp', authenticateToken, requirePermission('PRODUCTION', 'VIEW'), ProductionController.checkOrderMRP);

// Execution
router.post('/material-issue', authenticateToken, requirePermission('PRODUCTION', 'APPROVE'), ProductionController.issueMaterials);
router.post('/complete', authenticateToken, requirePermission('PRODUCTION', 'APPROVE'), ProductionController.completeProduction);

export default router;

