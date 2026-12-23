import { prisma } from '../../config/db';

export class ProfitLossService {
  // Helper to parse global date ranges
  static parseDateRange(rangeKey?: string, customStart?: string, customEnd?: string) {
    const now = new Date();
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    let startDate = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0); // Default this month
    let endDate = endOfToday;

    const r = (rangeKey || 'THIS_MONTH').toUpperCase();

    if (r === 'TODAY') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    } else if (r === 'YESTERDAY') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
      endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
    } else if (r === 'THIS_WEEK') {
      const day = now.getDay();
      const diff = now.getDate() - day + (day === 0 ? -6 : 1);
      startDate = new Date(now.getFullYear(), now.getMonth(), diff, 0, 0, 0, 0);
    } else if (r === 'THIS_MONTH') {
      startDate = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    } else if (r === 'LAST_MONTH') {
      startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
      endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    } else if (r === 'LAST_3_MONTHS') {
      startDate = new Date(now.getFullYear(), now.getMonth() - 3, 1, 0, 0, 0, 0);
    } else if (r === 'THIS_QUARTER') {
      const qMonth = Math.floor(now.getMonth() / 3) * 3;
      startDate = new Date(now.getFullYear(), qMonth, 1, 0, 0, 0, 0);
    } else if (r === 'THIS_FINANCIAL_YEAR') {
      // Indian FY starts April 1st
      const startYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
      startDate = new Date(startYear, 3, 1, 0, 0, 0, 0);
    } else if (r === 'LAST_FINANCIAL_YEAR') {
      const startYear = now.getMonth() >= 3 ? now.getFullYear() - 1 : now.getFullYear() - 2;
      startDate = new Date(startYear, 3, 1, 0, 0, 0, 0);
      endDate = new Date(startYear + 1, 2, 31, 23, 59, 59, 999);
    } else if (r === 'ALL_TIME' || r === 'ALL') {
      startDate = new Date(2000, 0, 1, 0, 0, 0, 0);
    } else if (r === 'CUSTOM' && customStart && customEnd) {
      startDate = new Date(customStart);
      startDate.setHours(0, 0, 0, 0);
      endDate = new Date(customEnd);
      endDate.setHours(23, 59, 59, 999);
    }

    return { startDate, endDate, rangeKey: r };
  }

  // ==========================================
  // BUSINESS OPERATIONS & SALES ANALYTICS
  // ==========================================
  static async getBusinessProfitLoss(
    companyId: string,
    query: {
      dateRange?: string;
      startDate?: string;
      endDate?: string;
      customerId?: string;
      productId?: string;
      supplierId?: string;
    }
  ) {
    const { startDate, endDate, rangeKey } = this.parseDateRange(
      query.dateRange,
      query.startDate,
      query.endDate
    );

    // 1. Fetch Active Sales Orders in Date Range (excluding CANCELLED / REJECTED)
    const salesOrderWhere: any = {
      companyId,
      status: { notIn: ['CANCELLED', 'REJECTED'] },
      orderDate: { gte: startDate, lte: endDate }
    };
    if (query.customerId) salesOrderWhere.customerId = query.customerId;

    const [salesOrders, leadsInRange, staffUsers] = await Promise.all([
      prisma.salesOrder.findMany({
        where: salesOrderWhere,
        include: {
          customer: { select: { id: true, name: true } },
          lead: {
            select: {
              id: true,
              assignedById: true,
              assignedToId: true,
              createdById: true
            }
          },
          items: {
            include: {
              item: {
                select: {
                  id: true,
                  name: true,
                  itemCode: true,
                  unit: true
                }
              }
            }
          }
        }
      }),
      prisma.lead.findMany({
        where: {
          companyId,
          createdAt: { gte: startDate, lte: endDate }
        },
        select: {
          id: true,
          status: true,
          assignedById: true,
          assignedToId: true,
          orderId: true
        }
      }),
      prisma.user.findMany({
        where: { companyId, isActive: true },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true
        },
        orderBy: { firstName: 'asc' }
      })
    ]);

    // 2. Fetch Purchase Orders in Date Range (excluding CANCELLED)
    const poWhere: any = {
      companyId,
      status: { not: 'CANCELLED' },
      poDate: { gte: startDate, lte: endDate }
    };
    if (query.supplierId) poWhere.supplierId = query.supplierId;

    const purchaseOrders = await prisma.purchaseOrder.findMany({
      where: poWhere,
      select: {
        id: true,
        poDate: true,
        grandTotal: true,
        taxableAmount: true
      }
    });

    // 3. Fetch Approved GRNs in Date Range (Received Purchase Value)
    const grns = await prisma.gRN.findMany({
      where: {
        companyId,
        status: 'APPROVED',
        grnDate: { gte: startDate, lte: endDate }
      },
      include: { items: true }
    });

    const receivedPurchaseValue = grns.reduce((sum, g) => {
      return (
        sum +
        g.items.reduce((s: number, it: any) => s + Number(it.acceptedQuantity) * Number(it.unitRate || 0), 0)
      );
    }, 0);

    // 4. Fetch Other Operating Expenses in Date Range
    const expenses = await prisma.expense.findMany({
      where: {
        companyId,
        expenseDate: { gte: startDate, lte: endDate }
      },
      include: { category: true }
    });

    const totalOtherExpenses = expenses.reduce((sum, exp) => sum + Number(exp.totalAmount || exp.amount || 0), 0);

    // 5. Total Sales, Order Confirmation & Payment Status Aggregations
    const CONFIRMED_STATUSES = new Set([
      'CONFIRMED',
      'APPROVED',
      'IN_PROGRESS',
      'MATERIAL_PENDING',
      'PARTIALLY_DISPATCHED',
      'PARTIALLY_COMPLETED',
      'DISPATCHED',
      'DELIVERED',
      'COMPLETED'
    ]);

    let totalSales = 0;
    let totalNetSales = 0;
    let orderPaidAmount = 0;
    let orderPendingAmount = 0;

    let confirmedOrdersCount = 0;
    let confirmedOrdersTotal = 0;
    let confirmedPaidAmount = 0;
    let confirmedPendingAmount = 0;

    let pendingApprovalCount = 0;
    let pendingApprovalTotal = 0;

    // Product-wise sales aggregation (no costing/profit)
    const productSalesMap = new Map<
      string,
      {
        productId: string;
        productName: string;
        productCode: string;
        unit: string;
        soldQuantity: number;
        salesValue: number;
        orderIds: Set<string>;
      }
    >();

    // Staff-wise Assign By & Assign To aggregation
    const staffMap = new Map<
      string,
      {
        userId: string;
        staffName: string;
        email: string;
        assignedByInquiries: number;
        assignedBySalesAmount: number;
        assignedToInquiries: number;
        assignedToConvertedCount: number;
        assignedToSalesAmount: number;
        assignedToPaidAmount: number;
        assignedToPendingAmount: number;
      }
    >();

    const ensureStaff = (userId: string, name?: string, email?: string) => {
      if (!staffMap.has(userId)) {
        staffMap.set(userId, {
          userId,
          staffName: name || 'Unknown Staff',
          email: email || '',
          assignedByInquiries: 0,
          assignedBySalesAmount: 0,
          assignedToInquiries: 0,
          assignedToConvertedCount: 0,
          assignedToSalesAmount: 0,
          assignedToPaidAmount: 0,
          assignedToPendingAmount: 0
        });
      }
      return staffMap.get(userId)!;
    };

    staffUsers.forEach((u) => {
      ensureStaff(u.id, `${u.firstName} ${u.lastName}`.trim(), u.email);
    });

    salesOrders.forEach((order) => {
      const grand = Number(order.grandTotal || 0);
      const net = Number(order.taxableAmount || order.grandTotal || 0);
      const paid = Number(order.paidAmount || 0);
      const remaining = Math.max(0, Number((grand - paid).toFixed(2)));

      totalSales += grand;
      totalNetSales += net;
      orderPaidAmount += paid;
      orderPendingAmount += remaining;

      if (CONFIRMED_STATUSES.has(order.status)) {
        confirmedOrdersCount += 1;
        confirmedOrdersTotal += grand;
        confirmedPaidAmount += paid;
        confirmedPendingAmount += remaining;
      } else {
        pendingApprovalCount += 1;
        pendingApprovalTotal += grand;
      }

      // Product-wise sales items
      order.items.forEach((item) => {
        const qty = Number(item.quantity || 0);
        const grossItemSales = Number(item.totalAmount || 0);
        const pName = (item.productNameSnapshot || item.item?.name || 'General Product').trim();
        const pCode = (item.productCodeSnapshot || item.item?.itemCode || 'ITEM').trim();
        const pUnit = item.unit || item.item?.unit || 'KG';
        const pKey = item.itemId || `${pCode}::${pName.toLowerCase()}`;

        const existing = productSalesMap.get(pKey) || {
          productId: pKey,
          productName: pName,
          productCode: pCode,
          unit: pUnit,
          soldQuantity: 0,
          salesValue: 0,
          orderIds: new Set<string>()
        };

        existing.soldQuantity += qty;
        existing.salesValue += grossItemSales;
        existing.orderIds.add(order.id);
        productSalesMap.set(pKey, existing);
      });

      // Staff Assign By sales amount (from Lead.assignedById)
      const assignById = order.lead?.assignedById;
      if (assignById) {
        const s = ensureStaff(assignById);
        s.assignedBySalesAmount += grand;
      }

      // Staff Assign To sales amount (from Order.assignedToId or Lead.assignedToId)
      const assignToId = order.assignedToId || order.lead?.assignedToId;
      if (assignToId) {
        const s = ensureStaff(assignToId);
        s.assignedToSalesAmount += grand;
        s.assignedToPaidAmount += paid;
        s.assignedToPendingAmount += remaining;
      }
    });

    // Lead Inquiry counts per staff & overall
    let convertedInquiries = 0;
    let lostInquiries = 0;
    let activeInquiries = 0;

    leadsInRange.forEach((ld) => {
      if (ld.status === 'CONVERTED') convertedInquiries += 1;
      else if (ld.status === 'LOST') lostInquiries += 1;
      else activeInquiries += 1;

      if (ld.assignedById) {
        const s = ensureStaff(ld.assignedById);
        s.assignedByInquiries += 1;
      }
      if (ld.assignedToId) {
        const s = ensureStaff(ld.assignedToId);
        s.assignedToInquiries += 1;
        if (ld.status === 'CONVERTED') {
          s.assignedToConvertedCount += 1;
        }
      }
    });

    const totalPurchase = purchaseOrders.reduce((sum, po) => sum + Number(po.grandTotal || 0), 0);

    // 6. Expense Breakdown
    const expenseCatMap = new Map<string, number>();
    expenses.forEach((exp) => {
      const cName = exp.category?.name || 'General Operations';
      expenseCatMap.set(cName, (expenseCatMap.get(cName) || 0) + Number(exp.totalAmount || exp.amount || 0));
    });

    const expenseBreakdown = Array.from(expenseCatMap.entries())
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);

    // 7. Product-wise Sales List (sorted highest sales first)
    const productSales = Array.from(productSalesMap.values())
      .map((p) => ({
        productId: p.productId,
        productName: p.productName,
        productCode: p.productCode,
        unit: p.unit,
        soldQuantity: Number(p.soldQuantity.toFixed(3)),
        salesValue: Number(p.salesValue.toFixed(2)),
        orderCount: p.orderIds.size
      }))
      .sort((a, b) => b.salesValue - a.salesValue);

    // 8. Staff-wise Performance List
    const staffPerformance = Array.from(staffMap.values())
      .filter(
        (s) =>
          s.assignedByInquiries > 0 ||
          s.assignedBySalesAmount > 0 ||
          s.assignedToInquiries > 0 ||
          s.assignedToSalesAmount > 0
      )
      .sort(
        (a, b) =>
          b.assignedToSalesAmount +
          b.assignedBySalesAmount -
          (a.assignedToSalesAmount + a.assignedBySalesAmount) ||
          b.assignedToInquiries - a.assignedToInquiries
      );

    // 9. Monthly Trend Aggregations (Last 6 Months: Sales vs Purchase vs Expenses)
    const monthsBack = 6;
    const nowRef = new Date();
    const monthlyDataMap = new Map<
      string,
      { month: string; sales: number; purchase: number; expenses: number }
    >();

    for (let i = monthsBack - 1; i >= 0; i--) {
      const d = new Date(nowRef.getFullYear(), nowRef.getMonth() - i, 1);
      const key = d.toLocaleString('default', { month: 'short', year: '2-digit' });
      monthlyDataMap.set(key, { month: key, sales: 0, purchase: 0, expenses: 0 });
    }

    salesOrders.forEach((o) => {
      const key = new Date(o.orderDate).toLocaleString('default', { month: 'short', year: '2-digit' });
      if (monthlyDataMap.has(key)) {
        monthlyDataMap.get(key)!.sales += Number(o.grandTotal || 0);
      }
    });

    purchaseOrders.forEach((po) => {
      const key = new Date(po.poDate).toLocaleString('default', { month: 'short', year: '2-digit' });
      if (monthlyDataMap.has(key)) {
        monthlyDataMap.get(key)!.purchase += Number(po.grandTotal || 0);
      }
    });

    expenses.forEach((e) => {
      const key = new Date(e.expenseDate).toLocaleString('default', { month: 'short', year: '2-digit' });
      if (monthlyDataMap.has(key)) {
        monthlyDataMap.get(key)!.expenses += Number(e.totalAmount || e.amount || 0);
      }
    });

    const monthlyPerformance = Array.from(monthlyDataMap.values());

    // 10. Current Inventory Valuation & Stock Health
    const stockBatches = await prisma.stockBatch.findMany({
      where: { companyId, isDepleted: false },
      select: { quantity: true, costPerUnit: true }
    });

    const currentStockQty = stockBatches.reduce((s, b) => s + Number(b.quantity || 0), 0);
    const currentStockValuation = stockBatches.reduce(
      (s, b) => s + Number(b.quantity || 0) * Number(b.costPerUnit || 0),
      0
    );

    const allItems = await prisma.item.findMany({
      where: { companyId, isActive: true },
      include: { batches: { where: { isDepleted: false }, select: { quantity: true } } }
    });

    let lowStockCount = 0;
    let outOfStockCount = 0;
    allItems.forEach((it) => {
      const q = it.batches.reduce((s, b) => s + Number(b.quantity || 0), 0);
      if (q === 0) outOfStockCount += 1;
      else if (q <= Number(it.minStockLevel || 10)) lowStockCount += 1;
    });

    // 11. Clean Operational Summary Table (no COGS/profit)
    const summaryTable = [
      {
        particulars: 'Total Sales (Active Orders)',
        amount: totalSales,
        detail: `${salesOrders.length} Orders (Net Excl. GST: ₹${totalNetSales.toLocaleString('en-IN', { maximumFractionDigits: 2 })})`,
        drilldownUrl: '/orders'
      },
      {
        particulars: 'Confirmed Orders — Total Value',
        amount: confirmedOrdersTotal,
        detail: `${confirmedOrdersCount} Confirmed Orders (${pendingApprovalCount} Pending Approval: ₹${pendingApprovalTotal.toLocaleString('en-IN', { maximumFractionDigits: 2 })})`,
        drilldownUrl: '/orders'
      },
      {
        particulars: 'Confirmed Orders — Amount Received',
        amount: confirmedPaidAmount,
        detail: `Overall Order Collection Received: ₹${orderPaidAmount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`,
        drilldownUrl: '/orders'
      },
      {
        particulars: 'Confirmed Orders — Pending Amount',
        amount: confirmedPendingAmount,
        detail: `Overall Order Balance Pending: ₹${orderPendingAmount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`,
        drilldownUrl: '/orders'
      },
      {
        particulars: 'Total Purchase (PO Value)',
        amount: totalPurchase,
        detail: `${purchaseOrders.length} Purchase Orders (GRN Received: ₹${receivedPurchaseValue.toLocaleString('en-IN', { maximumFractionDigits: 2 })})`,
        drilldownUrl: '/purchase'
      },
      {
        particulars: 'Other Expenses',
        amount: totalOtherExpenses,
        detail: `${expenses.length} Expense Entries recorded`,
        drilldownUrl: '/expenses'
      },
      {
        particulars: 'Inventory Stock Value',
        amount: currentStockValuation,
        detail: `${currentStockQty.toLocaleString('en-IN')} Units in Stock (${lowStockCount} Low / ${outOfStockCount} Out of Stock)`,
        drilldownUrl: '/inventory'
      }
    ];

    return {
      dateRange: {
        key: rangeKey,
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString()
      },
      kpi: {
        totalSales,
        totalNetSales,
        totalOrdersCount: salesOrders.length,
        orderPaidAmount,
        orderPendingAmount,
        confirmedOrdersCount,
        confirmedOrdersTotal,
        confirmedPaidAmount,
        confirmedPendingAmount,
        pendingApprovalCount,
        pendingApprovalTotal,
        totalInquiries: leadsInRange.length,
        convertedInquiries,
        activeInquiries,
        lostInquiries,
        totalPurchase,
        totalPurchaseCount: purchaseOrders.length,
        receivedPurchaseValue,
        otherExpenses: totalOtherExpenses,
        expensesCount: expenses.length,
        inventoryValue: currentStockValuation,
        inventoryQty: currentStockQty
      },
      graphs: {
        monthlySalesVsPurchase: monthlyPerformance,
        expenseBreakdown,
        productSales,
        staffPerformance,
        inventoryValuation: {
          currentStockQty,
          currentStockValuation,
          lowStockCount,
          outOfStockCount
        }
      },
      summaryTable
    };
  }
}
