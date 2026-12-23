import { prisma } from '../../config/db';
import { generateDocumentNumber } from '../../services/documentSequence.service';
import { PdfService, DocumentPdfPayload } from '../../services/pdf.service';
import { InventorySyncService } from '../../services/inventorySync.service';
import { computeBaseQuantity } from '../../utils/unitConversion';
import { CreateOrderInput, UpdateOrderInput, OrderQueryFilters } from './order.types';
import ExcelJS from 'exceljs';

export class OrderService {
  // ==========================================
  // HELPERS (CUSTOMERS, EMPLOYEES & COMPANY)
  // ==========================================
  static async getCustomers(companyId: string) {
    return prisma.customer.findMany({
      where: { companyId, isActive: true },
      orderBy: { name: 'asc' }
    });
  }

  static async getEmployees(companyId: string) {
    return prisma.user.findMany({
      where: { companyId, isActive: true },
      select: { id: true, firstName: true, lastName: true, email: true },
      orderBy: { firstName: 'asc' }
    });
  }

  static async getCompany(companyId: string) {
    return prisma.company.findUnique({
      where: { id: companyId }
    });
  }

  // ==========================================
  // 1. ORDER DASHBOARD METRICS
  // ==========================================
  static async getDashboardMetrics(companyId: string, filter?: { startDate?: string; endDate?: string }) {
    const where: any = { companyId };

    if (filter?.startDate || filter?.endDate) {
      where.orderDate = {};
      if (filter.startDate) where.orderDate.gte = new Date(filter.startDate);
      if (filter.endDate) {
        const eDate = new Date(filter.endDate);
        eDate.setHours(23, 59, 59, 999);
        where.orderDate.lte = eDate;
      }
    }

    const [
      totalOrders,
      newOrders,
      pendingOrders,
      inProgressOrders,
      completedOrders,
      cancelledOrders,
      valueAggregate
    ] = await Promise.all([
      prisma.salesOrder.count({ where }),
      prisma.salesOrder.count({ where: { ...where, status: 'NEW' } }),
      prisma.salesOrder.count({ where: { ...where, status: { in: ['PENDING_APPROVAL', 'PENDING'] } } }),
      prisma.salesOrder.count({
        where: {
          ...where,
          status: { in: ['CONFIRMED', 'APPROVED', 'IN_PROGRESS', 'PARTIALLY_COMPLETED', 'PARTIALLY_DISPATCHED', 'DISPATCHED'] }
        }
      }),
      prisma.salesOrder.count({ where: { ...where, status: { in: ['COMPLETED', 'DELIVERED'] } } }),
      prisma.salesOrder.count({ where: { ...where, status: 'CANCELLED' } }),
      prisma.salesOrder.aggregate({
        where: { ...where, status: { not: 'CANCELLED' } },
        _sum: { grandTotal: true }
      })
    ]);

    return {
      totalOrders,
      newOrders,
      pendingOrders,
      inProgressOrders,
      completedOrders,
      cancelledOrders,
      totalOrderValue: Number(valueAggregate._sum.grandTotal || 0)
    };
  }

