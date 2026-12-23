import { Router } from 'express';
import authRoutes from '../modules/auth/auth.routes';
import dashboardRoutes from '../modules/dashboard/dashboard.routes';
import crmRoutes from '../modules/crm/crm.routes';
import salesRoutes from '../modules/sales/sales.routes';
import purchaseRoutes from '../modules/purchase/purchase.routes';
import inventoryRoutes from '../modules/inventory/inventory.routes';
import productionRoutes from '../modules/production/production.routes';
import dispatchRoutes from '../modules/dispatch/dispatch.routes';
import financeRoutes from '../modules/finance/finance.routes';
import hrRoutes from '../modules/hr/hr.routes';
import reportsRoutes from '../modules/reports/reports.routes';
import commonRoutes from '../modules/common/common.routes';
import orderRoutes from '../modules/orders/order.routes';
import expenseRoutes from '../modules/expenses/expense.routes';
import taskRoutes from '../modules/tasks/task.routes';
import sessionRoutes from '../modules/sessions/session.routes';
import settingsRoutes from '../modules/settings/settings.routes';
import publicQuotationRoutes from '../modules/crm/public-quotation.routes';

const router = Router();

export const apiModules: Array<{ prefix: string; tag: string; router: Router }> = [
  { prefix: '/auth', tag: 'Auth & Setup', router: authRoutes },
  { prefix: '/dashboard', tag: 'Dashboard', router: dashboardRoutes },
  { prefix: '/crm', tag: 'CRM & Leads', router: crmRoutes },
  { prefix: '/orders', tag: 'Orders', router: orderRoutes },
  { prefix: '/sales', tag: 'Sales & Invoices', router: salesRoutes },
  { prefix: '/purchase', tag: 'Purchase', router: purchaseRoutes },
  { prefix: '/purchases', tag: 'Purchase (Alias)', router: purchaseRoutes },
  { prefix: '/vendors', tag: 'Vendors (Purchase Alias)', router: purchaseRoutes },
  { prefix: '/inventory', tag: 'Inventory & Batches', router: inventoryRoutes },
  { prefix: '/expenses', tag: 'Expenses', router: expenseRoutes },
  { prefix: '/production', tag: 'Production', router: productionRoutes },
  { prefix: '/dispatch', tag: 'Dispatch', router: dispatchRoutes },
  { prefix: '/finance', tag: 'Finance', router: financeRoutes },
  { prefix: '/hr', tag: 'HR', router: hrRoutes },
  { prefix: '/reports', tag: 'Reports', router: reportsRoutes },
  { prefix: '/common', tag: 'Common (Search & Notifications)', router: commonRoutes },
  { prefix: '/tasks', tag: 'Tasks & Sub-User Hierarchy', router: taskRoutes },
  { prefix: '/sessions', tag: 'Login/Logout & Calendar Attendance', router: sessionRoutes },
  { prefix: '/settings', tag: 'System & Email SMTP Settings', router: settingsRoutes },
  { prefix: '/public/quotations', tag: 'Public Quotation Confirmation', router: publicQuotationRoutes }
];

for (const mod of apiModules) {
  router.use(mod.prefix, mod.router);
}

export default router;

