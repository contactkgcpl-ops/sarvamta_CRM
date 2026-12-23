import { prisma } from '../../config/db';
import ExcelJS from 'exceljs';

export interface AnalyticsFilterQuery {
  startDate?: string;
  endDate?: string;
  customerId?: string;
  productId?: string;
  status?: string;
  assignedToId?: string;
  timeframe?: '6m' | '12m' | 'fy' | 'custom';
  limit?: number | string;
}

export class OrderAnalyticsService {
  /**
   * Helper to normalize date boundaries
   */
  private static parseDates(startDate?: string, endDate?: string) {
    let start: Date | undefined;
    let end: Date | undefined;

    if (startDate) {
      start = new Date(startDate);
      start.setHours(0, 0, 0, 0);
    }
    if (endDate) {
      end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
    }

    return { start, end };
  }

  /**
   * Calculate previous equivalent period for comparison
   */
  private static getPreviousPeriod(start?: Date, end?: Date) {
    if (!start && !end) {
      // Default comparison: previous 30 days vs 30-60 days ago
      const now = new Date();
      now.setHours(23, 59, 59, 999);
      const curStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      curStart.setHours(0, 0, 0, 0);

      const prevEnd = new Date(curStart.getTime() - 1);
      const prevStart = new Date(prevEnd.getTime() - 30 * 24 * 60 * 60 * 1000);
      prevStart.setHours(0, 0, 0, 0);

      return {
        curStart,
        curEnd: now,
        prevStart,
        prevEnd
      };
    }

    const curStart = start || new Date(0);
    const curEnd = end || new Date();
    const duration = curEnd.getTime() - curStart.getTime();

    const prevEnd = new Date(curStart.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - duration);

    return { curStart, curEnd, prevStart, prevEnd };
  }

  /**
   * Build base Prisma where condition for sales orders
   */
  private static buildWhere(companyId: string, filter: AnalyticsFilterQuery, customDate?: { gte?: Date; lte?: Date }) {
    const where: any = { companyId };

    if (customDate) {
      where.orderDate = customDate;
    } else if (filter.startDate || filter.endDate) {
      const { start, end } = this.parseDates(filter.startDate, filter.endDate);
      where.orderDate = {};
      if (start) where.orderDate.gte = start;
      if (end) where.orderDate.lte = end;
    }

    if (filter.customerId && filter.customerId !== 'ALL') {
      where.customerId = filter.customerId;
    }

    if (filter.assignedToId && filter.assignedToId !== 'ALL') {
      if (filter.assignedToId === 'UNASSIGNED') {
        where.assignedToId = null;
      } else {
        where.assignedToId = filter.assignedToId;
      }
    }

    if (filter.status && filter.status !== 'ALL') {
      where.status = filter.status;
    }

    if (filter.productId && filter.productId !== 'ALL') {
      where.items = {
        some: {
          itemId: filter.productId
        }
      };
    }

    return where;
  }

