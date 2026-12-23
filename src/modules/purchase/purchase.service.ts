import { prisma } from '../../config/db';
import { generateDocumentNumber } from '../../services/documentSequence.service';
import { InventorySyncService } from '../../services/inventorySync.service';
import { computeBaseQuantity, normalizeQuantityUnit } from '../../utils/unitConversion';

export class PurchaseService {
  // ==========================================
  // 1. DASHBOARD & ANALYTICS
  // ==========================================
  static async getDashboardAnalytics(companyId: string, filters: any = {}) {
    const { startDate, endDate, vendorId, productId, status } = filters;

    const dateFilter: any = {};
    if (startDate && endDate) {
      dateFilter.gte = new Date(startDate);
      dateFilter.lte = new Date(endDate);
    } else if (startDate) {
      dateFilter.gte = new Date(startDate);
    } else if (endDate) {
      dateFilter.lte = new Date(endDate);
    }

    const poWhere: any = { companyId };
    if (dateFilter.gte || dateFilter.lte) poWhere.poDate = dateFilter;
    if (vendorId) poWhere.supplierId = vendorId;
    if (status) poWhere.status = status;

    const grnWhere: any = { companyId };
    if (dateFilter.gte || dateFilter.lte) grnWhere.grnDate = dateFilter;
    if (vendorId) grnWhere.supplierId = vendorId;

    const returnWhere: any = { companyId };
    if (dateFilter.gte || dateFilter.lte) returnWhere.returnDate = dateFilter;
    if (vendorId) returnWhere.supplierId = vendorId;

    // KPI 1 & 2: Vendors
    const totalVendors = await prisma.supplier.count({ where: { companyId } });
    const activeVendors = await prisma.supplier.count({ where: { companyId, status: 'ACTIVE' } });

    // KPI 3 & 4: Purchase Orders
    const allPOs = await prisma.purchaseOrder.findMany({
      where: poWhere,
      select: {
        id: true,
        poNumber: true,
        grandTotal: true,
        status: true,
        deliveryDate: true,
        poDate: true,
        supplier: { select: { id: true, name: true, supplierCode: true } }
      }
    });

    const totalPOs = allPOs.length;
    const pendingPOs = allPOs.filter(p =>
      ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT_TO_VENDOR', 'PARTIALLY_RECEIVED'].includes(p.status)
    ).length;

    // KPI 5: Total Purchase Value (excluding CANCELLED/REJECTED)
    const validPOs = allPOs.filter(p => !['CANCELLED', 'REJECTED'].includes(p.status));
    const totalPurchaseValue = validPOs.reduce((acc, p) => acc + Number(p.grandTotal || 0), 0);

    // KPI 6 & 8: Goods Received Value & Rejected Material Value from GRN items
    const grnItems = await prisma.gRNItem.findMany({
      where: {
        grn: grnWhere,
        ...(productId ? { itemId: productId } : {})
      },
      select: {
        acceptedQuantity: true,
        rejectedQuantity: true,
        unitRate: true,
        productName: true,
        itemId: true
      }
    });

    const goodsReceivedValue = grnItems.reduce((acc, i) => acc + (Number(i.acceptedQuantity || 0) * Number(i.unitRate || 0)), 0);
    const rejectedMaterialValue = grnItems.reduce((acc, i) => acc + (Number(i.rejectedQuantity || 0) * Number(i.unitRate || 0)), 0);

    // KPI 7: Pending Deliveries (deliveryDate past or upcoming & not completed/cancelled)
    const now = new Date();
    const pendingDeliveries = allPOs.filter(p =>
      !['COMPLETED', 'FULLY_RECEIVED', 'CANCELLED', 'REJECTED'].includes(p.status)
    ).length;

    // KPI 9: Purchase Returns
    const returns = await prisma.purchaseReturn.findMany({
      where: returnWhere,
      select: {
        id: true,
        totalReturnValue: true,
        status: true,
        refundStatus: true,
        refundExpectedAmount: true,
        refundReceivedAmount: true,
        Supplier: { select: { id: true, name: true } }
      }
    });
    const totalReturnsCount = returns.length;
    const totalReturnValue = returns.reduce((acc, r) => acc + Number(r.totalReturnValue || 0), 0);

    // KPI 10: Pending Vendor Refunds
    const pendingRefunds = returns.filter(r => ['PENDING', 'PARTIALLY_REFUNDED'].includes(r.refundStatus));
    const pendingRefundsCount = pendingRefunds.length;
    const pendingRefundAmount = returns.reduce((acc, r) => {
      const exp = Number(r.refundExpectedAmount || r.totalReturnValue || 0);
      const rec = Number(r.refundReceivedAmount || 0);
      return acc + Math.max(0, exp - rec);
    }, 0);

    // GRAPH 1: Monthly Purchase Value Trend (Last 6-12 Months)
    const monthlyTrends: { [key: string]: { month: string; orderCount: number; purchaseValue: number; receivedValue: number } } = {};
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleString('default', { month: 'short', year: '2-digit' });
      monthlyTrends[key] = { month: label, orderCount: 0, purchaseValue: 0, receivedValue: 0 };
    }

    validPOs.forEach(p => {
      const d = new Date(p.poDate);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (monthlyTrends[key]) {
        monthlyTrends[key].orderCount += 1;
        monthlyTrends[key].purchaseValue += Number(p.grandTotal || 0);
      }
    });

    const grnsWithDate = await prisma.gRN.findMany({
      where: grnWhere,
      select: {
        grnDate: true,
        items: { select: { acceptedQuantity: true, unitRate: true } }
      }
    });

    grnsWithDate.forEach(g => {
      const d = new Date(g.grnDate);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (monthlyTrends[key]) {
        const val = g.items.reduce((s, it) => s + (Number(it.acceptedQuantity) * Number(it.unitRate)), 0);
        monthlyTrends[key].receivedValue += val;
      }
    });

    // GRAPH 2: Vendor-wise Purchase Value
    const vendorMap: { [id: string]: { vendorName: string; totalValue: number; orderCount: number } } = {};
    validPOs.forEach(p => {
      const vId = p.supplier?.id || 'unknown';
      const vName = p.supplier?.name || 'Unknown Vendor';
      if (!vendorMap[vId]) vendorMap[vId] = { vendorName: vName, totalValue: 0, orderCount: 0 };
      vendorMap[vId].totalValue += Number(p.grandTotal || 0);
      vendorMap[vId].orderCount += 1;
    });
    const vendorWiseValue = Object.values(vendorMap)
      .sort((a, b) => b.totalValue - a.totalValue)
      .slice(0, 10);

    // GRAPH 3: Top 10 Purchased Products
    const poItems = await prisma.purchaseOrderItem.findMany({
      where: { po: poWhere },
      select: {
        productName: true,
        quantity: true,
        unit: true,
        totalAmount: true,
        item: { select: { name: true, itemCode: true } }
      }
    });

    const productMap: { [name: string]: { productName: string; totalQty: number; totalValue: number; unit: string } } = {};
    poItems.forEach(pi => {
      const pName = pi.productName || pi.item?.name || 'Unknown Product';
      if (!productMap[pName]) productMap[pName] = { productName: pName, totalQty: 0, totalValue: 0, unit: pi.unit || 'KG' };
      productMap[pName].totalQty += Number(pi.quantity || 0);
      productMap[pName].totalValue += Number(pi.totalAmount || 0);
    });
    const topPurchasedProducts = Object.values(productMap)
      .sort((a, b) => b.totalValue - a.totalValue)
      .slice(0, 10);

    // GRAPH 4: Purchase Order Status Distribution
    const statusCounts: { [s: string]: number } = {
      DRAFT: 0,
      PENDING_APPROVAL: 0,
      APPROVED: 0,
      SENT_TO_VENDOR: 0,
      PARTIALLY_RECEIVED: 0,
      COMPLETED: 0,
      CANCELLED: 0
    };
    allPOs.forEach(p => {
      const st = p.status || 'APPROVED';
      statusCounts[st] = (statusCounts[st] || 0) + 1;
    });
    const poStatusDistribution = Object.entries(statusCounts).map(([statusKey, count]) => ({
      status: statusKey,
      count
    }));

    // TABLES:
    // Recent POs
    const recentPOs = await prisma.purchaseOrder.findMany({
      where: poWhere,
      include: { supplier: { select: { name: true, supplierCode: true } } },
      orderBy: { poDate: 'desc' },
      take: 8
    });

