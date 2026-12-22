import { prisma } from '../../config/db';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { getVisibleUserIds } from '../../services/hierarchy.service';

export class CommonService {
  static async globalSearch(companyId: string, q: string, actor?: AuthenticatedUser) {
    if (!q || q.trim().length < 2) return { results: [] };
    const query = q.trim();

    const visibleUserIds = actor ? await getVisibleUserIds(actor) : null;
    const taskScopeWhere: any =
      visibleUserIds !== null
        ? { OR: [{ assignedToId: { in: visibleUserIds } }, { createdById: { in: visibleUserIds } }] }
        : {};

    const [customers, suppliers, items, leads, salesOrders, purchaseOrders, invoices, tasks] = await Promise.all([
      prisma.customer.findMany({
        where: {
          companyId,
          OR: [
            { name: { contains: query } },
            { customerCode: { contains: query } },
            { phone: { contains: query } }
          ]
        },
        take: 5,
        select: { id: true, name: true, customerCode: true, phone: true }
      }),
      prisma.supplier.findMany({
        where: {
          companyId,
          OR: [
            { name: { contains: query } },
            { supplierCode: { contains: query } }
          ]
        },
        take: 5,
        select: { id: true, name: true, supplierCode: true }
      }),
      prisma.item.findMany({
        where: {
          companyId,
          OR: [
            { name: { contains: query } },
            { itemCode: { contains: query } },
            { barcode: { contains: query } }
          ]
        },
        take: 5,
        select: { id: true, name: true, itemCode: true, unit: true, sellingPrice: true }
      }),
      prisma.lead.findMany({
        where: {
          companyId,
          OR: [
            { leadName: { contains: query } },
            { companyName: { contains: query } },
            { mobile: { contains: query } }
          ]
        },
        take: 5,
        select: { id: true, leadName: true, companyName: true, status: true }
      }),
      prisma.salesOrder.findMany({
        where: {
          companyId,
          orderNumber: { contains: query }
        },
        take: 5,
        select: { id: true, orderNumber: true, grandTotal: true, status: true }
      }),
      prisma.purchaseOrder.findMany({
        where: {
          companyId,
          poNumber: { contains: query }
        },
        take: 5,
        select: { id: true, poNumber: true, grandTotal: true, status: true }
      }),
      prisma.salesInvoice.findMany({
        where: {
          companyId,
          invoiceNumber: { contains: query }
        },
        take: 5,
        select: { id: true, invoiceNumber: true, grandTotal: true, paymentStatus: true }
      }),
      prisma.task.findMany({
        where: {
          AND: [
            { companyId },
            ...(Object.keys(taskScopeWhere).length > 0 ? [taskScopeWhere] : []),
            {
              OR: [
                { taskNumber: { contains: query } },
                { title: { contains: query } },
                { description: { contains: query } }
              ]
            }
          ]
        },
        take: 5,
        select: { id: true, taskNumber: true, title: true, status: true, priority: true }
      })
    ]);

    return {
      customers: customers.map(c => ({ type: 'Customer', title: c.name, subtitle: c.customerCode, id: c.id, link: `/crm/customers` })),
      suppliers: suppliers.map(s => ({ type: 'Supplier', title: s.name, subtitle: s.supplierCode, id: s.id, link: `/purchase/suppliers` })),
      items: items.map(i => ({ type: 'Item / SKU', title: i.name, subtitle: `${i.itemCode} (${i.unit})`, id: i.id, link: `/inventory/items` })),
      leads: leads.map(l => ({ type: 'Lead', title: l.leadName, subtitle: `${l.companyName || ''} - ${l.status}`, id: l.id, link: `/crm/leads` })),
      salesOrders: salesOrders.map(so => ({ type: 'Sales Order', title: so.orderNumber, subtitle: `Total: ₹${Number(so.grandTotal).toLocaleString()} (${so.status})`, id: so.id, link: `/sales/orders` })),
      purchaseOrders: purchaseOrders.map(po => ({ type: 'Purchase Order', title: po.poNumber, subtitle: `Total: ₹${Number(po.grandTotal).toLocaleString()} (${po.status})`, id: po.id, link: `/purchase/orders` })),
      invoices: invoices.map(inv => ({ type: 'Invoice', title: inv.invoiceNumber, subtitle: `Total: ₹${Number(inv.grandTotal).toLocaleString()} (${inv.paymentStatus})`, id: inv.id, link: `/sales/invoices` })),
      tasks: tasks.map(t => ({ type: 'Task', title: t.title, subtitle: `${t.taskNumber} (${t.status} • ${t.priority})`, id: t.id, link: `/tasks/${t.id}` }))
    };
  }

  static async getNotifications(companyId: string, userId: string) {
    return prisma.notification.findMany({
      where: { companyId, userId },
      orderBy: { createdAt: 'desc' },
      take: 20
    });
  }

  static async markNotificationRead(id: string) {
    return prisma.notification.update({
      where: { id },
      data: { isRead: true }
    });
  }
}