  // =========================================================================
  // 1. KPI SUMMARY & PERIOD COMPARISON
  // =========================================================================
  static async getSummary(companyId: string, query: AnalyticsFilterQuery) {
    const { start, end } = this.parseDates(query.startDate, query.endDate);
    const { curStart, curEnd, prevStart, prevEnd } = this.getPreviousPeriod(start, end);

    const curWhere = this.buildWhere(companyId, query, { gte: curStart, lte: curEnd });
    const prevWhere = this.buildWhere(companyId, query, { gte: prevStart, lte: prevEnd });

    // Fetch Current Period Metrics
    const [
      curTotalOrders,
      curNewOrders,
      curPendingOrders,
      curInProgressOrders,
      curCompletedOrders,
      curCancelledOrders,
      curValueAggregate,
      curPaidAggregate,
      // Fetch Previous Period Metrics
      prevTotalOrders,
      prevNewOrders,
      prevPendingOrders,
      prevInProgressOrders,
      prevCompletedOrders,
      prevCancelledOrders,
      prevValueAggregate
    ] = await Promise.all([
      // Current Period
      prisma.salesOrder.count({ where: curWhere }),
      prisma.salesOrder.count({ where: { ...curWhere, status: 'NEW' } }),
      prisma.salesOrder.count({
        where: { ...curWhere, status: { in: ['PENDING_APPROVAL', 'PENDING', 'ON_HOLD'] } }
      }),
      prisma.salesOrder.count({
        where: { ...curWhere, status: { in: ['IN_PROGRESS', 'PARTIALLY_COMPLETED', 'APPROVED'] } }
      }),
      prisma.salesOrder.count({ where: { ...curWhere, status: 'COMPLETED' } }),
      prisma.salesOrder.count({ where: { ...curWhere, status: 'CANCELLED' } }),
      prisma.salesOrder.aggregate({
        where: { ...curWhere, status: { not: 'CANCELLED' } },
        _sum: { grandTotal: true },
        _count: { id: true }
      }),
      prisma.salesOrder.aggregate({
        where: { ...curWhere, status: { not: 'CANCELLED' } },
        _sum: { paidAmount: true, remainingAmount: true }
      }),
      // Previous Period
      prisma.salesOrder.count({ where: prevWhere }),
      prisma.salesOrder.count({ where: { ...prevWhere, status: 'NEW' } }),
      prisma.salesOrder.count({
        where: { ...prevWhere, status: { in: ['PENDING_APPROVAL', 'PENDING', 'ON_HOLD'] } }
      }),
      prisma.salesOrder.count({
        where: { ...prevWhere, status: { in: ['IN_PROGRESS', 'PARTIALLY_COMPLETED', 'APPROVED'] } }
      }),
      prisma.salesOrder.count({ where: { ...prevWhere, status: 'COMPLETED' } }),
      prisma.salesOrder.count({ where: { ...prevWhere, status: 'CANCELLED' } }),
      prisma.salesOrder.aggregate({
        where: { ...prevWhere, status: { not: 'CANCELLED' } },
        _sum: { grandTotal: true },
        _count: { id: true }
      })
    ]);

    const curValidOrderCount = curValueAggregate._count.id || 0;
    const curTotalOrderValue = Number(curValueAggregate._sum.grandTotal || 0);
    const curAOV = curValidOrderCount > 0 ? Number((curTotalOrderValue / curValidOrderCount).toFixed(2)) : 0;

    const prevValidOrderCount = prevValueAggregate._count.id || 0;
    const prevTotalOrderValue = Number(prevValueAggregate._sum.grandTotal || 0);
    const prevAOV = prevValidOrderCount > 0 ? Number((prevTotalOrderValue / prevValidOrderCount).toFixed(2)) : 0;

    const calcChange = (curr: number, prev: number) => {
      if (prev === 0) return null; // Display N/A when no historical data exists
      return Number((((curr - prev) / prev) * 100).toFixed(1));
    };

    return {
      period: {
        current: { start: curStart.toISOString(), end: curEnd.toISOString() },
        previous: { start: prevStart.toISOString(), end: prevEnd.toISOString() }
      },
      metrics: {
        totalOrders: {
          value: curTotalOrders,
          previous: prevTotalOrders,
          percentageChange: calcChange(curTotalOrders, prevTotalOrders)
        },
        totalOrderValue: {
          value: curTotalOrderValue,
          previous: prevTotalOrderValue,
          percentageChange: calcChange(curTotalOrderValue, prevTotalOrderValue)
        },
        averageOrderValue: {
          value: curAOV,
          previous: prevAOV,
          percentageChange: calcChange(curAOV, prevAOV)
        },
        newOrders: {
          value: curNewOrders,
          previous: prevNewOrders,
          percentageChange: calcChange(curNewOrders, prevNewOrders)
        },
        pendingOrders: {
          value: curPendingOrders,
          previous: prevPendingOrders,
          percentageChange: calcChange(curPendingOrders, prevPendingOrders)
        },
        inProgressOrders: {
          value: curInProgressOrders,
          previous: prevInProgressOrders,
          percentageChange: calcChange(curInProgressOrders, prevInProgressOrders)
        },
        completedOrders: {
          value: curCompletedOrders,
          previous: prevCompletedOrders,
          percentageChange: calcChange(curCompletedOrders, prevCompletedOrders)
        },
        cancelledOrders: {
          value: curCancelledOrders,
          previous: prevCancelledOrders,
          percentageChange: calcChange(curCancelledOrders, prevCancelledOrders)
        },
        financials: {
          totalOrderValue: curTotalOrderValue,
          paidAmount: Number(curPaidAggregate._sum.paidAmount || 0),
          remainingAmount: Number(curPaidAggregate._sum.remainingAmount || 0)
        }
      }
    };
  }