  // ==========================================
  // 2. GET ORDERS (LISTING & FILTERS)
  // ==========================================
  static async getOrders(companyId: string, query: OrderQueryFilters) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 15));
    const skip = (page - 1) * limit;

    const where: any = { companyId };

    // Status filter (supports comma-separated statuses like APPROVED,CONFIRMED,IN_PROGRESS)
    if (query.status && query.status !== 'ALL') {
      const s = query.status.toUpperCase();
      if (s.includes(',')) {
        where.status = { in: s.split(',').map((x) => x.trim()).filter(Boolean) };
      } else if (s === 'PENDING') {
        where.status = { in: ['PENDING_APPROVAL', 'PENDING'] };
      } else if (s === 'IN_PROGRESS') {
        where.status = { in: ['CONFIRMED', 'APPROVED', 'IN_PROGRESS', 'PARTIALLY_COMPLETED', 'PARTIALLY_DISPATCHED'] };
      } else {
        where.status = s;
      }
    }

    // Payment Status filter
    if (query.paymentStatus && query.paymentStatus !== 'ALL') {
      where.paymentStatus = query.paymentStatus;
    }

    // Customer filter
    if (query.customerId && query.customerId !== 'ALL') {
      where.customerId = query.customerId;
    }

    // Assigned employee filter
    if (query.assignedToId && query.assignedToId !== 'ALL') {
      where.assignedToId = query.assignedToId;
    }

    // Product filter
    if (query.productId && query.productId !== 'ALL') {
      where.items = {
        some: {
          itemId: query.productId
        }
      };
    }

    // Date range filter
    if (query.startDate || query.endDate) {
      where.orderDate = {};
      if (query.startDate) where.orderDate.gte = new Date(query.startDate);
      if (query.endDate) {
        const eDate = new Date(query.endDate);
        eDate.setHours(23, 59, 59, 999);
        where.orderDate.lte = eDate;
      }
    }

    // Delivery date range filter
    if (query.deliveryStartDate || query.deliveryEndDate) {
      where.deliveryDate = {};
      if (query.deliveryStartDate) where.deliveryDate.gte = new Date(query.deliveryStartDate);
      if (query.deliveryEndDate) {
        const eDate = new Date(query.deliveryEndDate);
        eDate.setHours(23, 59, 59, 999);
        where.deliveryDate.lte = eDate;
      }
    }

    // Search filter
    if (query.search && query.search.trim()) {
      const s = query.search.trim();
      where.OR = [
        { orderNumber: { contains: s } },
        { customer: { name: { contains: s } } },
        { customer: { contactPerson: { contains: s } } },
        { customer: { phone: { contains: s } } },
        { items: { some: { productNameSnapshot: { contains: s } } } }
      ];
    }

    const sortBy = query.sortBy || 'createdAt';
    const sortOrder = query.sortOrder || 'desc';

    const [total, orders] = await Promise.all([
      prisma.salesOrder.count({ where }),
      prisma.salesOrder.findMany({
        where,
        skip,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
        include: {
          customer: {
            select: {
              id: true,
              customerCode: true,
              name: true,
              contactPerson: true,
              phone: true,
              email: true,
              city: true,
              state: true
            }
          },
          lead: {
            select: {
              id: true,
              leadNumber: true,
              companyName: true
            }
          },
          assignedTo: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true
            }
          },
          items: {
            include: {
              item: {
                select: {
                  id: true,
                  itemCode: true,
                  name: true,
                  unit: true,
                  sellingPrice: true
                }
              }
            }
          }
        }
      })
    ]);

    return {
      orders,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  // ==========================================
  // EXCEL EXPORT FROM QUERY
  // ==========================================
  static async exportOrders(companyId: string, query: OrderQueryFilters): Promise<Buffer> {
    const where: any = { companyId };

    if (query.status && query.status !== 'ALL') {
      const s = query.status.toUpperCase();
      if (s === 'PENDING') {
        where.status = { in: ['PENDING_APPROVAL', 'PENDING'] };
      } else if (s === 'IN_PROGRESS') {
        where.status = { in: ['IN_PROGRESS', 'PARTIALLY_COMPLETED'] };
      } else {
        where.status = query.status;
      }
    }
    if (query.paymentStatus && query.paymentStatus !== 'ALL') {
      where.paymentStatus = query.paymentStatus;
    }
    if (query.customerId && query.customerId !== 'ALL') {
      where.customerId = query.customerId;
    }
    if (query.assignedToId && query.assignedToId !== 'ALL') {
      where.assignedToId = query.assignedToId;
    }
    if (query.startDate || query.endDate) {
      where.orderDate = {};
      if (query.startDate) where.orderDate.gte = new Date(query.startDate);
      if (query.endDate) {
        const eDate = new Date(query.endDate);
        eDate.setHours(23, 59, 59, 999);
        where.orderDate.lte = eDate;
      }
    }
    if (query.search && query.search.trim()) {
      const s = query.search.trim();
      where.OR = [
        { orderNumber: { contains: s } },
        { customer: { name: { contains: s } } },
        { customer: { contactPerson: { contains: s } } },
        { customer: { phone: { contains: s } } },
        { items: { some: { productNameSnapshot: { contains: s } } } }
      ];
    }

    const sortBy = query.sortBy || 'createdAt';
    const sortOrder = query.sortOrder || 'desc';

    const allOrders = await prisma.salesOrder.findMany({
      where,
      orderBy: { [sortBy]: sortOrder },
      include: {
        customer: true,
        items: true,
        assignedTo: { select: { firstName: true, lastName: true } },
        lead: { select: { leadNumber: true, companyName: true } }
      }
    });

    return this.exportOrdersToExcel(allOrders);
  }

  // ==========================================
  // 3. GET ORDER BY ID (DETAILED VIEW)
  // ==========================================
  static async getOrderById(id: string, companyId?: string) {
    const where: any = { id };
    if (companyId) where.companyId = companyId;

    const order = await prisma.salesOrder.findFirst({
      where,
      include: {
        customer: true,
        lead: {
          include: {
            assignedTo: { select: { firstName: true, lastName: true } }
          }
        },
        assignedTo: {
          select: { id: true, firstName: true, lastName: true, email: true, phone: true }
        },
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true }
        },
        approvedBy: {
          select: { id: true, firstName: true, lastName: true, email: true }
        },
        items: {
          include: {
            item: true
          }
        },
        activities: {
          orderBy: { createdAt: 'desc' }
        },
        documents: {
          orderBy: { createdAt: 'desc' }
        },
        invoices: true,
        dispatchNotes: {
          include: {
            warehouse: { select: { id: true, name: true, code: true } },
            items: {
              include: {
                item: { select: { id: true, itemCode: true, name: true, unit: true } },
                batch: { select: { id: true, batchNumber: true, costPerUnit: true } }
              }
            }
          },
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    if (!order) throw new Error('Order not found');

    // Resolve inventory itemId & attach real-time stock readiness for each line item
    const resolvedItemIds: string[] = [];
    const itemMapByLineId = new Map<string, string>();
    for (const it of order.items) {
      let itemId = it.itemId;
      if (!itemId && (it.productNameSnapshot || it.productCodeSnapshot)) {
        const synced = await InventorySyncService.ensureItemForProduct(prisma, order.companyId, {
          productCode: it.productCodeSnapshot,
          productName: it.productNameSnapshot,
          unit: it.unit,
          sellingPrice: Number(it.unitRate ?? 0)
        });
        if (synced) {
          itemId = synced.id;
          await prisma.salesOrderItem.update({
            where: { id: it.id },
            data: { itemId: synced.id }
          });
        }
      }
      if (itemId) {
        resolvedItemIds.push(itemId);
        itemMapByLineId.set(it.id, itemId);
      }
    }

    const stockMap = await InventorySyncService.getStockSummaryMap(prisma, order.companyId, resolvedItemIds);

    const enrichedItems = order.items.map((it) => {
      const resolvedItemId = itemMapByLineId.get(it.id) || it.itemId;
      const stockStats = resolvedItemId ? stockMap.get(resolvedItemId) : undefined;
      const orderedQty = Number(it.quantity || 0);
      const dispatchedQty = Number(it.dispatchedQuantity || 0);
      const allocatedQty = Number(it.allocatedQuantity || 0);
      const pendingQty = Math.max(0, orderedQty - dispatchedQty);
      const baseUnit = it.item?.unit || it.unit || 'KG';
      const pendingBaseQty = computeBaseQuantity({
        quantity: pendingQty,
        unit: it.unit,
        baseUnit
      });
      const totalStock = stockStats?.totalStock || 0;
      const availableStock = stockStats?.availableStock || 0;
      const shortfallQty = Math.max(0, pendingBaseQty - allocatedQty - availableStock);

      return {
        ...it,
        itemId: resolvedItemId || it.itemId,
        stockInfo: {
          itemId: resolvedItemId || null,
          baseUnit,
          totalStock,
          availableStock,
          allocatedForOrder: allocatedQty,
          dispatchedQty,
          pendingQty,
          pendingBaseQty,
          shortfallQty,
          isStockSufficient: pendingBaseQty === 0 || allocatedQty + availableStock >= pendingBaseQty,
          batches: (stockStats?.batches || []).map((b: any) => ({
            id: b.id,
            batchNumber: b.batchNumber,
            warehouseId: b.warehouseId,
            warehouseName: b.warehouse?.name || 'Warehouse',
            manufacturingDate: b.manufacturingDate,
            expiryDate: b.expiryDate,
            quantity: Number(b.quantity),
            allocatedQuantity: Number(b.allocatedQuantity),
            availableQuantity: Math.max(0, Number(b.quantity) - Number(b.allocatedQuantity)),
            costPerUnit: Number(b.costPerUnit)
          }))
        }
      };
    });

    return {
      ...order,
      items: enrichedItems
    };
  }

  // ==========================================
  // 4. CREATE ORDER (STANDALONE OR FROM LEAD)
  // ==========================================
  static async createOrder(
    companyId: string,
    data: CreateOrderInput,
    userId: string,
    userName: string
  ) {
    if (!data.items || data.items.length === 0) {
      throw new Error('At least one product item is required to create an order');
    }

    // Get company details for GST state comparison
    const sellerCompany = await prisma.company.findUnique({ where: { id: companyId } });
    if (!sellerCompany) throw new Error('Company not found');

    const sellerState = (sellerCompany.state || 'Maharashtra').trim().toLowerCase();

    return prisma.$transaction(async (tx) => {
      // 1. Resolve Customer
      let customerId = data.customerId;
      let customerState = (data.state || sellerState).trim().toLowerCase();

      if (customerId) {
        const existingCust = await tx.customer.findUnique({ where: { id: customerId } });
        if (existingCust) {
          customerState = (existingCust.state || sellerState).trim().toLowerCase();
        }
      } else {
        // Find existing customer by phone or name
        const matchCond: any[] = [];
        if (data.mobile) matchCond.push({ phone: data.mobile.trim() });
        if (data.email) matchCond.push({ email: data.email.trim() });
        if (data.customerName) matchCond.push({ name: data.customerName.trim() });

        let existingCust = null;
        if (matchCond.length > 0) {
          existingCust = await tx.customer.findFirst({
            where: { companyId, OR: matchCond }
          });
        }

        if (existingCust) {
          customerId = existingCust.id;
          customerState = (existingCust.state || sellerState).trim().toLowerCase();
        } else {
          // Create new Customer
          const custCode = await generateDocumentNumber(companyId, 'CUSTOMER', 'CUST', tx);
          const newCust = await tx.customer.create({
            data: {
              companyId,
              customerCode: custCode,
              name: data.customerName || 'Direct Customer',
              contactPerson: data.contactPerson || data.customerName,
              phone: data.mobile || '0000000000',
              email: data.email,
              gstin: data.gstin,
              billingAddress: data.billingAddress || 'Billing Address Pending',
              shippingAddress: data.shippingAddress || data.billingAddress || 'Shipping Address Pending',
              city: data.city,
              state: data.state || sellerCompany.state || 'Maharashtra',
              pincode: data.pincode,
              paymentTerms: data.paymentTerms || 'NET_30',
              category: 'DIRECT'
            }
          });
          customerId = newCust.id;
          customerState = (newCust.state || sellerState).trim().toLowerCase();
        }
      }

      // 2. Check Intra-State vs Inter-State GST
      const isIntraState = sellerState === customerState;

      // 3. Process Line Items and Calculate Taxes
      let subTotal = 0;
      let totalItemDiscount = 0;
      let totalTaxable = 0;
      let totalCgst = 0;
      let totalSgst = 0;
      let totalIgst = 0;
      let totalTax = 0;

      const itemsCreateData: any[] = [];

      for (const item of data.items) {
        const qty = Number(item.quantity) || 1;
        const rate = Number(item.unitRate) || 0;
        const gross = qty * rate;

        const discPercent = Number(item.discountPercent || 0);
        const itemDiscount = item.discountAmount !== undefined
          ? Number(item.discountAmount)
          : gross * (discPercent / 100);

        const itemTaxable = Math.max(0, gross - itemDiscount);
        const taxRate = Number(item.taxRate !== undefined ? item.taxRate : 18);

        let cgst = 0;
        let sgst = 0;
        let igst = 0;

        if (isIntraState) {
          cgst = itemTaxable * (taxRate / 200);
          sgst = itemTaxable * (taxRate / 200);
        } else {
          igst = itemTaxable * (taxRate / 100);
        }

        const itemTax = cgst + sgst + igst;
        const itemTotal = itemTaxable + itemTax;

        subTotal += gross;
        totalItemDiscount += itemDiscount;
        totalTaxable += itemTaxable;
        totalCgst += cgst;
        totalSgst += sgst;
        totalIgst += igst;
        totalTax += itemTax;

        const effectiveBaseUnit = item.unit || 'KG';
        const baseQty = computeBaseQuantity({
          quantity: qty,
          unit: item.unit,
          baseUnit: effectiveBaseUnit
        });

        const resolvedItem = await InventorySyncService.ensureItemForProduct(tx, companyId, {
          itemId: item.itemId,
          productCode: item.productCodeSnapshot,
          productName: item.productNameSnapshot,
          unit: effectiveBaseUnit,
          sellingPrice: Number(rate)
        });

        itemsCreateData.push({
          itemId: resolvedItem?.id || item.itemId || null,
          productCodeSnapshot: item.productCodeSnapshot || null,
          productNameSnapshot: item.productNameSnapshot || 'Product Item',
          quantity: qty,
          baseQuantity: baseQty,
          unit: item.unit || 'KG',
          unitRate: rate,
          discountPercent: discPercent,
          discountAmount: itemDiscount,
          taxRate,
          taxableAmount: itemTaxable,
          taxAmount: itemTax,
          totalAmount: itemTotal,
          remarks: item.remarks || null
        });
      }

      // Overall Discount & Other Charges
      const overallDiscount = Number(data.overallDiscount || 0);
      const otherCharges = Number(data.otherCharges || 0);
      const freightCharges = Number(data.freightCharges || 0);
      const packagingCharges = Number(data.packagingCharges || 0);

      const netTaxableAfterOverall = Math.max(0, totalTaxable - overallDiscount);
      const finalTax = totalTax; // taxes already calculated per item
      const netBeforeRound = netTaxableAfterOverall + finalTax + otherCharges + freightCharges + packagingCharges;
      const grandTotal = Math.round(netBeforeRound);
      const roundOff = grandTotal - netBeforeRound;

      // Advance & Balance
      const advancePercentage = Number(data.advancePercentage || 0);
      const advanceAmount = data.advanceAmount !== undefined
        ? Number(data.advanceAmount)
        : grandTotal * (advancePercentage / 100);
      const remainingAmount = Math.max(0, grandTotal - advanceAmount);

      // 4. Generate Document Number: ORD-YYYY-XXXXX
      const year = new Date().getFullYear();
      let orderNumber = await generateDocumentNumber(companyId, 'SALES_ORDER', `ORD-${year}`, tx);
      // Ensure it matches ORD-YYYY-XXXXX clean format
      if (!orderNumber.startsWith('ORD-')) {
        orderNumber = `ORD-${year}-${orderNumber.replace(/[^0-9]/g, '').slice(-5).padStart(5, '0')}`;
      }

      // 5. If converting from Lead, ensure Lead exists and is not already converted
      let leadRecord = null;
      if (data.leadId) {
        leadRecord = await tx.lead.findUnique({ where: { id: data.leadId } });
        if (!leadRecord) throw new Error('Referenced Lead not found');
        if (leadRecord.status === 'CONVERTED') {
          throw new Error(`Lead ${leadRecord.leadNumber} is already converted to an Order.`);
        }
      }

      const orderDate = data.orderDate ? new Date(data.orderDate) : new Date();
      const deliveryDate = data.expectedDeliveryDate
        ? new Date(data.expectedDeliveryDate)
        : new Date(Date.now() + 14 * 86400000);

      // 6. Create SalesOrder
      const createdOrder = await tx.salesOrder.create({
        data: {
          companyId,
          orderNumber,
          orderDate,
          deliveryDate,
          customerId: customerId!,
          quotationId: data.quotationId || null,
          leadId: data.leadId || null,

          subTotal,
          discountAmount: totalItemDiscount + overallDiscount,
          overallDiscount,
          taxableAmount: netTaxableAfterOverall,
          taxAmount: finalTax,
          cgstAmount: totalCgst,
          sgstAmount: totalSgst,
          igstAmount: totalIgst,
          otherCharges,
          freightCharges,
          packagingCharges,
          roundOff,
          grandTotal,

          status: 'NEW',
          paymentStatus: advanceAmount >= grandTotal ? 'PAID' : advanceAmount > 0 ? 'PARTIALLY_PAID' : 'UNPAID',
          advancePercentage,
          advanceAmount,
          paidAmount: advanceAmount,
          remainingAmount,
          creditPeriod: data.creditPeriod ? Number(data.creditPeriod) : 30,

          paymentTerms: data.paymentTerms || 'NET_30',
          deliveryTerms: data.deliveryTerms,
          freightTerms: data.freightTerms,
          warrantyTerms: data.warrantyTerms,
          specialInstructions: data.specialInstructions,
          billingAddress: data.billingAddress,
          shippingAddress: data.shippingAddress,
          deliveryLocation: data.deliveryLocation,
          deliveryContactPerson: data.deliveryContactPerson,
          deliveryContactPhone: data.deliveryContactPhone,
          priority: data.priority || 'MEDIUM',
          remarks: data.internalRemarks || data.specialInstructions,
          internalRemarks: data.internalRemarks,
          customerRemarks: data.customerRemarks,

          assignedToId: data.assignedToId || null,
          createdById: userId,

          items: {
            create: itemsCreateData
          }
        },
        include: {
          customer: true,
          items: true
        }
      });

      // 7. If Lead Conversion: Update Lead status and record activity
      if (data.leadId && leadRecord) {
        await tx.lead.update({
          where: { id: data.leadId },
          data: {
            status: 'CONVERTED',
            convertedAt: new Date(),
            convertedById: userId,
            customerId: customerId!,
            orderId: createdOrder.id
          }
        });

        await tx.leadActivity.create({
          data: {
            leadId: data.leadId,
            activityType: 'CONVERTED',
            oldValue: leadRecord.status,
            newValue: 'CONVERTED',
            description: `Lead converted to Order ${createdOrder.orderNumber} (Grand Total: ₹${grandTotal.toLocaleString('en-IN')})`,
            performedById: userId,
            performedByName: userName
          }
        });
      }

      // 8. Create OrderActivity
      await tx.orderActivity.create({
        data: {
          orderId: createdOrder.id,
          activityType: 'CREATED',
          description: data.leadId
            ? `Order created via Lead conversion from ${leadRecord?.leadNumber} by ${userName}`
            : `Order created by ${userName}`,
          newValue: 'NEW',
          performedById: userId,
          performedByName: userName
        }
      });

      if (advanceAmount > 0) {
        await tx.orderActivity.create({
          data: {
            orderId: createdOrder.id,
            activityType: 'PAYMENT_RECORDED',
            description: `Advance payment of ₹${advanceAmount.toLocaleString('en-IN')} carried over at order creation`,
            oldValue: '0',
            newValue: String(advanceAmount),
            performedById: userId,
            performedByName: userName
          }
        });
      }

      // 9. Attach Documents if any
      if (data.documents && data.documents.length > 0) {
        for (const doc of data.documents) {
          await tx.orderDocument.create({
            data: {
              orderId: createdOrder.id,
              documentType: doc.documentType || 'PO',
              fileName: doc.fileName,
              originalName: doc.originalName || doc.fileName,
              filePath: doc.filePath,
              fileType: doc.fileType || 'application/pdf',
              fileSize: doc.fileSize || 0,
              uploadedById: userId,
              uploadedByName: userName
            }
          });
        }
      }

      return createdOrder;
    });
  }

  // ==========================================
  // 5. UPDATE ORDER DETAILS
  // ==========================================
  static async updateOrder(
    id: string,
    companyId: string,
    data: UpdateOrderInput,
    userId: string,
    userName: string
  ) {
    const existing = await prisma.salesOrder.findFirst({
      where: { id, companyId },
      include: { items: true, customer: true }
    });

    if (!existing) throw new Error('Order not found');

    if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
      throw new Error(`Cannot edit order details while in status ${existing.status}`);
    }

    if (data.items && data.items.length > 0 && ['APPROVED', 'IN_PROGRESS', 'PARTIALLY_COMPLETED'].includes(existing.status)) {
      throw new Error(`Cannot modify product items after order has been approved or entered production.`);
    }

    return prisma.$transaction(async (tx) => {
      const updateData: any = {};

      // If items provided and allowed to modify
      if (data.items && Array.isArray(data.items) && data.items.length > 0) {
        const sellerCompany = await prisma.company.findUnique({ where: { id: companyId } });
        const sellerState = (sellerCompany?.state || 'Maharashtra').trim().toLowerCase();
        const customerState = (data.state || existing.customer?.state || sellerState).trim().toLowerCase();
        const isIntraState = sellerState === customerState;

        let subTotal = 0;
        let totalItemDiscount = 0;
        let totalTaxable = 0;
        let totalCgst = 0;
        let totalSgst = 0;
        let totalIgst = 0;
        let totalTax = 0;
        const itemsCreateData: any[] = [];

        for (const item of data.items) {
          const qty = Number(item.quantity) || 1;
          const rate = Number(item.unitRate) || 0;
          const gross = qty * rate;

          const discPercent = Number(item.discountPercent || 0);
          const itemDiscount = item.discountAmount !== undefined
            ? Number(item.discountAmount)
            : gross * (discPercent / 100);

          const itemTaxable = Math.max(0, gross - itemDiscount);
          const taxRate = Number(item.taxRate !== undefined ? item.taxRate : 18);

          let cgst = 0;
          let sgst = 0;
          let igst = 0;

          if (isIntraState) {
            cgst = itemTaxable * (taxRate / 200);
            sgst = itemTaxable * (taxRate / 200);
          } else {
            igst = itemTaxable * (taxRate / 100);
          }

          const itemTax = cgst + sgst + igst;
          const itemTotal = itemTaxable + itemTax;

          subTotal += gross;
          totalItemDiscount += itemDiscount;
          totalTaxable += itemTaxable;
          totalCgst += cgst;
          totalSgst += sgst;
          totalIgst += igst;
          totalTax += itemTax;

          const effectiveBaseUnit = item.unit || 'KG';
          const baseQty = computeBaseQuantity({
            quantity: qty,
            unit: item.unit,
            baseUnit: effectiveBaseUnit
          });

          const resolvedItem = await InventorySyncService.ensureItemForProduct(tx, companyId, {
            itemId: item.itemId,
            productCode: item.productCodeSnapshot,
            productName: item.productNameSnapshot,
            unit: effectiveBaseUnit,
            sellingPrice: Number(rate)
          });

          itemsCreateData.push({
            itemId: resolvedItem?.id || item.itemId || null,
            productCodeSnapshot: item.productCodeSnapshot || null,
            productNameSnapshot: item.productNameSnapshot || 'Product Item',
            quantity: qty,
            baseQuantity: baseQty,
            unit: item.unit || 'KG',
            unitRate: rate,
            discountPercent: discPercent,
            discountAmount: itemDiscount,
            taxRate,
            taxableAmount: itemTaxable,
            taxAmount: itemTax,
            totalAmount: itemTotal,
            remarks: item.remarks || null
          });
        }

        const overallDiscount = data.overallDiscount !== undefined ? Number(data.overallDiscount) : Number(existing.overallDiscount || 0);
        const otherCharges = data.otherCharges !== undefined ? Number(data.otherCharges) : Number(existing.otherCharges || 0);
        const freightCharges = data.freightCharges !== undefined ? Number(data.freightCharges) : Number(existing.freightCharges || 0);
        const packagingCharges = data.packagingCharges !== undefined ? Number(data.packagingCharges) : Number(existing.packagingCharges || 0);

        const netTaxableAfterOverall = Math.max(0, totalTaxable - overallDiscount);
        const finalTax = totalTax;
        const netBeforeRound = netTaxableAfterOverall + finalTax + otherCharges + freightCharges + packagingCharges;
        const grandTotal = Math.round(netBeforeRound);
        const roundOff = grandTotal - netBeforeRound;

        updateData.subTotal = subTotal;
        updateData.discountAmount = totalItemDiscount + overallDiscount;
        updateData.overallDiscount = overallDiscount;
        updateData.taxableAmount = netTaxableAfterOverall;
        updateData.taxAmount = finalTax;
        updateData.cgstAmount = totalCgst;
        updateData.sgstAmount = totalSgst;
        updateData.igstAmount = totalIgst;
        updateData.otherCharges = otherCharges;
        updateData.freightCharges = freightCharges;
        updateData.packagingCharges = packagingCharges;
        updateData.roundOff = roundOff;
        updateData.grandTotal = grandTotal;

        const paidAmount = Number(existing.paidAmount || 0);
        const remainingAmount = Math.max(0, grandTotal - paidAmount);
        updateData.remainingAmount = remainingAmount;
        if (paidAmount >= grandTotal) {
          updateData.paymentStatus = 'PAID';
        } else if (paidAmount > 0) {
          updateData.paymentStatus = 'PARTIALLY_PAID';
        } else {
          updateData.paymentStatus = 'UNPAID';
        }

        // Delete old items and insert updated items
        await tx.salesOrderItem.deleteMany({ where: { salesOrderId: id } });
        await tx.salesOrderItem.createMany({
          data: itemsCreateData.map((it) => ({ ...it, salesOrderId: id }))
        });
      }

      if (data.customerId) updateData.customerId = data.customerId;
      if (data.orderDate) updateData.orderDate = new Date(data.orderDate);
      if (data.expectedDeliveryDate) updateData.deliveryDate = new Date(data.expectedDeliveryDate);
      if (data.deliveryTerms !== undefined) updateData.deliveryTerms = data.deliveryTerms;
      if (data.freightTerms !== undefined) updateData.freightTerms = data.freightTerms;
      if (data.warrantyTerms !== undefined) updateData.warrantyTerms = data.warrantyTerms;
      if (data.specialInstructions !== undefined) updateData.specialInstructions = data.specialInstructions;
      if (data.paymentTerms !== undefined) updateData.paymentTerms = data.paymentTerms;
      if (data.billingAddress !== undefined) updateData.billingAddress = data.billingAddress;
      if (data.shippingAddress !== undefined) updateData.shippingAddress = data.shippingAddress;
      if (data.deliveryLocation !== undefined) updateData.deliveryLocation = data.deliveryLocation;
      if (data.deliveryContactPerson !== undefined) updateData.deliveryContactPerson = data.deliveryContactPerson;
      if (data.deliveryContactPhone !== undefined) updateData.deliveryContactPhone = data.deliveryContactPhone;
      if (data.priority !== undefined) updateData.priority = data.priority;
      if (data.internalRemarks !== undefined) updateData.internalRemarks = data.internalRemarks;
      if (data.customerRemarks !== undefined) updateData.customerRemarks = data.customerRemarks;
      if (data.assignedToId !== undefined) updateData.assignedToId = data.assignedToId;

      const updated = await tx.salesOrder.update({
        where: { id },
        data: updateData,
        include: { items: true, customer: true }
      });

      await tx.orderActivity.create({
        data: {
          orderId: id,
          activityType: 'UPDATED',
          description: `Order details updated by ${userName}`,
          performedById: userId,
          performedByName: userName
        }
      });

      return updated;
    });
  }

  // ==========================================
  // 6. ORDER STATUS WORKFLOW & STOCK RESERVATION
  // ==========================================
  private static async allocateStockForOrder(tx: any, companyId: string, orderId: string) {
    const soItems = await tx.salesOrderItem.findMany({
      where: { salesOrderId: orderId },
      include: { item: true }
    });

    const shortages: Array<{ productName: string; required: number; available: number; shortfall: number; unit: string }> = [];
    const allocatedItems: Array<{ productName: string; allocated: number; unit: string }> = [];

    for (const soi of soItems) {
      const pendingQty = Math.max(0, Number(soi.quantity || 0) - Number(soi.dispatchedQuantity || 0));
      const baseUnit = soi.item?.unit || soi.unit || 'KG';
      const pendingBaseQty = computeBaseQuantity({
        quantity: pendingQty,
        unit: soi.unit,
        baseUnit
      });
      const alreadyAllocated = Number(soi.allocatedQuantity || 0);
      let needToAllocate = Math.max(0, pendingBaseQty - alreadyAllocated);
      if (needToAllocate <= 0) continue;

      let itemId = soi.itemId;
      if (!itemId) {
        const syncedItem = await InventorySyncService.ensureItemForProduct(tx, companyId, {
          productCode: soi.productCodeSnapshot,
          productName: soi.productNameSnapshot,
          unit: baseUnit,
          sellingPrice: Number(soi.unitRate ?? 0)
        });
        if (syncedItem) {
          itemId = syncedItem.id;
          await tx.salesOrderItem.update({
            where: { id: soi.id },
            data: { itemId }
          });
        }
      }

      const itemName = soi.productNameSnapshot || soi.item?.name || 'Item';
      if (!itemId) {
        shortages.push({ productName: itemName, required: needToAllocate, available: 0, shortfall: needToAllocate, unit: baseUnit });
        continue;
      }

      const batches = await tx.stockBatch.findMany({
        where: { companyId, itemId, isDepleted: false },
        orderBy: { createdAt: 'asc' }
      });

      let totalAvailableForLine = 0;
      let newlyAllocated = 0;

      for (const batch of batches) {
        const batchFree = Math.max(0, Number(batch.quantity || 0) - Number(batch.allocatedQuantity || 0));
        totalAvailableForLine += batchFree;
        if (needToAllocate <= 0 || batchFree <= 0) continue;

        const takeQty = Math.min(batchFree, needToAllocate);
        await tx.stockBatch.update({
          where: { id: batch.id },
          data: { allocatedQuantity: { increment: takeQty } }
        });

        newlyAllocated += takeQty;
        needToAllocate -= takeQty;
      }

      if (newlyAllocated > 0) {
        await tx.salesOrderItem.update({
          where: { id: soi.id },
          data: { allocatedQuantity: { increment: newlyAllocated } }
        });
        allocatedItems.push({ productName: itemName, allocated: newlyAllocated, unit: baseUnit });
      }

      if (needToAllocate > 0) {
        shortages.push({
          productName: itemName,
          required: pendingBaseQty,
          available: alreadyAllocated + totalAvailableForLine,
          shortfall: needToAllocate,
          unit: baseUnit
        });
      }
    }

    return {
      allInStock: shortages.length === 0,
      allocatedItems,
      shortages
    };
  }

  private static async releaseAllocatedStockForOrder(tx: any, companyId: string, orderId: string) {
    const soItems = await tx.salesOrderItem.findMany({
      where: { salesOrderId: orderId }
    });

    for (const soi of soItems) {
      const alloc = Number(soi.allocatedQuantity || 0);
      if (alloc <= 0 || !soi.itemId) continue;

      let toRelease = alloc;
      const batches = await tx.stockBatch.findMany({
        where: { companyId, itemId: soi.itemId, allocatedQuantity: { gt: 0 } },
        orderBy: { createdAt: 'asc' }
      });

      for (const batch of batches) {
        if (toRelease <= 0) break;
        const batchAlloc = Number(batch.allocatedQuantity || 0);
        const rel = Math.min(batchAlloc, toRelease);
        if (rel > 0) {
          await tx.stockBatch.update({
            where: { id: batch.id },
            data: { allocatedQuantity: Math.max(0, batchAlloc - rel) }
          });
          toRelease -= rel;
        }
      }

      await tx.salesOrderItem.update({
        where: { id: soi.id },
        data: { allocatedQuantity: 0 }
      });
    }
  }

  static async updateOrderStatus(
    id: string,
    companyId: string,
    newStatus: string,
    userId: string,
    userName: string,
    reason?: string
  ) {
    const order = await prisma.salesOrder.findFirst({
      where: { id, companyId }
    });
    if (!order) throw new Error('Order not found');

    const validTransitions: Record<string, string[]> = {
      DRAFT: ['NEW', 'CONFIRMED', 'CANCELLED'],
      NEW: ['PENDING_APPROVAL', 'CONFIRMED', 'APPROVED', 'CANCELLED', 'ON_HOLD'],
      PENDING_APPROVAL: ['CONFIRMED', 'APPROVED', 'NEW', 'CANCELLED'],
      CONFIRMED: ['APPROVED', 'IN_PROGRESS', 'PARTIALLY_DISPATCHED', 'PARTIALLY_COMPLETED', 'DISPATCHED', 'DELIVERED', 'COMPLETED', 'ON_HOLD', 'CANCELLED'],
      APPROVED: ['CONFIRMED', 'IN_PROGRESS', 'PARTIALLY_DISPATCHED', 'PARTIALLY_COMPLETED', 'DISPATCHED', 'DELIVERED', 'COMPLETED', 'ON_HOLD', 'CANCELLED'],
      IN_PROGRESS: ['PARTIALLY_DISPATCHED', 'PARTIALLY_COMPLETED', 'DISPATCHED', 'DELIVERED', 'COMPLETED', 'ON_HOLD', 'CANCELLED'],
      PARTIALLY_DISPATCHED: ['DISPATCHED', 'PARTIALLY_COMPLETED', 'DELIVERED', 'COMPLETED', 'ON_HOLD', 'CANCELLED'],
      PARTIALLY_COMPLETED: ['DISPATCHED', 'DELIVERED', 'COMPLETED', 'IN_PROGRESS', 'ON_HOLD', 'CANCELLED'],
      DISPATCHED: ['DELIVERED', 'COMPLETED'],
      DELIVERED: ['COMPLETED'],
      ON_HOLD: ['NEW', 'PENDING_APPROVAL', 'CONFIRMED', 'APPROVED', 'IN_PROGRESS', 'CANCELLED'],
      COMPLETED: [],
      CANCELLED: []
    };

    const allowed = validTransitions[order.status] || [];
    if (!allowed.includes(newStatus)) {
      throw new Error(`Invalid status transition from ${order.status} to ${newStatus}`);
    }

    if (newStatus === 'CANCELLED' && !reason?.trim()) {
      throw new Error('Cancellation reason is required when cancelling an order');
    }

    return prisma.$transaction(async (tx) => {
      const dataUpdate: any = { status: newStatus };

      if (newStatus === 'APPROVED' || newStatus === 'CONFIRMED') {
        dataUpdate.approvedById = userId;
        dataUpdate.approvedAt = new Date();
      } else if (newStatus === 'CANCELLED') {
        dataUpdate.cancelledById = userId;
        dataUpdate.cancelledAt = new Date();
        dataUpdate.cancellationReason = reason?.trim();
      }

      const updated = await tx.salesOrder.update({
        where: { id },
        data: dataUpdate
      });

      let extraDesc = '';
      if (newStatus === 'APPROVED' || newStatus === 'CONFIRMED') {
        const stockCheck = await this.allocateStockForOrder(tx, companyId, id);
        if (stockCheck.allInStock) {
          extraDesc = ' | Stock reserved for all ordered items.';
        } else {
          const shortStr = stockCheck.shortages.map((s) => `${s.productName} (short ${s.shortfall} ${s.unit})`).join(', ');
          extraDesc = ` | Stock shortage flagged: ${shortStr}`;
        }
      } else if (newStatus === 'CANCELLED') {
        await this.releaseAllocatedStockForOrder(tx, companyId, id);
        extraDesc = ' | Reserved stock released back to inventory.';
      }

      await tx.orderActivity.create({
        data: {
          orderId: id,
          activityType: 'STATUS_CHANGED',
          oldValue: order.status,
          newValue: newStatus,
          description: (reason
            ? `Status changed from ${order.status} to ${newStatus}. Reason: ${reason}`
            : `Status changed from ${order.status} to ${newStatus} by ${userName}`) + extraDesc,
          performedById: userId,
          performedByName: userName
        }
      });

      return updated;
    });
  }

  // ==========================================
  // 7. APPROVAL & REJECTION
  // ==========================================
  static async approveOrder(
    id: string,
    companyId: string,
    userId: string,
    userName: string
  ) {
    const order = await prisma.salesOrder.findFirst({
      where: { id, companyId }
    });
    if (!order) throw new Error('Order not found');

    if (!['NEW', 'PENDING_APPROVAL'].includes(order.status)) {
      throw new Error(`Order in status ${order.status} cannot be approved`);
    }

    return prisma.$transaction(async (tx) => {
      const updated = await tx.salesOrder.update({
        where: { id },
        data: {
          status: 'APPROVED',
          approvedById: userId,
          approvedAt: new Date()
        }
      });

      const stockCheck = await this.allocateStockForOrder(tx, companyId, id);
      const stockMsg = stockCheck.allInStock
        ? 'All ordered items are in stock and reserved.'
        : `Shortage alert: ${stockCheck.shortages.map((s) => `${s.productName} (short ${s.shortfall} ${s.unit})`).join(', ')}`;

      await tx.orderActivity.create({
        data: {
          orderId: id,
          activityType: 'APPROVED',
          oldValue: order.status,
          newValue: 'APPROVED',
          description: `Order confirmed & approved by ${userName}. ${stockMsg}`,
          performedById: userId,
          performedByName: userName
        }
      });

      return { ...updated, stockCheck };
    });
  }

  static async rejectOrder(
    id: string,
    companyId: string,
    reason: string,
    userId: string,
    userName: string
  ) {
    if (!reason?.trim()) throw new Error('Rejection reason is required');

    const order = await prisma.salesOrder.findFirst({
      where: { id, companyId }
    });
    if (!order) throw new Error('Order not found');

    if (!['PENDING_APPROVAL', 'NEW', 'CONFIRMED', 'APPROVED'].includes(order.status)) {
      throw new Error(`Order in status ${order.status} cannot be rejected`);
    }

    return prisma.$transaction(async (tx) => {
      await this.releaseAllocatedStockForOrder(tx, companyId, id);

      const updated = await tx.salesOrder.update({
        where: { id },
        data: {
          status: 'NEW',
          rejectedById: userId,
          rejectedAt: new Date(),
          rejectionReason: reason.trim()
        }
      });

      await tx.orderActivity.create({
        data: {
          orderId: id,
          activityType: 'REJECTED',
          oldValue: order.status,
          newValue: 'NEW',
          description: `Order rejected by ${userName}. Reason: ${reason.trim()}`,
          performedById: userId,
          performedByName: userName
        }
      });

      return updated;
    });
  }

  static async cancelOrder(
    id: string,
    companyId: string,
    reason: string,
    userId: string,
    userName: string
  ) {
    return this.updateOrderStatus(id, companyId, 'CANCELLED', userId, userName, reason);
  }

  // ==========================================
  // 8. RECORD PAYMENT
  // ==========================================
  static async recordPayment(
    id: string,
    companyId: string,
    payload: { amount: number; paymentMode?: string; referenceNumber?: string; remarks?: string },
    userId: string,
    userName: string
  ) {
    const amount = Number(payload.amount);
    if (isNaN(amount) || amount <= 0) throw new Error('Payment amount must be greater than zero');

    const order = await prisma.salesOrder.findFirst({
      where: { id, companyId }
    });
    if (!order) throw new Error('Order not found');

    const currentPaid = Number(order.paidAmount || 0);
    const grandTotal = Number(order.grandTotal || 0);
    const newPaid = currentPaid + amount;
    const remaining = Math.max(0, grandTotal - newPaid);

    let paymentStatus = 'PARTIALLY_PAID';
    if (newPaid >= grandTotal) {
      paymentStatus = 'PAID';
    } else if (newPaid <= 0) {
      paymentStatus = 'UNPAID';
    }

    return prisma.$transaction(async (tx) => {
      const updated = await tx.salesOrder.update({
        where: { id },
        data: {
          paidAmount: newPaid,
          remainingAmount: remaining,
          paymentStatus
        }
      });

      await tx.orderActivity.create({
        data: {
          orderId: id,
          activityType: 'PAYMENT_RECORDED',
          description: `Payment of ₹${amount.toLocaleString('en-IN')} recorded via ${payload.paymentMode || 'Bank Transfer'}. Reference: ${payload.referenceNumber || 'N/A'}. Remaining: ₹${remaining.toLocaleString('en-IN')}`,
          performedById: userId,
          performedByName: userName
        }
      });

      return updated;
    });
  }

  // ==========================================
  // 9. DOCUMENTS
  // ==========================================
  static async addDocument(
    id: string,
    companyId: string,
    docData: { fileName: string; originalName: string; filePath: string; fileType: string; fileSize?: number; documentType?: string },
    userId: string,
    userName: string
  ) {
    const order = await prisma.salesOrder.findFirst({ where: { id, companyId } });
    if (!order) throw new Error('Order not found');

    const doc = await prisma.orderDocument.create({
      data: {
        orderId: id,
        documentType: docData.documentType || 'OTHER',
        fileName: docData.fileName,
        originalName: docData.originalName || docData.fileName,
        filePath: docData.filePath,
        fileType: docData.fileType,
        fileSize: docData.fileSize || 0,
        uploadedById: userId,
        uploadedByName: userName
      }
    });

    await prisma.orderActivity.create({
      data: {
        orderId: id,
        activityType: 'DOCUMENT_UPLOADED',
        description: `Document '${doc.originalName}' (${doc.documentType}) uploaded by ${userName}`,
        performedById: userId,
        performedByName: userName
      }
    });

    return doc;
  }

  static async getDocuments(orderId: string, companyId?: string) {
    if (companyId) {
      const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId } });
      if (!order) throw new Error('Order not found');
    }
    return prisma.orderDocument.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' }
    });
  }

  static async getActivities(orderId: string, companyId?: string) {
    if (companyId) {
      const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId } });
      if (!order) throw new Error('Order not found');
    }
    return prisma.orderActivity.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' }
    });
  }

  // ==========================================
  // 10. GENERATE PDF CONFIRMATION
  // ==========================================
  static async generateOrderPdf(orderId: string, companyId: string): Promise<Buffer> {
    const order = await this.getOrderById(orderId, companyId);
    const company = await prisma.company.findUnique({ where: { id: companyId } });

    const pdfPayload: DocumentPdfPayload = {
      docType: 'SALES_ORDER',
      title: 'SALES ORDER CONFIRMATION',
      documentNumber: order.orderNumber,
      documentDate: order.orderDate,
      deliveryDate: order.deliveryDate,
      paymentTerms: order.paymentTerms || 'NET_30',
      company: {
        name: company?.name || 'Apex ERP Enterprise',
        address: `${company?.address || ''}, ${company?.city || ''}, ${company?.state || ''} - ${company?.pincode || ''}`,
        gstin: company?.taxNumber || '27AAACA1234A1Z5',
        phone: company?.phone,
        email: company?.email
      },
      party: {
        type: 'CUSTOMER',
        name: order.customer.name,
        code: order.customer.customerCode,
        address: order.shippingAddress || order.customer.shippingAddress || order.customer.billingAddress,
        phone: order.customer.phone,
        email: order.customer.email || undefined,
        gstin: order.customer.gstin || undefined
      },
      items: order.items.map((it) => ({
        name: it.productNameSnapshot || it.item?.name || 'Product',
        code: it.productCodeSnapshot || it.item?.itemCode || undefined,
        quantity: Number(it.quantity),
        unit: it.unit,
        unitRate: Number(it.unitRate),
        taxPercent: Number(it.taxRate),
        taxAmount: Number(it.taxAmount),
        totalAmount: Number(it.totalAmount)
      })),
      subTotal: Number(order.subTotal),
      taxAmount: Number(order.taxAmount),
      discountAmount: Number(order.discountAmount || 0),
      grandTotal: Number(order.grandTotal),
      notes: order.specialInstructions || order.remarks || undefined,
      terms: order.deliveryTerms || order.warrantyTerms || undefined
    };

    return PdfService.generateDocument(pdfPayload);
  }

  // ==========================================
  // 11. EXCEL EXPORT
  // ==========================================
  static async exportOrdersToExcel(orders: any[]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Sales Orders');

    worksheet.columns = [
      { header: 'Order Number', key: 'orderNumber', width: 18 },
      { header: 'Order Date', key: 'orderDate', width: 14 },
      { header: 'Customer Code', key: 'customerCode', width: 16 },
      { header: 'Customer Name', key: 'customerName', width: 28 },
      { header: 'Contact Person', key: 'contactPerson', width: 20 },
      { header: 'Phone', key: 'phone', width: 16 },
      { header: 'Source Lead', key: 'sourceLead', width: 16 },
      { header: 'Items Count', key: 'itemsCount', width: 12 },
      { header: 'Subtotal (₹)', key: 'subTotal', width: 15 },
      { header: 'GST (₹)', key: 'taxAmount', width: 14 },
      { header: 'Grand Total (₹)', key: 'grandTotal', width: 16 },
      { header: 'Paid Amount (₹)', key: 'paidAmount', width: 16 },
      { header: 'Balance (₹)', key: 'balance', width: 16 },
      { header: 'Payment Status', key: 'paymentStatus', width: 16 },
      { header: 'Order Status', key: 'status', width: 16 },
      { header: 'Delivery Date', key: 'deliveryDate', width: 14 },
      { header: 'Assigned To', key: 'assignedTo', width: 20 }
    ];

    // Header styling
    worksheet.getRow(1).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1E40AF' } // Blue-800
      };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });

    orders.forEach((o) => {
      worksheet.addRow({
        orderNumber: o.orderNumber,
        orderDate: new Date(o.orderDate).toLocaleDateString('en-IN'),
        customerCode: o.customer?.customerCode || '-',
        customerName: o.customer?.name || '-',
        contactPerson: o.customer?.contactPerson || '-',
        phone: o.customer?.phone || '-',
        sourceLead: o.lead?.leadNumber || '-',
        itemsCount: o.items?.length || 0,
        subTotal: Number(o.subTotal || 0),
        taxAmount: Number(o.taxAmount || 0),
        grandTotal: Number(o.grandTotal || 0),
        paidAmount: Number(o.paidAmount || 0),
        balance: Number(o.remainingAmount || 0),
        paymentStatus: o.paymentStatus || 'UNPAID',
        status: o.status,
        deliveryDate: new Date(o.deliveryDate).toLocaleDateString('en-IN'),
        assignedTo: o.assignedTo ? `${o.assignedTo.firstName} ${o.assignedTo.lastName}` : 'Unassigned'
      });
    });

    return workbook.xlsx.writeBuffer() as Promise<any>;
  }
}