    // Pending Approvals
    const pendingApprovals = await prisma.purchaseOrder.findMany({
      where: { companyId, status: 'PENDING_APPROVAL' },
      include: { supplier: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 6
    });

    // Delayed Vendor Deliveries (deliveryDate < now & not completed)
    const delayedDeliveries = await prisma.purchaseOrder.findMany({
      where: {
        companyId,
        deliveryDate: { lt: now },
        status: { in: ['APPROVED', 'SENT_TO_VENDOR', 'PARTIALLY_RECEIVED'] }
      },
      include: { supplier: { select: { name: true, phone: true } } },
      orderBy: { deliveryDate: 'asc' },
      take: 6
    });

    // Pending QC
    const pendingQC = await prisma.gRN.findMany({
      where: { companyId, qcStatus: 'PENDING' },
      include: {
        supplier: { select: { name: true } },
        purchaseOrder: { select: { poNumber: true } },
        warehouse: { select: { name: true } }
      },
      orderBy: { grnDate: 'desc' },
      take: 6
    });

    // Pending Returns
    const pendingReturns = await prisma.purchaseReturn.findMany({
      where: { companyId, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] } },
      include: { Supplier: { select: { name: true } } },
      orderBy: { returnDate: 'desc' },
      take: 6
    });

    return {
      kpis: {
        totalVendors,
        activeVendors,
        totalPurchaseOrders: totalPOs,
        pendingPurchaseOrders: pendingPOs,
        totalPurchaseValue,
        goodsReceivedValue,
        pendingDeliveries,
        rejectedMaterialValue,
        purchaseReturnsCount: totalReturnsCount,
        purchaseReturnsValue: totalReturnValue,
        pendingVendorRefundsCount: pendingRefundsCount,
        pendingVendorRefundAmount: pendingRefundAmount
      },
      charts: {
        monthlyTrends: Object.values(monthlyTrends),
        vendorWiseValue,
        topPurchasedProducts,
        poStatusDistribution
      },
      tables: {
        recentPOs,
        pendingApprovals,
        delayedDeliveries,
        pendingQC,
        pendingReturns
      }
    };
  }

  // ==========================================
  // 2. VENDORS / SUPPLIERS
  // ==========================================
  static async getVendors(companyId: string, query: any = {}) {
    const { search, status, category, vendorType } = query;
    const where: any = { companyId };

    if (status) where.status = status;
    if (category) where.vendorCategory = category;
    if (vendorType) where.vendorType = vendorType;

    if (search) {
      where.OR = [
        { name: { contains: search } },
        { supplierCode: { contains: search } },
        { vendorCode: { contains: search } },
        { gstin: { contains: search } },
        { phone: { contains: search } },
        { email: { contains: search } },
        { contactPerson: { contains: search } }
      ];
    }

    return prisma.supplier.findMany({
      where,
      include: {
        _count: {
          select: {
            purchaseOrders: true,
            grns: true,
            VendorProduct: true,
            PurchaseReturn: true
          }
        }
      },
      orderBy: { name: 'asc' }
    });
  }

  static async getVendorById(id: string, companyId: string) {
    const vendor = await prisma.supplier.findFirst({
      where: { id, companyId },
      include: {
        VendorProduct: {
          include: {
            item: { select: { name: true, itemCode: true, unit: true, purchasePrice: true } },
            priceHistory: { orderBy: { changeDate: 'desc' } }
          }
        },
        purchaseOrders: {
          orderBy: { poDate: 'desc' },
          take: 20,
          include: {
            items: {
              include: { item: { select: { name: true, itemCode: true } } }
            }
          }
        },
        grns: {
          orderBy: { grnDate: 'desc' },
          take: 20,
          include: {
            items: true,
            warehouse: { select: { name: true } }
          }
        },
        PurchaseReturn: {
          orderBy: { returnDate: 'desc' },
          take: 20,
          include: {
            items: true
          }
        },
        VendorActivity: {
          orderBy: { createdAt: 'desc' },
          take: 30
        }
      }
    });

    if (!vendor) return null;

    // Financial calculations
    const totalPOValue = (vendor.purchaseOrders || []).reduce((sum: number, po: any) => sum + Number(po.grandTotal || 0), 0);
    const totalGRNValue = (vendor.grns || []).reduce((sum: number, g: any) => {
      const gVal = (g.items || []).reduce((acc: number, it: any) => acc + (Number(it.acceptedQuantity) * Number(it.unitRate)), 0);
      return sum + gVal;
    }, 0);

    const totalReturnValue = (vendor.PurchaseReturn || []).reduce((sum: number, ret: any) => sum + Number(ret.totalReturnValue || 0), 0);
    const refundExpected = (vendor.PurchaseReturn || []).reduce((sum: number, ret: any) => sum + Number(ret.refundExpectedAmount || ret.totalReturnValue || 0), 0);
    const refundReceived = (vendor.PurchaseReturn || []).reduce((sum: number, ret: any) => sum + Number(ret.refundReceivedAmount || 0), 0);
    const outstandingRefund = Math.max(0, refundExpected - refundReceived);

    return {
      ...vendor,
      vendorProducts: vendor.VendorProduct,
      purchaseOrders: vendor.purchaseOrders,
      purchaseReturns: vendor.PurchaseReturn,
      financialSummary: {
        totalPOValue,
        totalGRNValue,
        totalReturnValue,
        refundExpected,
        refundReceived,
        outstandingRefund,
        currentBalance: Number(vendor.currentBalance || 0),
        openingBalance: Number(vendor.openingBalance || 0)
      }
    };
  }

  static async createVendor(companyId: string, data: any, userId?: string) {
    // Duplicate checks
    const duplicateWarnings: string[] = [];
    if (data.gstin) {
      const existingGstin = await prisma.supplier.findFirst({
        where: { companyId, gstin: data.gstin }
      });
      if (existingGstin) duplicateWarnings.push(`A vendor with GSTIN ${data.gstin} already exists (${existingGstin.name}).`);
    }

    if (data.phone) {
      const existingPhone = await prisma.supplier.findFirst({
        where: { companyId, phone: data.phone }
      });
      if (existingPhone) duplicateWarnings.push(`A vendor with Phone ${data.phone} already exists (${existingPhone.name}).`);
    }

    if (data.email) {
      const existingEmail = await prisma.supplier.findFirst({
        where: { companyId, email: data.email }
      });
      if (existingEmail) duplicateWarnings.push(`A vendor with Email ${data.email} already exists (${existingEmail.name}).`);
    }

    // Auto-generate code if missing: VEN-YYYY-XXXXX
    const year = new Date().getFullYear();
    const count = await prisma.supplier.count({ where: { companyId } });
    const autoCode = `VEN-${year}-${String(count + 1).padStart(5, '0')}`;
    const supplierCode = data.supplierCode || autoCode;
    const vendorCode = data.vendorCode || supplierCode;

    const vendor = await prisma.supplier.create({
      data: {
        companyId,
        supplierCode,
        vendorCode,
        name: data.name,
        vendorType: data.vendorType || 'MANUFACTURER',
        vendorCategory: data.vendorCategory || 'RAW_MATERIAL',
        contactPerson: data.contactPerson,
        designation: data.designation,
        phone: data.phone,
        whatsapp: data.whatsapp || data.whatsappNumber || data.phone,
        email: data.email,
        website: data.website,
        address: data.address,
        country: data.country || 'India',
        state: data.state || 'Maharashtra',
        city: data.city,
        pincode: data.pincode,
        shippingAddress: data.shippingAddress || data.address,
        gstin: data.gstin,
        pan: data.pan,
        msmeNumber: data.msmeNumber,
        businessType: data.businessType || 'PVT_LTD',
        paymentTerms: data.paymentTerms || 'NET_30',
        creditPeriod: Number(data.creditPeriod || 30),
        bankName: data.bankName,
        accountHolderName: data.accountHolderName || data.bankAccountHolder || data.name,
        bankAccountNumber: data.bankAccountNumber,
        bankIfsc: data.bankIfsc,
        bankBranch: data.bankBranch,
        rating: data.rating ? Number(data.rating) : 5.0,
        notes: data.notes,
        status: data.status || 'ACTIVE'
      }
    });

    // Log activity
    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: vendor.id,
        action: 'VENDOR_CREATED',
        description: `Vendor ${vendor.name} (${vendor.supplierCode}) registered.`,
        performedById: userId
      }
    });

    return { vendor, warnings: duplicateWarnings };
  }

  static async updateVendor(id: string, companyId: string, data: any, userId?: string) {
    const updated = await prisma.supplier.update({
      where: { id },
      data: {
        name: data.name,
        vendorType: data.vendorType,
        vendorCategory: data.vendorCategory,
        contactPerson: data.contactPerson,
        designation: data.designation,
        phone: data.phone,
        whatsapp: data.whatsapp || data.whatsappNumber,
        email: data.email,
        website: data.website,
        address: data.address,
        country: data.country,
        state: data.state,
        city: data.city,
        pincode: data.pincode,
        shippingAddress: data.shippingAddress,
        gstin: data.gstin,
        pan: data.pan,
        msmeNumber: data.msmeNumber,
        businessType: data.businessType,
        paymentTerms: data.paymentTerms,
        creditPeriod: data.creditPeriod ? Number(data.creditPeriod) : undefined,
        bankName: data.bankName,
        accountHolderName: data.accountHolderName,
        bankAccountNumber: data.bankAccountNumber,
        bankIfsc: data.bankIfsc,
        bankBranch: data.bankBranch,
        rating: data.rating ? Number(data.rating) : undefined,
        notes: data.notes,
        status: data.status
      }
    });

    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: id,
        action: 'VENDOR_UPDATED',
        description: `Vendor profile updated.`,
        performedById: userId
      }
    });

    return updated;
  }

  static async updateVendorStatus(id: string, companyId: string, status: string, userId?: string) {
    const updated = await prisma.supplier.update({
      where: { id },
      data: {
        status,
        isActive: status === 'ACTIVE'
      }
    });

    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: id,
        action: 'STATUS_CHANGED',
        description: `Vendor status changed to ${status}.`,
        performedById: userId
      }
    });

    return updated;
  }

  // ==========================================
  // 3. VENDOR PRODUCTS & PRICES
  // ==========================================
  static async getVendorProducts(companyId: string, query: any = {}) {
    const { supplierId, productId, itemId, search, status } = query;
    const where: any = { companyId };
    if (supplierId) where.supplierId = supplierId;
    if (productId) where.itemId = productId;
    if (itemId) where.itemId = itemId;
    if (status) where.status = status;
    if (search) {
      where.OR = [
        { productName: { contains: search } },
        { productCode: { contains: search } },
        { vendorProductCode: { contains: search } }
      ];
    }

    return prisma.vendorProduct.findMany({
      where,
      include: {
        Supplier: { select: { id: true, name: true, supplierCode: true } },
        item: { select: { id: true, name: true, itemCode: true, unit: true, purchasePrice: true } },
        priceHistory: { orderBy: { changeDate: 'desc' } }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  static async addVendorProduct(companyId: string, data: any, userId?: string) {
    const itemId = data.itemId;
    let productName = data.productName;
    let productCode = data.productCode;

    // If itemId provided, lookup item
    if (itemId && (!productName || !productCode)) {
      const it = await prisma.item.findUnique({ where: { id: itemId } });
      if (it) {
        productName = it.name;
        productCode = it.itemCode;
      }
    }

    // Upsert or create VendorProduct
    const existing = itemId
      ? await prisma.vendorProduct.findFirst({
          where: {
            companyId,
            supplierId: data.supplierId,
            itemId
          }
        })
      : productName
        ? await prisma.vendorProduct.findFirst({
            where: {
              companyId,
              supplierId: data.supplierId,
              productName: productName.trim()
            }
          })
        : null;

    const purchasePrice = Number(data.purchasePrice || 0);

    let vendorProduct;
    if (existing) {
      // Record price change if price differs
      if (Number(existing.purchasePrice) !== purchasePrice) {
        await prisma.vendorProductPriceHistory.create({
          data: {
            vendorProductId: existing.id,
            price: purchasePrice,
            previousPrice: existing.purchasePrice,
            changeDate: new Date(),
            changedById: userId,
            remarks: data.remarks || 'Price updated during vendor-product assignment'
          }
        });
      }

      vendorProduct = await prisma.vendorProduct.update({
        where: { id: existing.id },
        data: {
          vendorProductCode: data.vendorProductCode || existing.vendorProductCode,
          purchaseUnit: data.purchaseUnit || existing.purchaseUnit,
          purchasePrice,
          previousPrice: existing.purchasePrice,
          lastPriceChangeDate: new Date(),
          currency: data.currency || 'INR',
          gstRate: data.gstRate !== undefined ? Number(data.gstRate) : existing.gstRate,
          minOrderQty: data.minOrderQty !== undefined ? Number(data.minOrderQty) : existing.minOrderQty,
          maxOrderQty: data.maxOrderQty !== undefined ? Number(data.maxOrderQty) : existing.maxOrderQty,
          reorderSuggestion: data.reorderSuggestion !== undefined ? Number(data.reorderSuggestion) : existing.reorderSuggestion,
          leadTimeDays: data.leadTimeDays !== undefined ? Number(data.leadTimeDays) : existing.leadTimeDays,
          priceValidFrom: data.priceValidFrom ? new Date(data.priceValidFrom) : existing.priceValidFrom,
          priceValidUntil: data.priceValidUntil ? new Date(data.priceValidUntil) : existing.priceValidUntil,
          paymentTerms: data.paymentTerms || existing.paymentTerms,
          remarks: data.remarks || existing.remarks,
          status: 'ACTIVE'
        }
      });
    } else {
      vendorProduct = await prisma.vendorProduct.create({
        data: {
          companyId,
          supplierId: data.supplierId,
          itemId: itemId || null,
          productName: productName || 'Material / SKU',
          productCode: productCode || 'SKU-001',
          vendorProductCode: data.vendorProductCode,
          purchaseUnit: data.purchaseUnit || 'KG',
          purchasePrice,
          previousPrice: purchasePrice,
          lastPriceChangeDate: new Date(),
          currency: data.currency || 'INR',
          gstRate: data.gstRate !== undefined ? Number(data.gstRate) : 18,
          minOrderQty: data.minOrderQty !== undefined ? Number(data.minOrderQty) : 1,
          maxOrderQty: data.maxOrderQty !== undefined ? Number(data.maxOrderQty) : undefined,
          reorderSuggestion: data.reorderSuggestion !== undefined ? Number(data.reorderSuggestion) : undefined,
          leadTimeDays: data.leadTimeDays !== undefined ? Number(data.leadTimeDays) : 7,
          priceValidFrom: data.priceValidFrom ? new Date(data.priceValidFrom) : new Date(),
          priceValidUntil: data.priceValidUntil ? new Date(data.priceValidUntil) : undefined,
          paymentTerms: data.paymentTerms,
          remarks: data.remarks,
          status: 'ACTIVE'
        }
      });

      // Initial price history entry
      await prisma.vendorProductPriceHistory.create({
        data: {
          vendorProductId: vendorProduct.id,
          price: purchasePrice,
          previousPrice: purchasePrice,
          changeDate: new Date(),
          changedById: userId,
          remarks: 'Initial vendor price setup'
        }
      });
    }

    // Log vendor activity
    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: data.supplierId,
        action: 'PRODUCT_MAPPED',
        description: `Product ${productName} (${productCode}) mapped at ₹${purchasePrice}/${data.purchaseUnit || 'KG'}.`,
        performedById: userId
      }
    });

    return vendorProduct;
  }

  static async updateVendorProductPrice(id: string, companyId: string, data: any, userId?: string) {
    const existing = await prisma.vendorProduct.findUnique({ where: { id } });
    if (!existing) throw new Error('Vendor product mapping not found');

    const newPrice = Number(data.price);
    const oldPrice = Number(existing.purchasePrice);

    // 1. Record immutable price history
    await prisma.vendorProductPriceHistory.create({
      data: {
        vendorProductId: id,
        price: newPrice,
        previousPrice: oldPrice,
        changeDate: new Date(),
        changedById: userId,
        remarks: data.remarks || 'Vendor price updated'
      }
    });

    // 2. Update VendorProduct
    const updated = await prisma.vendorProduct.update({
      where: { id },
      data: {
        purchasePrice: newPrice,
        previousPrice: oldPrice,
        lastPriceChangeDate: new Date(),
        priceValidFrom: data.priceValidFrom ? new Date(data.priceValidFrom) : new Date(),
        priceValidUntil: data.priceValidUntil ? new Date(data.priceValidUntil) : undefined,
        remarks: data.remarks || existing.remarks
      }
    });

    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: existing.supplierId,
        action: 'PRICE_UPDATED',
        description: `Price for ${existing.productName} updated from ₹${oldPrice} to ₹${newPrice}.`,
        performedById: userId
      }
    });

    return updated;
  }

  static async deactivateVendorProduct(id: string, companyId: string, userId?: string) {
    const existing = await prisma.vendorProduct.findUnique({ where: { id } });
    if (!existing) throw new Error('Vendor product mapping not found');

    const updated = await prisma.vendorProduct.update({
      where: { id },
      data: { status: 'INACTIVE' }
    });

    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: existing.supplierId,
        action: 'PRODUCT_DEACTIVATED',
        description: `Product ${existing.productName} removed/deactivated from vendor catalogue. Historical POs preserved.`,
        performedById: userId
      }
    });

    return updated;
  }

  // ==========================================
  // 4. PURCHASE REQUISITIONS (PR)
  // ==========================================
  static async getRequisitions(companyId: string, query: any = {}) {
    const { status, search, departmentId } = query;
    const where: any = { companyId };
    if (status) where.status = status;
    if (departmentId) where.departmentId = departmentId;
    if (search) {
      where.OR = [
        { prNumber: { contains: search } },
        { reason: { contains: search } },
        { remarks: { contains: search } }
      ];
    }

    return prisma.purchaseRequisition.findMany({
      where,
      include: {
        department: { select: { id: true, name: true, code: true } },
        items: {
          include: {
            item: { select: { id: true, name: true, itemCode: true, unit: true, purchasePrice: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  static async getRequisitionById(id: string, companyId: string) {
    return prisma.purchaseRequisition.findFirst({
      where: { id, companyId },
      include: {
        department: true,
        items: {
          include: { item: true }
        }
      }
    });
  }

  static async createRequisition(companyId: string, data: any, userId?: string) {
    const year = new Date().getFullYear();
    const count = await prisma.purchaseRequisition.count({ where: { companyId } });
    const autoPRNumber = `PR-${year}-${String(count + 1).padStart(5, '0')}`;
    const prNumber = data.prNumber || autoPRNumber;

    return prisma.purchaseRequisition.create({
      data: {
        companyId,
        prNumber,
        departmentId: data.departmentId || undefined,
        requestDate: data.requestDate ? new Date(data.requestDate) : new Date(),
        requiredByDate: data.requiredByDate ? new Date(data.requiredByDate) : new Date(Date.now() + 7 * 86400000),
        requestedById: userId,
        preferredVendorId: data.preferredVendorId || undefined,
        priority: data.priority || 'MEDIUM',
        reason: data.reason,
        remarks: data.remarks,
        status: data.status || 'SUBMITTED',
        items: {
          create: (data.items || []).map((it: any) => ({
            itemId: it.itemId || undefined,
            productName: it.productName || it.name || 'Requested Item',
            productCode: it.productCode || it.itemCode || 'SKU',
            quantity: Number(it.quantity || 1),
            unit: it.unit || 'KG',
            estimatedRate: Number(it.estimatedRate || 0),
            requiredDate: it.requiredDate ? new Date(it.requiredDate) : undefined,
            status: 'PENDING',
            notes: it.notes
          }))
        }
      },
      include: {
        department: true,
        items: true
      }
    });
  }

  static async updateRequisitionStatus(id: string, companyId: string, status: string, userId?: string) {
    return prisma.purchaseRequisition.update({
      where: { id },
      data: {
        status,
        approvedById: ['APPROVED', 'REJECTED'].includes(status) ? userId : undefined
      }
    });
  }

  static async convertRequisitionToPO(id: string, companyId: string, data: any, userId?: string) {
    const pr = await prisma.purchaseRequisition.findUnique({
      where: { id },
      include: { items: true }
    });
    if (!pr) throw new Error('Requisition not found');
    if (pr.status !== 'APPROVED') throw new Error('Requisition must be approved before conversion to Purchase Order');

    const supplierId = data.supplierId || pr.preferredVendorId;
    if (!supplierId) throw new Error('Vendor / Supplier is required to create Purchase Order');

    // Create PO from PR items
    const po = await this.createOrder(companyId, {
      supplierId,
      prId: pr.id,
      deliveryDate: pr.requiredByDate,
      specialInstructions: `Created from Requisition ${pr.prNumber}. Reason: ${pr.reason || 'N/A'}`,
      items: pr.items.map(it => ({
        itemId: it.itemId,
        productName: it.productName,
        productCode: it.productCode,
        quantity: Number(it.quantity),
        unit: it.unit,
        unitRate: Number(it.estimatedRate || 0),
        taxRate: 18
      }))
    }, userId);

    // Update PR status
    await prisma.purchaseRequisition.update({
      where: { id },
      data: { status: 'PO_CREATED' }
    });

    return po;
  }

  // ==========================================
  // 5. ORDER MRP, STOCK SHORTAGE & PURCHASE REQUIREMENTS
  // ==========================================
  static async getOrderMaterialRequirements(companyId: string) {
    const activeStatuses = [
      'NEW',
      'PENDING_APPROVAL',
      'CONFIRMED',
      'APPROVED',
      'IN_PROGRESS',
      'PARTIALLY_DISPATCHED',
      'PARTIALLY_COMPLETED',
      'PROCESSING',
      'PENDING_DISPATCH',
      'READY_FOR_DELIVERY'
    ];

    const [openOrders, initialItems, pendingPOItems, vendorProducts] = await Promise.all([
      prisma.salesOrder.findMany({
        where: { companyId, status: { in: activeStatuses } },
        include: {
          customer: { select: { id: true, name: true } },
          items: {
            include: {
              item: true
            }
          }
        },
        orderBy: { orderDate: 'asc' }
      }),
      prisma.item.findMany({
        where: { companyId, isActive: true },
        include: {
          batches: { where: { isDepleted: false } },
          category: true
        }
      }),
      prisma.purchaseOrderItem.findMany({
        where: {
          po: {
            companyId,
            status: { in: ['APPROVED', 'SENT_TO_VENDOR', 'PARTIALLY_RECEIVED'] }
          }
        },
        select: {
          itemId: true,
          quantity: true,
          receivedQuantity: true,
          po: { select: { poNumber: true, deliveryDate: true, supplier: { select: { name: true } } } }
        }
      }),
      prisma.vendorProduct.findMany({
        where: { companyId, status: 'ACTIVE' },
        include: { Supplier: { select: { id: true, name: true, phone: true } } }
      })
    ]);

    let syncedNewItem = false;

    // Ensure every item referenced in open orders has an Inventory Item
    for (const order of openOrders) {
      for (const soi of order.items) {
        if (!soi.itemId && soi.productNameSnapshot) {
          const synced = await InventorySyncService.ensureItemForProduct(prisma, companyId, {
            productCode: soi.productCodeSnapshot,
            productName: soi.productNameSnapshot,
            unit: soi.unit,
            sellingPrice: Number(soi.unitRate ?? 0)
          });
          if (synced) syncedNewItem = true;
        }
      }
    }

    const items = syncedNewItem
      ? await prisma.item.findMany({
          where: { companyId, isActive: true },
          include: {
            batches: { where: { isDepleted: false } },
            category: true
          }
        })
      : initialItems;

    const itemById = new Map(items.map((it) => [it.id, it]));
    const findItemForProductLine = (soi: any) => {
      if (soi.itemId && itemById.has(soi.itemId)) return itemById.get(soi.itemId);
      const code = (soi.productCodeSnapshot || '').toUpperCase().trim();
      const name = (soi.productNameSnapshot || '').toLowerCase().trim();
      return items.find(
        (it) =>
          (code && it.itemCode.toUpperCase().trim() === code) ||
          (name && it.name.toLowerCase().trim() === name)
      );
    };

    const physicalStockMap = new Map<string, number>();
    const remainingReadyStock = new Map<string, number>();
    for (const it of items) {
      const stock = it.batches.reduce((sum, b) => sum + Number(b.quantity || 0), 0);
      physicalStockMap.set(it.id, stock);
      remainingReadyStock.set(it.id, stock);
    }

    const incomingMap: Record<string, { incomingQty: number; poNumbers: string[] }> = {};
    pendingPOItems.forEach((poi) => {
      if (!poi.itemId) return;
      if (!incomingMap[poi.itemId]) incomingMap[poi.itemId] = { incomingQty: 0, poNumbers: [] };
      const pendingIncoming = Math.max(0, Number(poi.quantity) - Number(poi.receivedQuantity || 0));
      incomingMap[poi.itemId].incomingQty += pendingIncoming;
      if (!incomingMap[poi.itemId].poNumbers.includes(poi.po.poNumber)) {
        incomingMap[poi.itemId].poNumbers.push(poi.po.poNumber);
      }
    });

    interface OrderDemandBreakdown {
      orderId: string;
      orderNumber: string;
      customerName: string;
      productName: string;
      productShortfallQty: number;
      productUnit: string;
      requiredQty: number;
    }

    const demandMap = new Map<
      string,
      {
        orderRequiredQty: number;
        orders: string[];
        breakdown: OrderDemandBreakdown[];
      }
    >();

    const addDemand = (itemId: string, qty: number, info: OrderDemandBreakdown) => {
      if (qty <= 0) return;
      const entry = demandMap.get(itemId) || { orderRequiredQty: 0, orders: [], breakdown: [] };
      entry.orderRequiredQty = Math.round((entry.orderRequiredQty + qty) * 10000) / 10000;
      if (!entry.orders.includes(info.orderNumber)) {
        entry.orders.push(info.orderNumber);
      }
      entry.breakdown.push(info);
      demandMap.set(itemId, entry);
    };

    const orderShortfalls: Array<any> = [];

    for (const order of openOrders) {
      for (const soi of order.items) {
        const orderedQty = Number(soi.quantity || 0);
        const dispatchedQty = Number(soi.dispatchedQuantity || 0);
        const pendingOrderQty = Math.max(0, orderedQty - dispatchedQty);
        if (pendingOrderQty <= 0) continue;

        const finishedItem = findItemForProductLine(soi);
        const prodName = soi.productNameSnapshot || finishedItem?.name || 'Product';
        const prodCode = soi.productCodeSnapshot || finishedItem?.itemCode || '';
        const prodUnit = (finishedItem?.unit || soi.unit || 'KG').toUpperCase();
        const pendingQty = computeBaseQuantity({
          quantity: pendingOrderQty,
          unit: soi.unit,
          baseUnit: prodUnit
        });

        const availReady = finishedItem ? remainingReadyStock.get(finishedItem.id) || 0 : 0;
        const readyStockUsed = Math.min(availReady, pendingQty);
        if (finishedItem) {
          remainingReadyStock.set(finishedItem.id, Math.max(0, availReady - readyStockUsed));
        }

        const shortfallQty = Math.max(0, Math.round((pendingQty - readyStockUsed) * 10000) / 10000);
        if (shortfallQty <= 0) continue;

        const hasRecipe = false;
        const ingredientsNeeded: Array<any> = [];

        if (finishedItem) {
          addDemand(finishedItem.id, shortfallQty, {
            orderId: order.id,
            orderNumber: order.orderNumber,
            customerName: order.customer?.name || 'Customer',
            productName: prodName,
            productShortfallQty: shortfallQty,
            productUnit: prodUnit,
            requiredQty: shortfallQty
          });
        }

        orderShortfalls.push({
          orderId: order.id,
          orderNumber: order.orderNumber,
          orderDate: order.orderDate,
          deliveryDate: order.deliveryDate,
          status: order.status,
          customerName: order.customer?.name || 'Customer',
          productId: soi.itemId,
          productName: prodName,
          productCode: prodCode,
          unit: prodUnit,
          orderUnit: soi.unit,
          packLabel: null,
          orderedQty,
          dispatchedQty,
          pendingOrderQty,
          pendingQty,
          readyStockUsed,
          shortfallQty,
          hasRecipe,
          ingredientsNeeded
        });
      }
    }

    const purchaseRequirements: Array<any> = [];
    const lowStockAlertsOnly: Array<any> = [];

    for (const it of items) {
      const physicalStock = physicalStockMap.get(it.id) || 0;
      const demand = demandMap.get(it.id);
      const orderRequiredQty = demand?.orderRequiredQty || 0;
      const incomingInfo = incomingMap[it.id] || { incomingQty: 0, poNumbers: [] };
      const reorderLevel = Number(it.reorderPoint || it.minStockLevel || 0);

      const orderShortageQty = Math.max(0, Math.round((orderRequiredQty - physicalStock) * 10000) / 10000);
      const netToPurchaseQty = Math.max(
        0,
        Math.round((orderRequiredQty - physicalStock - incomingInfo.incomingQty) * 10000) / 10000
      );

      const mappedVendors = vendorProducts
        .filter((vp) => vp.itemId === it.id)
        .map((vp) => ({
          vendorId: vp.supplierId,
          vendorName: vp.Supplier?.name || 'Vendor',
          vendorPhone: vp.Supplier?.phone,
          price: Number(vp.purchasePrice),
          unit: vp.purchaseUnit,
          leadTimeDays: vp.leadTimeDays,
          minOrderQty: Number(vp.minOrderQty)
        }))
        .sort((a, b) => a.price - b.price);

      const availableAfterOrders = Math.max(0, Math.round((physicalStock - orderRequiredQty) * 10000) / 10000);

      if (orderRequiredQty > 0) {
        const entry = {
          itemId: it.id,
          itemName: it.name,
          itemCode: it.itemCode,
          itemType: it.itemType || 'RAW_MATERIAL',
          category: it.category?.name || (it.itemType === 'FINISHED_GOODS' ? 'Finished Product' : 'Raw Material'),
          unit: it.unit,
          estimatedRate: Number(it.purchasePrice || it.standardCost || 0),
          physicalStock,
          reservedStock: orderRequiredQty,
          availableStock: availableAfterOrders,
          orderRequiredQty,
          shortageQuantity: orderShortageQty,
          netToPurchaseQty,
          suggestedPurchaseQty: netToPurchaseQty > 0 ? netToPurchaseQty : orderShortageQty,
          reorderLevel,
          demandingOrders: demand?.orders || [],
          orderBreakdown: demand?.breakdown || [],
          incomingQuantity: incomingInfo.incomingQty,
          pendingPOs: incomingInfo.poNumbers,
          suggestedVendors: mappedVendors,
          reasonType: 'ORDER_SHORTAGE',
          alertMessage:
            orderShortageQty > 0
              ? `Short by ${orderShortageQty} ${it.unit} for active orders (Need ${orderRequiredQty} ${it.unit}, In Stock ${physicalStock} ${it.unit}).`
              : `Covered by current stock (${physicalStock} ${it.unit} in stock vs ${orderRequiredQty} ${it.unit} needed).`
        };
        purchaseRequirements.push(entry);
      } else if (reorderLevel > 0 && physicalStock <= reorderLevel) {
        const thresholdShort = Math.max(0, reorderLevel - physicalStock);
        lowStockAlertsOnly.push({
          itemId: it.id,
          itemName: it.name,
          itemCode: it.itemCode,
          itemType: it.itemType || 'RAW_MATERIAL',
          category: it.category?.name || 'Raw Material',
          unit: it.unit,
          estimatedRate: Number(it.purchasePrice || it.standardCost || 0),
          physicalStock,
          reservedStock: 0,
          availableStock: physicalStock,
          orderRequiredQty: 0,
          shortageQuantity: thresholdShort,
          netToPurchaseQty: Math.max(0, thresholdShort - incomingInfo.incomingQty),
          suggestedPurchaseQty: Math.max(thresholdShort, reorderLevel),
          reorderLevel,
          demandingOrders: [],
          orderBreakdown: [],
          incomingQuantity: incomingInfo.incomingQty,
          pendingPOs: incomingInfo.poNumbers,
          suggestedVendors: mappedVendors,
          reasonType: 'LOW_STOCK',
          alertMessage: `Low Stock Alert: Available ${physicalStock} ${it.unit} is at or below reorder threshold (${reorderLevel} ${it.unit}).`
        });
      }
    }

    purchaseRequirements.sort((a, b) => b.shortageQuantity - a.shortageQuantity);

    const shortItems = purchaseRequirements.filter((r) => r.shortageQuantity > 0);
    return {
      orderShortfalls,
      purchaseRequirements,
      lowStockItems: lowStockAlertsOnly,
      summary: {
        ordersWithShortageCount: new Set(orderShortfalls.map((o) => o.orderId)).size,
        totalItemsRequiredCount: purchaseRequirements.length,
        shortItemsCount: shortItems.length,
        estimatedPurchaseCost: shortItems.reduce(
          (sum, it) => sum + Number(it.shortageQuantity) * Number(it.estimatedRate || 0),
          0
        )
      }
    };
  }

  static async getStockShortageAlerts(companyId: string) {
    const mrp = await this.getOrderMaterialRequirements(companyId);
    // Return order shortage items (where shortage > 0) first, followed by low-stock items
    return [
      ...mrp.purchaseRequirements.filter((r) => r.shortageQuantity > 0),
      ...mrp.lowStockItems
    ];
  }

  static async createBulkRequisitionFromShortages(companyId: string, data: any, userId?: string) {
    const reqItems = Array.isArray(data?.items) ? data.items : [];
    const validItems = reqItems.filter((it: any) => it.itemId && Number(it.quantity) > 0);
    if (validItems.length === 0) {
      throw new Error('Select at least one shortage item with quantity > 0');
    }

    const dbItems = await prisma.item.findMany({
      where: { companyId, id: { in: validItems.map((v: any) => v.itemId) } }
    });
    const dbItemMap = new Map(dbItems.map((it) => [it.id, it]));

    return this.createRequisition(
      companyId,
      {
        priority: data.priority || 'HIGH',
        reason: data.reason || 'Order & Raw Material Shortage Procurement',
        remarks: data.remarks || `Auto-generated purchase requisition for ${validItems.length} short item(s) across active sales orders`,
        items: validItems.map((v: any) => {
          const it = dbItemMap.get(v.itemId);
          return {
            itemId: v.itemId,
            productName: it?.name || v.productName || 'Material',
            productCode: it?.itemCode || v.productCode || 'SKU',
            quantity: Number(v.quantity),
            unit: v.unit || it?.unit || 'KG',
            estimatedRate: Number(v.estimatedRate ?? it?.purchasePrice ?? it?.standardCost ?? 0),
            notes: v.notes || undefined
          };
        })
      },
      userId
    );
  }

  static async createRequisitionFromShortage(companyId: string, data: any, userId?: string) {
    const { itemId, suggestedPurchaseQty, reason, priority } = data;
    const it = await prisma.item.findUnique({ where: { id: itemId } });
    if (!it) throw new Error('Item not found');

    return this.createRequisition(companyId, {
      priority: priority || 'HIGH',
      reason: reason || `Automated reorder from Low Stock / Order Shortage Alert (${it.name})`,
      remarks: `System-generated shortage requisition for ${it.name} (${it.itemCode})`,
      items: [
        {
          itemId: it.id,
          productName: it.name,
          productCode: it.itemCode,
          quantity: Number(suggestedPurchaseQty || it.reorderPoint || 50),
          unit: it.unit,
          estimatedRate: Number(it.purchasePrice || it.standardCost || 0)
        }
      ]
    }, userId);
  }

  // ==========================================
  // 6. PURCHASE ORDERS (PO)
  // ==========================================
  static async getOrders(companyId: string, query: any = {}) {
    const { status, supplierId, search, startDate, endDate } = query;
    const where: any = { companyId };

    if (status) where.status = status;
    if (supplierId) where.supplierId = supplierId;

    if (startDate && endDate) {
      where.poDate = { gte: new Date(startDate), lte: new Date(endDate) };
    } else if (startDate) {
      where.poDate = { gte: new Date(startDate) };
    } else if (endDate) {
      where.poDate = { lte: new Date(endDate) };
    }

    if (search) {
      where.OR = [
        { poNumber: { contains: search } },
        { supplier: { name: { contains: search } } },
        { vendorQuotationRef: { contains: search } }
      ];
    }

    return prisma.purchaseOrder.findMany({
      where,
      include: {
        supplier: { select: { id: true, name: true, supplierCode: true, phone: true, gstin: true, email: true } },
        items: {
          include: {
            item: { select: { id: true, name: true, itemCode: true } }
          }
        },
        _count: { select: { grns: true, purchaseReturns: true } }
      },
      orderBy: { poDate: 'desc' }
    });
  }

  static async getOrderById(id: string, companyId: string) {
    return prisma.purchaseOrder.findFirst({
      where: { id, companyId },
      include: {
        supplier: true,
        pr: true,
        items: {
          include: {
            item: true
          }
        },
        grns: {
          include: {
            items: true,
            warehouse: true
          }
        },
        purchaseReturns: {
          include: { items: true }
        }
      }
    });
  }

  static async createOrder(companyId: string, data: any, userId?: string) {
    const year = new Date().getFullYear();
    const count = await prisma.purchaseOrder.count({ where: { companyId } });
    const autoPONumber = `PO-${year}-${String(count + 1).padStart(5, '0')}`;
    const poNumber = data.poNumber || autoPONumber;

    // Supplier lookup for state-based GST
    const supplier = await prisma.supplier.findUnique({ where: { id: data.supplierId } });
    if (!supplier) throw new Error('Supplier / Vendor not found');

    const company = await prisma.company.findUnique({ where: { id: companyId } });
    const isInterstate = Boolean(
      supplier.state &&
      company?.state &&
      supplier.state.trim().toLowerCase() !== company.state.trim().toLowerCase()
    );

    // Calculate item and summary totals
    let subTotal = 0;
    let totalDiscount = 0;
    let totalTaxable = 0;
    let totalTax = 0;
    let totalCgst = 0;
    let totalSgst = 0;
    let totalIgst = 0;

    const itemsData = (data.items || []).map((it: any) => {
      const qty = Number(it.quantity || 1);
      const rate = Number(it.unitRate ?? it.unitPrice ?? 0);
      const discPercent = Number(it.discountPercent || 0);
      const gross = qty * rate;
      const discAmt = gross * (discPercent / 100);
      const taxable = gross - discAmt;

      const gstRate = Number(it.taxRate !== undefined ? it.taxRate : 18);
      const taxAmt = taxable * (gstRate / 100);

      let cgst = 0;
      let sgst = 0;
      let igst = 0;

      if (isInterstate) {
        igst = taxAmt;
      } else {
        cgst = taxAmt / 2;
        sgst = taxAmt / 2;
      }

      const totalItem = taxable + taxAmt;

      subTotal += gross;
      totalDiscount += discAmt;
      totalTaxable += taxable;
      totalTax += taxAmt;
      totalCgst += cgst;
      totalSgst += sgst;
      totalIgst += igst;

      return {
        itemId: it.itemId || undefined,
        productName: it.productName || it.name,
        productCode: it.productCode || it.itemCode,
        vendorProductCode: it.vendorProductCode,
        quantity: qty,
        receivedQuantity: 0,
        unit: it.unit || 'KG',
        unitRate: rate,
        discountPercent: discPercent,
        taxableAmount: taxable,
        taxRate: gstRate,
        taxAmount: taxAmt,
        cgstRate: isInterstate ? 0 : gstRate / 2,
        cgstAmount: cgst,
        sgstRate: isInterstate ? 0 : gstRate / 2,
        sgstAmount: sgst,
        igstRate: isInterstate ? gstRate : 0,
        igstAmount: igst,
        totalAmount: totalItem,
        expectedDeliveryDate: it.expectedDeliveryDate ? new Date(it.expectedDeliveryDate) : undefined,
        remarks: it.remarks
      };
    });

    const freightCharges = Number(data.freightCharges || 0);
    const otherCharges = Number(data.otherCharges || 0);
    const rawGrandTotal = totalTaxable + totalTax + freightCharges + otherCharges;
    const roundedGrandTotal = Math.round(rawGrandTotal);
    const roundOff = roundedGrandTotal - rawGrandTotal;

    // Strict Rule: Creating/Approving PO does NOT increase physical stock
    const po = await prisma.purchaseOrder.create({
      data: {
        companyId,
        poNumber,
        poDate: data.poDate ? new Date(data.poDate) : new Date(),
        supplierId: data.supplierId,
        prId: data.prId || undefined,
        deliveryDate: data.deliveryDate
          ? new Date(data.deliveryDate)
          : data.expectedDeliveryDate
            ? new Date(data.expectedDeliveryDate)
            : new Date(Date.now() + 7 * 86400000),
        vendorQuotationRef: data.vendorQuotationRef || data.quotationReference,
        billingAddress: data.billingAddress || company?.address || '',
        deliveryAddress: data.deliveryAddress || company?.address || '',
        shippingMethod: data.shippingMethod || 'ROAD_TRANSPORT',
        deliveryTerms: data.deliveryTerms || 'DOOR_DELIVERY',
        specialInstructions: data.specialInstructions,
        internalRemarks: data.internalRemarks,
        subTotal,
        discountAmount: totalDiscount,
        taxableAmount: totalTaxable,
        taxAmount: totalTax,
        cgstAmount: totalCgst,
        sgstAmount: totalSgst,
        igstAmount: totalIgst,
        freightCharges,
        otherCharges,
        roundOff,
        grandTotal: roundedGrandTotal,
        status: data.status || 'APPROVED', // Default approved or draft
        paymentTerms: data.paymentTerms || supplier.paymentTerms,
        createdById: userId,
        approvedById: data.status === 'APPROVED' ? userId : undefined,
        approvedAt: data.status === 'APPROVED' ? new Date() : undefined,
        items: {
          create: itemsData
        }
      },
      include: {
        supplier: true,
        items: true
      }
    });

    // Log vendor activity
    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: data.supplierId,
        action: 'PO_CREATED',
        description: `Purchase Order ${po.poNumber} issued for ₹${roundedGrandTotal}.`,
        performedById: userId
      }
    });

    return po;
  }

  static async updateOrderStatus(id: string, companyId: string, status: string, userId?: string, reason?: string) {
    const updateData: any = { status };
    if (status === 'APPROVED') {
      updateData.approvedById = userId;
      updateData.approvedAt = new Date();
    } else if (status === 'REJECTED') {
      updateData.rejectedById = userId;
      updateData.rejectedAt = new Date();
      updateData.rejectionReason = reason;
    } else if (status === 'CANCELLED') {
      updateData.cancelledById = userId;
      updateData.cancelledAt = new Date();
      updateData.cancellationReason = reason;
    }

    const updated = await prisma.purchaseOrder.update({
      where: { id },
      data: updateData,
      include: { supplier: true }
    });

    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: updated.supplierId,
        action: 'PO_STATUS_CHANGED',
        description: `Purchase Order ${updated.poNumber} status updated to ${status}.${reason ? ` Reason: ${reason}` : ''}`,
        performedById: userId
      }
    });

    return updated;
  }

  // ==========================================
  // 7. GOODS RECEIPT NOTE (GRN)
  // ==========================================
  static async getGRNs(companyId: string, query: any = {}) {
    const { status, qcStatus, supplierId, purchaseOrderId, search } = query;
    const where: any = { companyId };

    if (status) where.status = status;
    if (qcStatus) where.qcStatus = qcStatus;
    if (supplierId) where.supplierId = supplierId;
    if (purchaseOrderId) where.purchaseOrderId = purchaseOrderId;
    if (search) {
      where.OR = [
        { grnNumber: { contains: search } },
        { challanNumber: { contains: search } },
        { vehicleNumber: { contains: search } },
        { purchaseOrder: { poNumber: { contains: search } } },
        { supplier: { name: { contains: search } } }
      ];
    }

    return prisma.gRN.findMany({
      where,
      include: {
        supplier: { select: { id: true, name: true, supplierCode: true } },
        purchaseOrder: { select: { id: true, poNumber: true, status: true, grandTotal: true } },
        warehouse: { select: { id: true, name: true, code: true } },
        items: true
      },
      orderBy: { grnDate: 'desc' }
    });
  }

  static async getGRNById(id: string, companyId: string) {
    return prisma.gRN.findFirst({
      where: { id, companyId },
      include: {
        supplier: true,
        purchaseOrder: { include: { items: true } },
        warehouse: true,
        items: true
      }
    });
  }

  static async createAndApproveGRN(companyId: string, data: any, userId?: string) {
    const year = new Date().getFullYear();
    const count = await prisma.gRN.count({ where: { companyId } });
    const autoGRNNumber = `GRN-${year}-${String(count + 1).padStart(5, '0')}`;
    const grnNumber = data.grnNumber || autoGRNNumber;

    // Use interactive transaction to guarantee ACID inventory invariant
    return prisma.$transaction(async (tx) => {
      let resolvedSupplierId = data.supplierId;
      if (!resolvedSupplierId && data.purchaseOrderId) {
        const poHeader = await tx.purchaseOrder.findUnique({
          where: { id: data.purchaseOrderId },
          select: { supplierId: true }
        });
        resolvedSupplierId = poHeader?.supplierId;
      }

      // 1. Create GRN Header
      const grn = await tx.gRN.create({
        data: {
          companyId,
          grnNumber,
          grnDate: data.grnDate ? new Date(data.grnDate) : new Date(),
          purchaseOrderId: data.purchaseOrderId,
          supplierId: resolvedSupplierId,
          warehouseId: data.warehouseId,
          challanNumber: data.challanNumber,
          challanDate: data.challanDate ? new Date(data.challanDate) : new Date(),
          vehicleNumber: data.vehicleNumber,
          status: 'APPROVED',
          qcStatus: data.qcStatus || 'PASSED',
          inspectedById: userId,
          inspectedAt: new Date(),
          approvedById: userId,
          approvedAt: new Date(),
          notes: data.notes || data.remarks
        }
      });

      // 2. Process Items
      for (const item of data.items) {
        const receivedQty = Number(item.receivedQuantity);
        const acceptedQty = Number(item.acceptedQuantity || 0);
        const rejectedQty = Number(item.rejectedQuantity || 0);
        const damagedQty = Number(item.damagedQuantity || 0);

        if (acceptedQty + rejectedQty > receivedQty) {
          throw new Error(`Accepted quantity (${acceptedQty}) + Rejected quantity (${rejectedQty}) cannot exceed received quantity (${receivedQty}).`);
        }

        const batchNum = item.batchNumber || `BATCH-${Date.now().toString().slice(-6)}`;

        // Resolve Inventory itemId if GRN item was linked via productName
        let resolvedGrnItemId = item.itemId || undefined;
        if (!resolvedGrnItemId && (item.productName || item.itemName)) {
          const synced = await InventorySyncService.ensureItemForProduct(tx, companyId, {
            productCode: item.productCode,
            productName: item.productName || item.itemName,
            unit: item.unit || 'KG',
            sellingPrice: Number(item.unitRate || 0)
          });
          if (synced) resolvedGrnItemId = synced.id;
        }

        // Create GRNItem
        const itemRate = Number(item.unitRate ?? item.unitPrice ?? 0);
        await tx.gRNItem.create({
          data: {
            grnId: grn.id,
            itemId: resolvedGrnItemId,
            productName: item.productName || item.itemName,
            poItemId: item.poItemId || undefined,
            receivedQuantity: receivedQty,
            acceptedQuantity: acceptedQty,
            rejectedQuantity: rejectedQty,
            damagedQuantity: damagedQty,
            quarantineQuantity: 0,
            unit: item.unit || 'KG',
            unitRate: itemRate,
            batchNumber: batchNum,
            manufacturingDate: item.manufacturingDate ? new Date(item.manufacturingDate) : undefined,
            expiryDate: item.expiryDate ? new Date(item.expiryDate) : undefined,
            storageLocation: item.storageLocation || 'STORE-MAIN',
            qcStatus: 'NOT_REQUIRED',
            rejectionReason: item.rejectionReason,
            remarks: item.remarks
          }
        });

        // Update PO item receivedQuantity
        if (item.poItemId) {
          await tx.purchaseOrderItem.update({
            where: { id: item.poItemId },
            data: { receivedQuantity: { increment: acceptedQty } }
          });
        }

        // STRICT INVENTORY UPDATE:
        // Increase stock batch & post to StockTransaction ledger ONLY for acceptedQuantity!
        if (acceptedQty > 0 && resolvedGrnItemId) {
          const existingBatch = await tx.stockBatch.findUnique({
            where: {
              companyId_itemId_warehouseId_batchNumber: {
                companyId,
                itemId: resolvedGrnItemId,
                warehouseId: data.warehouseId,
                batchNumber: batchNum
              }
            }
          });

          let batchId: string;
          if (existingBatch) {
            const updatedBatch = await tx.stockBatch.update({
              where: { id: existingBatch.id },
              data: {
                quantity: { increment: acceptedQty },
                isDepleted: false
              }
            });
            batchId = updatedBatch.id;
          } else {
            const newBatch = await tx.stockBatch.create({
              data: {
                companyId,
                itemId: resolvedGrnItemId,
                warehouseId: data.warehouseId,
                batchNumber: batchNum,
                quantity: acceptedQty,
                costPerUnit: Number(item.unitRate || 0),
                manufacturingDate: item.manufacturingDate ? new Date(item.manufacturingDate) : undefined,
                expiryDate: item.expiryDate ? new Date(item.expiryDate) : undefined
              }
            });
            batchId = newBatch.id;
          }

          // Balance calculation
          const currentBatches = await tx.stockBatch.findMany({
            where: { itemId: resolvedGrnItemId, isDepleted: false }
          });
          const totalCurrent = currentBatches.reduce((sum, b) => sum + Number(b.quantity), 0);

          // Post to immutable StockTransaction ledger
          await tx.stockTransaction.create({
            data: {
              companyId,
              itemId: resolvedGrnItemId,
              warehouseId: data.warehouseId,
              batchId,
              transactionType: 'GRN_RECEIPT',
              referenceType: 'GRN',
              referenceId: grn.id,
              quantity: acceptedQty,
              balanceAfter: totalCurrent,
              unitCost: Number(item.unitRate || 0),
              notes: `Goods received via ${grn.grnNumber} (PO: ${data.purchaseOrderId})`
            }
          });
        }
      }

      // 3. Check PO Completion
      const poItems = await tx.purchaseOrderItem.findMany({
        where: { poId: data.purchaseOrderId }
      });
      const allReceived = poItems.every(i => Number(i.receivedQuantity) >= Number(i.quantity));
      const anyReceived = poItems.some(i => Number(i.receivedQuantity) > 0);

      await tx.purchaseOrder.update({
        where: { id: data.purchaseOrderId },
        data: {
          status: allReceived ? 'COMPLETED' : anyReceived ? 'PARTIALLY_RECEIVED' : 'APPROVED'
        }
      });

      // 4. Log vendor activity
      await tx.vendorActivity.create({
        data: {
          companyId,
          supplierId: data.supplierId,
          action: 'GRN_APPROVED',
          description: `GRN ${grn.grnNumber} approved. Usable physical stock ledger updated.`,
          performedById: userId
        }
      });

      return tx.gRN.findUnique({
        where: { id: grn.id },
        include: { items: true, supplier: true, warehouse: true }
      });
    });
  }

  // ==========================================
  // 8. QUALITY INSPECTION
  // ==========================================
  static async getInspections(companyId: string, query: any = {}) {
    return prisma.qualityInspection.findMany({
      where: { companyId },
      include: {
        item: { select: { id: true, name: true, itemCode: true, unit: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  static async createInspection(companyId: string, data: any, userId?: string) {
    const year = new Date().getFullYear();
    const count = await prisma.qualityInspection.count({ where: { companyId } });
    const autoNumber = `QC-${year}-${String(count + 1).padStart(5, '0')}`;

    return prisma.qualityInspection.create({
      data: {
        companyId,
        inspectionNumber: data.inspectionNumber || autoNumber,
        referenceType: data.referenceType || 'GRN',
        referenceId: data.referenceId || data.grnId || 'N/A',
        itemId: data.itemId,
        batchNumber: data.batchNumber,
        sampleSize: Number(data.sampleSize || 1),
        acceptedQuantity: Number(data.acceptedQuantity || 0),
        rejectedQuantity: Number(data.rejectedQuantity || 0),
        status: data.status || 'PASSED',
        inspectionParameters: typeof data.inspectionParameters === 'string'
          ? data.inspectionParameters
          : JSON.stringify(data.inspectionParameters || {}),
        inspectedById: userId,
        remarks: data.remarks
      }
    });
  }

  // ==========================================
  // 9. PURCHASE RETURNS & PHYSICAL DISPATCH
  // ==========================================
  static async getReturns(companyId: string, query: any = {}) {
    const { supplierId, status, search } = query;
    const where: any = { companyId };
    if (supplierId) where.supplierId = supplierId;
    if (status) where.status = status;
    if (search) {
      where.OR = [
        { returnNumber: { contains: search } },
        { returnReason: { contains: search } },
        { trackingNumber: { contains: search } }
      ];
    }

    return prisma.purchaseReturn.findMany({
      where,
      include: {
        Supplier: { select: { id: true, name: true, supplierCode: true, phone: true } },
        purchaseOrder: { select: { id: true, poNumber: true } },
        grn: { select: { id: true, grnNumber: true } },
        items: true,
        VendorSettlement: true
      },
      orderBy: { returnDate: 'desc' }
    });
  }

  static async getReturnById(id: string, companyId: string) {
    return prisma.purchaseReturn.findFirst({
      where: { id, companyId },
      include: {
        Supplier: true,
        purchaseOrder: true,
        grn: true,
        items: true,
        VendorSettlement: true
      }
    });
  }

  static async createReturn(companyId: string, data: any, userId?: string) {
    const year = new Date().getFullYear();
    const count = await prisma.purchaseReturn.count({ where: { companyId } });
    const autoReturnNumber = `PRN-${year}-${String(count + 1).padStart(5, '0')}`;
    const returnNumber = data.returnNumber || autoReturnNumber;

    let totalReturnValue = 0;
    const itemsData = (data.items || []).map((it: any) => {
      const qty = Number(it.returnQuantity ?? it.quantity ?? 1);
      const rate = Number(it.unitRate ?? it.unitPrice ?? 0);
      const amount = qty * rate;
      const taxRate = Number(it.taxRate || 0);
      const taxAmt = amount * (taxRate / 100);
      const grandTotal = amount + taxAmt;
      totalReturnValue += grandTotal;

      return {
        itemId: it.itemId || undefined,
        productName: it.productName || 'Returned Product',
        productCode: it.productCode || 'SKU',
        batchNumber: it.batchNumber,
        returnQuantity: qty,
        unit: it.unit || 'KG',
        unitRate: rate,
        totalAmount: amount,
        taxRate,
        taxAmount: taxAmt,
        grandTotal,
        returnReason: it.returnReason || data.returnReason || 'QUALITY_ISSUE',
        remarks: it.remarks
      };
    });

    const purchaseReturn = await prisma.purchaseReturn.create({
      data: {
        companyId,
        returnNumber,
        supplierId: data.supplierId,
        purchaseOrderId: data.purchaseOrderId || undefined,
        grnId: data.grnId || undefined,
        returnDate: data.returnDate ? new Date(data.returnDate) : new Date(),
        returnReason: data.returnReason || 'QUALITY_ISSUE',
        returnType: data.returnType || 'ACCEPTED_STOCK_RETURN',
        conditionOfMaterial: data.conditionOfMaterial || 'DEFECTIVE',
        returnMethod: data.returnMethod || 'VENDOR_PICKUP',
        totalReturnValue,
        status: data.status || 'DRAFT',
        refundStatus: 'PENDING',
        refundExpectedAmount: totalReturnValue,
        refundReceivedAmount: 0,
        remarks: data.remarks,
        createdById: userId,
        items: {
          create: itemsData
        }
      },
      include: {
        Supplier: true,
        items: true
      }
    });

    await prisma.vendorActivity.create({
      data: {
        companyId,
        supplierId: data.supplierId,
        action: 'RETURN_CREATED',
        description: `Purchase Return ${purchaseReturn.returnNumber} created for ₹${totalReturnValue}.`,
        performedById: userId
      }
    });

    return purchaseReturn;
  }

  static async approveAndDispatchReturn(id: string, companyId: string, data: any, userId?: string) {
    const prn = await prisma.purchaseReturn.findUnique({
      where: { id },
      include: { items: true, grn: true }
    });
    if (!prn) throw new Error('Purchase Return record not found');

    return prisma.$transaction(async (tx) => {
      // 1. If returning previously accepted usable stock, deduct stock and post OUT ledger!
      if (prn.returnType !== 'REJECTED_ON_RECEIPT') {
        for (const it of prn.items) {
          if (it.itemId) {
            const returnQty = Number(it.returnQuantity);

            // Deduct batch quantity
            if (it.batchNumber) {
              const batch = await tx.stockBatch.findFirst({
                where: { itemId: it.itemId, batchNumber: it.batchNumber }
              });
              if (batch) {
                const newQty = Math.max(0, Number(batch.quantity) - returnQty);
                await tx.stockBatch.update({
                  where: { id: batch.id },
                  data: {
                    quantity: newQty,
                    isDepleted: newQty <= 0
                  }
                });
              }
            }

            // Balance after deduction
            const currentBatches = await tx.stockBatch.findMany({
              where: { itemId: it.itemId, isDepleted: false }
            });
            const totalRemaining = currentBatches.reduce((s, b) => s + Number(b.quantity), 0);

            // StockTransaction OUT entry
            await tx.stockTransaction.create({
              data: {
                companyId,
                itemId: it.itemId,
                warehouseId: prn.grn?.warehouseId || 'WH-MAIN',
                transactionType: 'PURCHASE_RETURN',
                referenceType: 'PURCHASE_RETURN',
                referenceId: prn.id,
                quantity: -returnQty,
                balanceAfter: totalRemaining,
                unitCost: Number(it.unitRate),
                notes: `Purchase return ${prn.returnNumber} dispatched to vendor`
              }
            });
          }
        }
      }

      // 2. Update status to DISPATCHED
      const updatedReturn = await tx.purchaseReturn.update({
        where: { id },
        data: {
          status: 'DISPATCHED',
          dispatchedAt: new Date(),
          dispatchedById: userId,
          trackingNumber: data.trackingNumber || prn.trackingNumber,
          remarks: data.remarks || prn.remarks
        }
      });

      // 3. Log activity
      await tx.vendorActivity.create({
        data: {
          companyId,
          supplierId: prn.supplierId,
          action: 'RETURN_DISPATCHED',
          description: `Purchase Return ${prn.returnNumber} physically dispatched to vendor. Usable stock ledger deducted.`,
          performedById: userId
        }
      });

      return updatedReturn;
    });
  }

  // ==========================================
  // 10. VENDOR REFUNDS & SETTLEMENTS
  // ==========================================
  static async getRefunds(companyId: string, query: any = {}) {
    const { supplierId, status } = query;
    const where: any = { companyId };
    if (supplierId) where.supplierId = supplierId;
    if (status) where.status = status;

    return prisma.vendorSettlement.findMany({
      where,
      include: {
        Supplier: { select: { id: true, name: true, supplierCode: true } },
        PurchaseReturn: { select: { id: true, returnNumber: true, totalReturnValue: true } },
        PurchaseOrder: { select: { id: true, poNumber: true } }
      },
      orderBy: { settlementDate: 'desc' }
    });
  }

  static async recordRefund(companyId: string, data: any, userId?: string) {
    const year = new Date().getFullYear();
    const count = await prisma.vendorSettlement.count({ where: { companyId } });
    const autoNumber = `VRF-${year}-${String(count + 1).padStart(5, '0')}`;
    const settlementNumber = data.settlementNumber || autoNumber;

    const prn = await prisma.purchaseReturn.findUnique({
      where: { id: data.purchaseReturnId }
    });
    if (!prn) throw new Error('Purchase Return record not found');

    const amountReceived = Number(data.amount || 0);
    const existingReceived = Number(prn.refundReceivedAmount || 0);
    const newTotalReceived = existingReceived + amountReceived;
    const expected = Number(prn.refundExpectedAmount || prn.totalReturnValue || 0);

    const isFullyRefunded = newTotalReceived >= expected;

    return prisma.$transaction(async (tx) => {
      // 1. Create Settlement record
      const settlement = await tx.vendorSettlement.create({
        data: {
          id: `vs-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          companyId,
          settlementNumber,
          supplierId: data.supplierId || prn.supplierId,
          purchaseReturnId: prn.id,
          purchaseOrderId: prn.purchaseOrderId || undefined,
          settlementType: data.settlementType || 'REFUND_BANK',
          refundExpectedAmount: expected,
          amount: amountReceived,
          settlementDate: data.settlementDate ? new Date(data.settlementDate) : new Date(),
          paymentMethod: data.paymentMethod || 'NEFT_RTGS',
          bankRefNumber: data.bankRefNumber,
          creditNoteNumber: data.creditNoteNumber,
          status: isFullyRefunded ? 'COMPLETED' : 'PARTIALLY_REFUNDED',
          remarks: data.remarks,
          createdById: userId,
          updatedAt: new Date()
        }
      });

      // 2. Update PurchaseReturn refund status
      await tx.purchaseReturn.update({
        where: { id: prn.id },
        data: {
          refundReceivedAmount: newTotalReceived,
          refundStatus: isFullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED'
        }
      });

      // 3. Log activity
      await tx.vendorActivity.create({
        data: {
          companyId,
          supplierId: prn.supplierId,
          action: 'REFUND_RECORDED',
          description: `Vendor settlement ${settlement.settlementNumber} recorded: ₹${amountReceived} received (${data.settlementType || 'Bank Refund'}). Outstanding: ₹${Math.max(0, expected - newTotalReceived)}.`,
          performedById: userId
        }
      });

      return settlement;
    });
  }

  // ==========================================
  // 11. PURCHASE REPORTS
  // ==========================================
  static async getPurchaseReports(companyId: string, reportType: string, filters: any = {}) {
    const { startDate, endDate, supplierId, productId } = filters;

    const dateFilter: any = {};
    if (startDate && endDate) {
      dateFilter.gte = new Date(startDate);
      dateFilter.lte = new Date(endDate);
    } else if (startDate) {
      dateFilter.gte = new Date(startDate);
    } else if (endDate) {
      dateFilter.lte = new Date(endDate);
    }

    switch (reportType) {
      case 'vendor-wise': {
        const pos = await prisma.purchaseOrder.findMany({
          where: {
            companyId,
            ...(supplierId ? { supplierId } : {}),
            ...(dateFilter.gte || dateFilter.lte ? { poDate: dateFilter } : {})
          },
          include: { supplier: true }
        });

        const vMap: { [id: string]: any } = {};
        pos.forEach(p => {
          const v = p.supplier;
          if (!vMap[v.id]) {
            vMap[v.id] = {
              vendorCode: v.supplierCode,
              vendorName: v.name,
              gstin: v.gstin || 'N/A',
              phone: v.phone,
              orderCount: 0,
              totalValue: 0
            };
          }
          vMap[v.id].orderCount += 1;
          vMap[v.id].totalValue += Number(p.grandTotal || 0);
        });

        return Object.values(vMap);
      }

      case 'product-wise': {
        const poItems = await prisma.purchaseOrderItem.findMany({
          where: {
            po: {
              companyId,
              ...(supplierId ? { supplierId } : {}),
              ...(dateFilter.gte || dateFilter.lte ? { poDate: dateFilter } : {})
            },
            ...(productId ? { itemId: productId } : {})
          },
          include: {
            item: true,
            po: { include: { supplier: true } }
          }
        });

        return poItems.map(pi => ({
          poNumber: pi.po.poNumber,
          poDate: pi.po.poDate,
          vendorName: pi.po.supplier.name,
          productCode: pi.productCode || pi.item?.itemCode,
          productName: pi.productName || pi.item?.name,
          quantity: Number(pi.quantity),
          unit: pi.unit,
          unitRate: Number(pi.unitRate),
          totalAmount: Number(pi.totalAmount)
        }));
      }

      case 'po-register': {
        const pos = await prisma.purchaseOrder.findMany({
          where: {
            companyId,
            ...(supplierId ? { supplierId } : {}),
            ...(dateFilter.gte || dateFilter.lte ? { poDate: dateFilter } : {})
          },
          include: { supplier: true, items: true },
          orderBy: { poDate: 'desc' }
        });

        return pos.map(p => ({
          poNumber: p.poNumber,
          poDate: p.poDate,
          vendorName: p.supplier.name,
          gstin: p.supplier.gstin,
          itemCount: p.items.length,
          taxableAmount: Number(p.taxableAmount),
          taxAmount: Number(p.taxAmount),
          grandTotal: Number(p.grandTotal),
          status: p.status,
          deliveryDate: p.deliveryDate
        }));
      }

      case 'grn-register': {
        const grns = await prisma.gRN.findMany({
          where: {
            companyId,
            ...(supplierId ? { supplierId } : {}),
            ...(dateFilter.gte || dateFilter.lte ? { grnDate: dateFilter } : {})
          },
          include: { supplier: true, purchaseOrder: true, warehouse: true, items: true },
          orderBy: { grnDate: 'desc' }
        });

        return grns.map(g => ({
          grnNumber: g.grnNumber,
          grnDate: g.grnDate,
          poNumber: g.purchaseOrder.poNumber,
          vendorName: g.supplier.name,
          warehouseName: g.warehouse.name,
          challanNumber: g.challanNumber || 'N/A',
          vehicleNumber: g.vehicleNumber || 'N/A',
          totalAcceptedQty: g.items.reduce((acc, it) => acc + Number(it.acceptedQuantity), 0),
          totalRejectedQty: g.items.reduce((acc, it) => acc + Number(it.rejectedQuantity), 0),
          status: g.status,
          qcStatus: g.qcStatus
        }));
      }

      case 'pending-deliveries': {
        const pending = await prisma.purchaseOrder.findMany({
          where: {
            companyId,
            status: { in: ['APPROVED', 'SENT_TO_VENDOR', 'PARTIALLY_RECEIVED'] },
            ...(supplierId ? { supplierId } : {})
          },
          include: { supplier: true, items: true },
          orderBy: { deliveryDate: 'asc' }
        });

        return pending.map(p => ({
          poNumber: p.poNumber,
          poDate: p.poDate,
          vendorName: p.supplier.name,
          phone: p.supplier.phone,
          deliveryDate: p.deliveryDate,
          grandTotal: Number(p.grandTotal),
          status: p.status,
          isOverdue: new Date(p.deliveryDate) < new Date()
        }));
      }

      case 'price-history': {
        const histories = await prisma.vendorProductPriceHistory.findMany({
          where: {
            vendorProduct: {
              companyId,
              ...(supplierId ? { supplierId } : {})
            }
          },
          include: {
            vendorProduct: {
              include: { Supplier: true }
            }
          },
          orderBy: { changeDate: 'desc' }
        });

        return histories.map(h => ({
          vendorName: h.vendorProduct.Supplier.name,
          productCode: h.vendorProduct.productCode,
          productName: h.vendorProduct.productName,
          unit: h.vendorProduct.purchaseUnit,
          newPrice: Number(h.price),
          previousPrice: Number(h.previousPrice),
          changeDate: h.changeDate,
          remarks: h.remarks
        }));
      }

      case 'purchase-returns': {
        const returns = await prisma.purchaseReturn.findMany({
          where: {
            companyId,
            ...(supplierId ? { supplierId } : {}),
            ...(dateFilter.gte || dateFilter.lte ? { returnDate: dateFilter } : {})
          },
          include: { Supplier: true, items: true },
          orderBy: { returnDate: 'desc' }
        });

        return returns.map(r => ({
          returnNumber: r.returnNumber,
          returnDate: r.returnDate,
          vendorName: r.Supplier.name,
          itemCount: r.items.length,
          totalReturnValue: Number(r.totalReturnValue),
          status: r.status,
          refundStatus: r.refundStatus,
          refundReceived: Number(r.refundReceivedAmount || 0),
          outstanding: Math.max(0, Number(r.refundExpectedAmount || r.totalReturnValue) - Number(r.refundReceivedAmount || 0)),
          trackingNumber: r.trackingNumber || 'N/A'
        }));
      }

      case 'vendor-refunds': {
        const settlements = await prisma.vendorSettlement.findMany({
          where: {
            companyId,
            ...(supplierId ? { supplierId } : {})
          },
          include: { Supplier: true, PurchaseReturn: true },
          orderBy: { settlementDate: 'desc' }
        });

        return settlements.map(s => ({
          settlementNumber: s.settlementNumber,
          settlementDate: s.settlementDate,
          vendorName: s.Supplier.name,
          returnNumber: s.PurchaseReturn.returnNumber,
          settlementType: s.settlementType,
          amountReceived: Number(s.amount),
          paymentMethod: s.paymentMethod,
          bankRefNumber: s.bankRefNumber || s.creditNoteNumber || 'N/A',
          status: s.status
        }));
      }

      default:
        return [];
    }
  }
}