  // =========================================================================
  // 2. MONTHLY ORDER & SALES TRENDS
  // =========================================================================
  static async getMonthlyTrends(companyId: string, query: AnalyticsFilterQuery) {
    const timeframe = query.timeframe || '6m';
    const now = new Date();
    let startDate: Date;
    const endDate: Date = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    if (query.startDate && query.endDate && timeframe === 'custom') {
      const { start, end } = this.parseDates(query.startDate, query.endDate);
      startDate = start || new Date(now.getFullYear(), now.getMonth() - 5, 1);
    } else if (timeframe === '12m') {
      startDate = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    } else if (timeframe === 'fy') {
      // Indian Financial Year: April 1 to March 31
      const currentYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
      startDate = new Date(currentYear, 3, 1); // April 1
    } else {
      // Default 6m
      startDate = new Date(now.getFullYear(), now.getMonth() - 5, 1);
    }

    const where = this.buildWhere(companyId, query, { gte: startDate, lte: endDate });

    const orders = await prisma.salesOrder.findMany({
      where,
      select: {
        id: true,
        orderDate: true,
        grandTotal: true,
        status: true
      },
      orderBy: { orderDate: 'asc' }
    });

    // Group month by month
    const monthsMap = new Map<string, {
      monthKey: string;
      monthLabel: string;
      orderCount: number;
      orderValue: number;
      completedCount: number;
      cancelledCount: number;
      pendingCount: number;
      inProgressCount: number;
      newCount: number;
      startDate: string;
      endDate: string;
    }>();

    // Initialize all months in the range so there are no holes in charts
    const iter = new Date(startDate);
    while (iter <= endDate) {
      const year = iter.getFullYear();
      const month = iter.getMonth();
      const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
      const monthLabel = iter.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
      const mStart = new Date(year, month, 1, 0, 0, 0, 0);
      const mEnd = new Date(year, month + 1, 0, 23, 59, 59, 999);

      monthsMap.set(monthKey, {
        monthKey,
        monthLabel,
        orderCount: 0,
        orderValue: 0,
        completedCount: 0,
        cancelledCount: 0,
        pendingCount: 0,
        inProgressCount: 0,
        newCount: 0,
        startDate: mStart.toISOString().split('T')[0],
        endDate: mEnd.toISOString().split('T')[0]
      });

      iter.setMonth(iter.getMonth() + 1);
    }

    // Populate with actual database records
    orders.forEach((o) => {
      const d = new Date(o.orderDate);
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const entry = monthsMap.get(k);
      if (entry) {
        entry.orderCount += 1;
        if (o.status !== 'CANCELLED') {
          entry.orderValue += Number(o.grandTotal || 0);
        }
        if (o.status === 'COMPLETED') entry.completedCount += 1;
        else if (o.status === 'CANCELLED') entry.cancelledCount += 1;
        else if (['PENDING', 'PENDING_APPROVAL', 'ON_HOLD'].includes(o.status)) entry.pendingCount += 1;
        else if (['IN_PROGRESS', 'APPROVED', 'PARTIALLY_COMPLETED'].includes(o.status)) entry.inProgressCount += 1;
        else if (o.status === 'NEW') entry.newCount += 1;
      }
    });

    const trends = Array.from(monthsMap.values()).map((t) => ({
      ...t,
      orderValue: Number(t.orderValue.toFixed(2))
    }));

    return {
      timeframe,
      range: { start: startDate.toISOString(), end: endDate.toISOString() },
      trends
    };
  }

  // =========================================================================
  // 3. ORDER STATUS DISTRIBUTION (DONUT / PIE)
  // =========================================================================
  static async getStatusDistribution(companyId: string, query: AnalyticsFilterQuery) {
    const where = this.buildWhere(companyId, query);

    const orders = await prisma.salesOrder.groupBy({
      by: ['status'],
      where,
      _count: { id: true },
      _sum: { grandTotal: true }
    });

    const standardStatuses = [
      { key: 'DRAFT', label: 'Draft', color: '#94a3b8' },
      { key: 'NEW', label: 'New', color: '#3b82f6' },
      { key: 'PENDING_APPROVAL', label: 'Pending Approval', color: '#f59e0b' },
      { key: 'APPROVED', label: 'Approved', color: '#6366f1' },
      { key: 'IN_PROGRESS', label: 'In Progress', color: '#8b5cf6' },
      { key: 'PARTIALLY_COMPLETED', label: 'Partially Completed', color: '#06b6d4' },
      { key: 'COMPLETED', label: 'Completed', color: '#10b981' },
      { key: 'ON_HOLD', label: 'On Hold', color: '#eab308' },
      { key: 'CANCELLED', label: 'Cancelled', color: '#ef4444' }
    ];

    const totalOrdersCount = orders.reduce((sum, it) => sum + (it._count.id || 0), 0);
    const resultMap = new Map<string, { count: number; value: number }>();

    orders.forEach((it) => {
      resultMap.set(it.status, {
        count: it._count.id || 0,
        value: Number(it._sum.grandTotal || 0)
      });
    });

    const distribution = standardStatuses.map((st) => {
      const data = resultMap.get(st.key) || { count: 0, value: 0 };
      const percentage = totalOrdersCount > 0 ? Number(((data.count / totalOrdersCount) * 100).toFixed(1)) : 0;
      return {
        status: st.key,
        label: st.label,
        color: st.color,
        count: data.count,
        value: Number(data.value.toFixed(2)),
        percentage
      };
    });

    return {
      totalOrders: totalOrdersCount,
      distribution
    };
  }

  // =========================================================================
  // 4. TOP PRODUCTS ANALYSIS (HORIZONTAL BAR CHART)
  // =========================================================================
  static async getTopProducts(companyId: string, query: AnalyticsFilterQuery) {
    const limit = Math.max(1, Math.min(50, Number(query.limit) || 10));
    const baseWhere = this.buildWhere(companyId, query);

    // SalesOrder must not be cancelled
    const items = await prisma.salesOrderItem.findMany({
      where: {
        salesOrder: {
          ...baseWhere,
          status: { not: 'CANCELLED' }
        }
      },
      select: {
        id: true,
        salesOrderId: true,
        itemId: true,
        productCodeSnapshot: true,
        productNameSnapshot: true,
        quantity: true,
        unit: true,
        totalAmount: true,
        item: {
          select: {
            id: true,
            itemCode: true,
            name: true,
            unit: true
          }
        }
      }
    });

    // Group items by item / snapshot name
    const productMap = new Map<string, {
      productId: string | null;
      productName: string;
      productCode: string;
      unit: string;
      totalQuantity: number;
      totalOrderValue: number;
      orderIds: Set<string>;
    }>();

    items.forEach((it) => {
      const key = it.itemId || it.productNameSnapshot || 'Unknown';
      const pName = it.productNameSnapshot || it.item?.name || 'Unnamed Product';
      const pCode = it.productCodeSnapshot || it.item?.itemCode || '-';
      const unit = it.unit || it.item?.unit || 'KG';

      if (!productMap.has(key)) {
        productMap.set(key, {
          productId: it.itemId,
          productName: pName,
          productCode: pCode,
          unit,
          totalQuantity: 0,
          totalOrderValue: 0,
          orderIds: new Set()
        });
      }

      const pEntry = productMap.get(key)!;
      pEntry.totalQuantity += Number(it.quantity || 0);
      pEntry.totalOrderValue += Number(it.totalAmount || 0);
      pEntry.orderIds.add(it.salesOrderId);
    });

    const allProducts = Array.from(productMap.values()).map((p) => ({
      productId: p.productId,
      productName: p.productName,
      productCode: p.productCode,
      unit: p.unit,
      totalQuantity: Number(p.totalQuantity.toFixed(2)),
      totalOrderValue: Number(p.totalOrderValue.toFixed(2)),
      orderCount: p.orderIds.size
    }));

    // Top by quantity
    const byQuantity = [...allProducts]
      .sort((a, b) => b.totalQuantity - a.totalQuantity)
      .slice(0, limit);

    // Top by value
    const byValue = [...allProducts]
      .sort((a, b) => b.totalOrderValue - a.totalOrderValue)
      .slice(0, limit);

    return {
      topByQuantity: byQuantity,
      topByValue: byValue,
      totalProductsAnalyzed: allProducts.length
    };
  }

  // =========================================================================
  // 5. TOP CUSTOMERS ANALYSIS
  // =========================================================================
  static async getTopCustomers(companyId: string, query: AnalyticsFilterQuery) {
    const limit = Math.max(1, Math.min(50, Number(query.limit) || 10));
    const baseWhere = this.buildWhere(companyId, query);

    const orders = await prisma.salesOrder.findMany({
      where: {
        ...baseWhere,
        status: { not: 'CANCELLED' }
      },
      select: {
        id: true,
        customerId: true,
        grandTotal: true,
        orderDate: true,
        customer: {
          select: {
            id: true,
            name: true,
            customerCode: true,
            city: true,
            state: true,
            phone: true
          }
        }
      }
    });

    const customerMap = new Map<string, {
      customerId: string;
      customerName: string;
      customerCode: string;
      city: string;
      state: string;
      phone: string;
      orderCount: number;
      totalOrderValue: number;
      lastOrderDate: Date;
    }>();

    orders.forEach((o) => {
      const cId = o.customerId;
      const cName = o.customer?.name || 'Unknown Customer';
      const cCode = o.customer?.customerCode || '-';
      const city = o.customer?.city || '-';
      const state = o.customer?.state || '-';
      const phone = o.customer?.phone || '-';
      const oDate = new Date(o.orderDate);

      if (!customerMap.has(cId)) {
        customerMap.set(cId, {
          customerId: cId,
          customerName: cName,
          customerCode: cCode,
          city,
          state,
          phone,
          orderCount: 0,
          totalOrderValue: 0,
          lastOrderDate: oDate
        });
      }

      const entry = customerMap.get(cId)!;
      entry.orderCount += 1;
      entry.totalOrderValue += Number(o.grandTotal || 0);
      if (oDate > entry.lastOrderDate) {
        entry.lastOrderDate = oDate;
      }
    });

    const topCustomers = Array.from(customerMap.values())
      .map((c) => ({
        ...c,
        totalOrderValue: Number(c.totalOrderValue.toFixed(2)),
        averageOrderValue: c.orderCount > 0 ? Number((c.totalOrderValue / c.orderCount).toFixed(2)) : 0,
        lastOrderDate: c.lastOrderDate.toISOString()
      }))
      .sort((a, b) => b.totalOrderValue - a.totalOrderValue)
      .slice(0, limit);

    return {
      topCustomers,
      totalCustomersCount: customerMap.size
    };
  }

  // =========================================================================
  // 6. SALES EMPLOYEE PERFORMANCE
  // =========================================================================
  static async getEmployeePerformance(companyId: string, query: AnalyticsFilterQuery) {
    const baseWhere = this.buildWhere(companyId, query);

    const [orders, users] = await Promise.all([
      prisma.salesOrder.findMany({
        where: baseWhere,
        select: {
          id: true,
          assignedToId: true,
          grandTotal: true,
          status: true
        }
      }),
      prisma.user.findMany({
        where: { companyId, isActive: true },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          userRoles: {
            select: {
              role: {
                select: { name: true }
              }
            }
          }
        }
      })
    ]);

    const userMap = new Map<string, {
      userId: string;
      employeeName: string;
      email: string;
      role: string;
      totalAssigned: number;
      totalOrderValue: number;
      completedOrders: number;
      pendingOrders: number;
      cancelledOrders: number;
      activeOrders: number;
    }>();

    // Pre-populate with active users
    users.forEach((u) => {
      const primaryRole = u.userRoles?.[0]?.role?.name || 'Representative';
      userMap.set(u.id, {
        userId: u.id,
        employeeName: `${u.firstName} ${u.lastName}`.trim(),
        email: u.email,
        role: primaryRole,
        totalAssigned: 0,
        totalOrderValue: 0,
        completedOrders: 0,
        pendingOrders: 0,
        cancelledOrders: 0,
        activeOrders: 0
      });
    });

    // Also prepare an Unassigned slot
    const unassignedSlot = {
      userId: 'UNASSIGNED',
      employeeName: 'Unassigned',
      email: '-',
      role: '-',
      totalAssigned: 0,
      totalOrderValue: 0,
      completedOrders: 0,
      pendingOrders: 0,
      cancelledOrders: 0,
      activeOrders: 0
    };

    orders.forEach((o) => {
      const uId = o.assignedToId;
      const entry = uId ? userMap.get(uId) : unassignedSlot;

      if (entry) {
        entry.totalAssigned += 1;
        if (o.status !== 'CANCELLED') {
          entry.totalOrderValue += Number(o.grandTotal || 0);
        }
        if (o.status === 'COMPLETED') entry.completedOrders += 1;
        else if (o.status === 'CANCELLED') entry.cancelledOrders += 1;
        else if (['PENDING', 'PENDING_APPROVAL', 'ON_HOLD'].includes(o.status)) entry.pendingOrders += 1;
        else entry.activeOrders += 1;
      }
    });

    let performance = Array.from(userMap.values())
      .filter((u) => u.totalAssigned > 0) // Only users with orders
      .map((u) => ({
        ...u,
        totalOrderValue: Number(u.totalOrderValue.toFixed(2)),
        averageOrderValue: u.totalAssigned > 0 ? Number((u.totalOrderValue / u.totalAssigned).toFixed(2)) : 0
      }))
      .sort((a, b) => b.totalOrderValue - a.totalOrderValue);

    if (unassignedSlot.totalAssigned > 0) {
      performance.push({
        ...unassignedSlot,
        totalOrderValue: Number(unassignedSlot.totalOrderValue.toFixed(2)),
        averageOrderValue: Number((unassignedSlot.totalOrderValue / unassignedSlot.totalAssigned).toFixed(2))
      });
    }

    return {
      performance
    };
  }

  // =========================================================================
  // 7. PENDING ORDERS ANALYSIS
  // =========================================================================
  static async getPendingOrders(companyId: string, query: AnalyticsFilterQuery) {
    const limit = Math.max(1, Math.min(50, Number(query.limit) || 10));
    const baseWhere = this.buildWhere(companyId, query);

    const pendingOrders = await prisma.salesOrder.findMany({
      where: {
        ...baseWhere,
        status: { in: ['PENDING', 'PENDING_APPROVAL', 'NEW', 'ON_HOLD'] }
      },
      select: {
        id: true,
        orderNumber: true,
        orderDate: true,
        grandTotal: true,
        status: true,
        priority: true,
        deliveryDate: true,
        customer: { select: { id: true, name: true, phone: true } },
        assignedTo: { select: { id: true, firstName: true, lastName: true } },
        items: {
          select: {
            id: true,
            productNameSnapshot: true,
            quantity: true,
            unit: true
          }
        }
      },
      orderBy: { orderDate: 'asc' },
      take: limit
    });

    return {
      total: pendingOrders.length,
      orders: pendingOrders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        orderDate: o.orderDate.toISOString(),
        deliveryDate: o.deliveryDate ? o.deliveryDate.toISOString() : null,
        grandTotal: Number(o.grandTotal),
        status: o.status,
        priority: o.priority,
        customerName: o.customer?.name || 'Customer',
        customerPhone: o.customer?.phone || '-',
        assignedToName: o.assignedTo ? `${o.assignedTo.firstName} ${o.assignedTo.lastName}` : 'Unassigned',
        productSummary: o.items.map((i) => `${i.productNameSnapshot || 'Item'} (${i.quantity} ${i.unit})`).join(', ')
      }))
    };
  }

  // =========================================================================
  // 8. OVERDUE ORDERS ANALYSIS
  // =========================================================================
  static async getOverdueOrders(companyId: string, query: AnalyticsFilterQuery) {
    const limit = Math.max(1, Math.min(50, Number(query.limit) || 10));
    const now = new Date();
    const baseWhere = this.buildWhere(companyId, query);

    // Overdue = deliveryDate < NOW and status not COMPLETED or CANCELLED
    const overdueOrders = await prisma.salesOrder.findMany({
      where: {
        ...baseWhere,
        deliveryDate: { lt: now },
        status: { notIn: ['COMPLETED', 'CANCELLED'] }
      },
      select: {
        id: true,
        orderNumber: true,
        orderDate: true,
        deliveryDate: true,
        grandTotal: true,
        status: true,
        priority: true,
        customer: { select: { id: true, name: true, phone: true } },
        assignedTo: { select: { id: true, firstName: true, lastName: true } }
      },
      orderBy: { deliveryDate: 'asc' },
      take: limit
    });

    return {
      total: overdueOrders.length,
      orders: overdueOrders.map((o) => {
        const dDate = new Date(o.deliveryDate);
        const diffMs = now.getTime() - dDate.getTime();
        const daysOverdue = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));

        return {
          id: o.id,
          orderNumber: o.orderNumber,
          customerName: o.customer?.name || 'Customer',
          customerPhone: o.customer?.phone || '-',
          orderDate: o.orderDate.toISOString(),
          deliveryDate: o.deliveryDate.toISOString(),
          daysOverdue,
          grandTotal: Number(o.grandTotal),
          status: o.status,
          priority: o.priority,
          assignedToName: o.assignedTo ? `${o.assignedTo.firstName} ${o.assignedTo.lastName}` : 'Unassigned'
        };
      })
    };
  }

  // =========================================================================
  // 9. UPCOMING DELIVERIES (NEXT 7 DAYS)
  // =========================================================================
  static async getUpcomingDeliveries(companyId: string, query: AnalyticsFilterQuery) {
    const limit = Math.max(1, Math.min(50, Number(query.limit) || 10));
    const now = new Date();
    now.setHours(0, 0, 0, 0);

    const sevenDaysLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    sevenDaysLater.setHours(23, 59, 59, 999);

    const baseWhere = this.buildWhere(companyId, query);

    const upcomingOrders = await prisma.salesOrder.findMany({
      where: {
        ...baseWhere,
        deliveryDate: { gte: now, lte: sevenDaysLater },
        status: { notIn: ['COMPLETED', 'CANCELLED'] }
      },
      select: {
        id: true,
        orderNumber: true,
        orderDate: true,
        deliveryDate: true,
        grandTotal: true,
        status: true,
        priority: true,
        customer: { select: { id: true, name: true, phone: true } },
        assignedTo: { select: { id: true, firstName: true, lastName: true } }
      },
      orderBy: { deliveryDate: 'asc' },
      take: limit
    });

    return {
      total: upcomingOrders.length,
      orders: upcomingOrders.map((o) => {
        const dDate = new Date(o.deliveryDate);
        const diffMs = dDate.getTime() - now.getTime();
        const daysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));

        return {
          id: o.id,
          orderNumber: o.orderNumber,
          customerName: o.customer?.name || 'Customer',
          customerPhone: o.customer?.phone || '-',
          deliveryDate: o.deliveryDate.toISOString(),
          daysRemaining,
          grandTotal: Number(o.grandTotal),
          status: o.status,
          priority: o.priority,
          assignedToName: o.assignedTo ? `${o.assignedTo.firstName} ${o.assignedTo.lastName}` : 'Unassigned'
        };
      })
    };
  }

  // =========================================================================
  // 10. RECENT ORDERS
  // =========================================================================
  static async getRecentOrders(companyId: string, query: AnalyticsFilterQuery) {
    const limit = Math.max(1, Math.min(20, Number(query.limit) || 10));
    const baseWhere = this.buildWhere(companyId, query);

    const orders = await prisma.salesOrder.findMany({
      where: baseWhere,
      select: {
        id: true,
        orderNumber: true,
        orderDate: true,
        grandTotal: true,
        status: true,
        paymentStatus: true,
        customer: { select: { id: true, name: true, phone: true } },
        assignedTo: { select: { id: true, firstName: true, lastName: true } },
        items: {
          select: {
            id: true,
            productNameSnapshot: true,
            quantity: true,
            unit: true
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      take: limit
    });

    return {
      orders: orders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        orderDate: o.orderDate.toISOString(),
        customerName: o.customer?.name || 'Customer',
        customerPhone: o.customer?.phone || '-',
        grandTotal: Number(o.grandTotal),
        status: o.status,
        paymentStatus: o.paymentStatus,
        assignedToName: o.assignedTo ? `${o.assignedTo.firstName} ${o.assignedTo.lastName}` : 'Unassigned',
        productSummary: o.items.map((i) => i.productNameSnapshot).filter(Boolean).join(', ') || 'No items'
      }))
    };
  }

  // =========================================================================
  // 11. CANCELLATION ANALYSIS
  // =========================================================================
  static async getCancellationAnalysis(companyId: string, query: AnalyticsFilterQuery) {
    const baseWhere = this.buildWhere(companyId, query);

    const cancelledOrders = await prisma.salesOrder.findMany({
      where: {
        ...baseWhere,
        status: 'CANCELLED'
      },
      select: {
        id: true,
        orderNumber: true,
        grandTotal: true,
        orderDate: true,
        cancelledAt: true,
        cancellationReason: true,
        customer: { select: { name: true } }
      },
      orderBy: { cancelledAt: 'desc' }
    });

    const totalCount = cancelledOrders.length;
    const totalValue = cancelledOrders.reduce((sum, o) => sum + Number(o.grandTotal || 0), 0);

    // Reasons Breakdown
    const reasonMap = new Map<string, { count: number; value: number }>();

    cancelledOrders.forEach((o) => {
      const raw = o.cancellationReason?.trim();
      const reason = raw && raw.length > 0 ? raw : 'Not Specified';

      if (!reasonMap.has(reason)) {
        reasonMap.set(reason, { count: 0, value: 0 });
      }

      const r = reasonMap.get(reason)!;
      r.count += 1;
      r.value += Number(o.grandTotal || 0);
    });

    const reasonsBreakdown = Array.from(reasonMap.entries())
      .map(([reason, d]) => ({
        reason,
        count: d.count,
        value: Number(d.value.toFixed(2)),
        percentage: totalCount > 0 ? Number(((d.count / totalCount) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.count - a.count);

    return {
      cancelledCount: totalCount,
      cancelledValue: Number(totalValue.toFixed(2)),
      reasonsBreakdown
    };
  }

  // =========================================================================
  // 12. EXCEL EXPORT OF ALL ANALYTICS
  // =========================================================================
  static async exportAnalyticsToExcel(companyId: string, query: AnalyticsFilterQuery): Promise<Buffer> {
    const [summary, trends, distribution, topProducts, topCustomers, employeePerf, pending, overdue, cancellations] =
      await Promise.all([
        this.getSummary(companyId, query),
        this.getMonthlyTrends(companyId, query),
        this.getStatusDistribution(companyId, query),
        this.getTopProducts(companyId, query),
        this.getTopCustomers(companyId, query),
        this.getEmployeePerformance(companyId, query),
        this.getPendingOrders(companyId, query),
        this.getOverdueOrders(companyId, query),
        this.getCancellationAnalysis(companyId, query)
      ]);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'APEX ERP Order Analytics';
    workbook.created = new Date();

    // 1. KPI SUMMARY SHEET
    const kpiSheet = workbook.addWorksheet('KPI Summary');
    kpiSheet.columns = [
      { header: 'Metric', key: 'metric', width: 25 },
      { header: 'Current Period', key: 'current', width: 20 },
      { header: 'Previous Period', key: 'previous', width: 20 },
      { header: 'Change (%)', key: 'change', width: 15 }
    ];

    kpiSheet.addRow({
      metric: 'Total Orders',
      current: summary.metrics.totalOrders.value,
      previous: summary.metrics.totalOrders.previous,
      change: summary.metrics.totalOrders.percentageChange != null ? `${summary.metrics.totalOrders.percentageChange}%` : 'N/A'
    });
    kpiSheet.addRow({
      metric: 'Total Order Value (₹)',
      current: summary.metrics.totalOrderValue.value,
      previous: summary.metrics.totalOrderValue.previous,
      change: summary.metrics.totalOrderValue.percentageChange != null ? `${summary.metrics.totalOrderValue.percentageChange}%` : 'N/A'
    });
    kpiSheet.addRow({
      metric: 'Average Order Value (₹)',
      current: summary.metrics.averageOrderValue.value,
      previous: summary.metrics.averageOrderValue.previous,
      change: summary.metrics.averageOrderValue.percentageChange != null ? `${summary.metrics.averageOrderValue.percentageChange}%` : 'N/A'
    });
    kpiSheet.addRow({
      metric: 'New Orders',
      current: summary.metrics.newOrders.value,
      previous: summary.metrics.newOrders.previous,
      change: summary.metrics.newOrders.percentageChange != null ? `${summary.metrics.newOrders.percentageChange}%` : 'N/A'
    });
    kpiSheet.addRow({
      metric: 'Pending Orders',
      current: summary.metrics.pendingOrders.value,
      previous: summary.metrics.pendingOrders.previous,
      change: summary.metrics.pendingOrders.percentageChange != null ? `${summary.metrics.pendingOrders.percentageChange}%` : 'N/A'
    });
    kpiSheet.addRow({
      metric: 'Completed Orders',
      current: summary.metrics.completedOrders.value,
      previous: summary.metrics.completedOrders.previous,
      change: summary.metrics.completedOrders.percentageChange != null ? `${summary.metrics.completedOrders.percentageChange}%` : 'N/A'
    });
    kpiSheet.addRow({
      metric: 'Cancelled Orders',
      current: summary.metrics.cancelledOrders.value,
      previous: summary.metrics.cancelledOrders.previous,
      change: summary.metrics.cancelledOrders.percentageChange != null ? `${summary.metrics.cancelledOrders.percentageChange}%` : 'N/A'
    });

    // 2. TOP PRODUCTS SHEET
    const prodSheet = workbook.addWorksheet('Top Products');
    prodSheet.columns = [
      { header: 'Product Name', key: 'productName', width: 30 },
      { header: 'Product Code', key: 'productCode', width: 18 },
      { header: 'Ordered Quantity', key: 'totalQuantity', width: 18 },
      { header: 'Unit', key: 'unit', width: 10 },
      { header: 'Order Value (₹)', key: 'totalOrderValue', width: 18 },
      { header: 'Orders Count', key: 'orderCount', width: 15 }
    ];
    topProducts.topByValue.forEach((p) => prodSheet.addRow(p));

    // 3. TOP CUSTOMERS SHEET
    const custSheet = workbook.addWorksheet('Top Customers');
    custSheet.columns = [
      { header: 'Customer Name', key: 'customerName', width: 30 },
      { header: 'Customer Code', key: 'customerCode', width: 18 },
      { header: 'City', key: 'city', width: 18 },
      { header: 'Orders Count', key: 'orderCount', width: 15 },
      { header: 'Total Value (₹)', key: 'totalOrderValue', width: 18 },
      { header: 'Average Value (₹)', key: 'averageOrderValue', width: 18 },
      { header: 'Last Order Date', key: 'lastOrderDate', width: 22 }
    ];
    topCustomers.topCustomers.forEach((c) => custSheet.addRow(c));

    // 4. EMPLOYEE PERFORMANCE SHEET
    const empSheet = workbook.addWorksheet('Employee Performance');
    empSheet.columns = [
      { header: 'Employee Name', key: 'employeeName', width: 25 },
      { header: 'Email', key: 'email', width: 28 },
      { header: 'Assigned Orders', key: 'totalAssigned', width: 18 },
      { header: 'Total Value (₹)', key: 'totalOrderValue', width: 18 },
      { header: 'Completed Orders', key: 'completedOrders', width: 18 },
      { header: 'Pending Orders', key: 'pendingOrders', width: 18 },
      { header: 'Avg Value (₹)', key: 'averageOrderValue', width: 18 }
    ];
    employeePerf.performance.forEach((e) => empSheet.addRow(e));

    // Style Header rows
    [kpiSheet, prodSheet, custSheet, empSheet].forEach((sheet) => {
      const headerRow = sheet.getRow(1);
      headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1E40AF' } // Blue 800
      };
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }
}
