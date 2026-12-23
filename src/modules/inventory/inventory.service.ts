import { prisma } from '../../config/db';
import { generateDocumentNumber } from '../../services/documentSequence.service';
import { InventorySyncService } from '../../services/inventorySync.service';
import { computeBaseQuantity, normalizeQuantityUnit } from '../../utils/unitConversion';

export class InventoryService {
  // ==========================================
  // 1. INVENTORY DASHBOARD (10 CORE KPIS)
  // ==========================================
  static async getInventoryDashboard(companyId: string) {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);

    // Fetch all active items and batches
    const [items, batches, inwardMonthly, outwardMonthly] = await Promise.all([
      prisma.item.findMany({
        where: { companyId, isActive: true },
        include: {
          category: { select: { name: true } },
          batches: { where: { isDepleted: false } }
        }
      }),
      prisma.stockBatch.findMany({
        where: { companyId, isDepleted: false }
      }),
      prisma.stockTransaction.aggregate({
        where: {
          companyId,
          createdAt: { gte: startOfMonth },
          quantity: { gt: 0 }
        },
        _sum: { quantity: true, totalCost: true }
      }),
      prisma.stockTransaction.aggregate({
        where: {
          companyId,
          createdAt: { gte: startOfMonth },
          quantity: { lt: 0 }
        },
        _sum: { quantity: true, totalCost: true }
      })
    ]);

    const totalProducts = items.length;
    let totalStockQuantity = 0;
    let totalStockReserved = 0;
    let totalInventoryValuation = 0;
    let lowStockProducts = 0;
    let outOfStockProducts = 0;

    items.forEach((item) => {
      const itemCurrentStock = item.batches.reduce((sum, b) => sum + Number(b.quantity), 0);
      const itemReserved = item.batches.reduce((sum, b) => sum + Number(b.allocatedQuantity), 0);
      const itemValuation = item.batches.reduce((sum, b) => sum + Number(b.quantity) * Number(b.costPerUnit), 0);

      totalStockQuantity += itemCurrentStock;
      totalStockReserved += itemReserved;
      totalInventoryValuation += itemValuation;

      if (itemCurrentStock === 0) {
        outOfStockProducts += 1;
      } else if (itemCurrentStock <= Number(item.minStockLevel || 10)) {
        lowStockProducts += 1;
      }
    });

    const totalStockAvailable = Math.max(0, totalStockQuantity - totalStockReserved);
    const totalInventoryPurchaseValue = totalInventoryValuation; // Value at purchase cost
    const stockInwardThisMonth = Number(inwardMonthly._sum.quantity || 0);
    const stockOutwardThisMonth = Math.abs(Number(outwardMonthly._sum.quantity || 0));

    return {
      totalProducts,
      totalStockQuantity,
      totalInventoryPurchaseValue,
      totalStockAvailable,
      lowStockProducts,
      outOfStockProducts,
      totalStockReserved,
      stockInwardThisMonth,
      stockOutwardThisMonth,
      totalInventoryValuation
    };
  }

  // ==========================================
  // 2. INVENTORY PRODUCT LIST (ENRICHED)
  // ==========================================
  static async getInventoryProducts(
    companyId: string,
    query: {
      search?: string;
      categoryId?: string;
      stockStatus?: string;
      page?: number;
      limit?: number;
    }
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const where: any = { companyId, isActive: true };
    if (query.categoryId) where.categoryId = query.categoryId;
    if (query.search) {
      where.OR = [
        { itemCode: { contains: query.search } },
        { name: { contains: query.search } },
        { barcode: { contains: query.search } }
      ];
    }

    const items = await prisma.item.findMany({
      where,
      include: {
        category: { select: { id: true, name: true, code: true } },
        batches: {
          where: { isDepleted: false },
          include: {
            warehouse: { select: { id: true, name: true, code: true } }
          },
          orderBy: { createdAt: 'asc' }
        },
        poItems: { select: { quantity: true } },
        grnItems: { select: { acceptedQuantity: true, receivedQuantity: true, unitRate: true } },
        salesOrderItems: { select: { quantity: true, dispatchedQuantity: true } }
      },
      orderBy: { name: 'asc' }
    });

    // Compute detailed stats for each product
    let enriched = items.map((item: any) => {
      const currentStock = (item.batches || []).reduce((sum: number, b: any) => sum + Number(b.quantity), 0);
      const reservedStock = (item.batches || []).reduce((sum: number, b: any) => sum + Number(b.allocatedQuantity), 0);
      const availableStock = Math.max(0, currentStock - reservedStock);

      const totalPurchasedQuantity = (item.poItems || []).reduce((sum: number, p: any) => sum + Number(p.quantity), 0);
      const totalReceivedQuantity = (item.grnItems || []).reduce((sum: number, g: any) => sum + Number(g.acceptedQuantity), 0);
      const totalDispatchedQuantity = (item.salesOrderItems || []).reduce((sum: number, s: any) => sum + Number(s.dispatchedQuantity), 0);

      // Weighted average purchase cost calculation from active batches or historical GRNs
      let avgCost = Number(item.standardCost || item.purchasePrice || 0);
      if (item.batches && item.batches.length > 0 && currentStock > 0) {
        const batchTotalVal = item.batches.reduce((sum: number, b: any) => sum + Number(b.quantity) * Number(b.costPerUnit), 0);
        avgCost = batchTotalVal / currentStock;
      } else if (item.grnItems && item.grnItems.length > 0) {
        const totalAccepted = item.grnItems.reduce((sum: number, g: any) => sum + Number(g.acceptedQuantity), 0);
        if (totalAccepted > 0) {
          const totalVal = item.grnItems.reduce((sum: number, g: any) => sum + Number(g.acceptedQuantity) * Number(g.unitRate || 0), 0);
          avgCost = totalVal / totalAccepted;
        }
      }

      const currentStockValue = currentStock * avgCost;
      const minStockLevel = Number(item.minStockLevel || 10);

      let stockStatus = 'IN_STOCK';
      if (currentStock === 0) stockStatus = 'OUT_OF_STOCK';
      else if (currentStock <= minStockLevel) stockStatus = 'LOW_STOCK';

      return {
        id: item.id,
        name: item.name,
        productName: item.name,
        code: item.itemCode,
        productCode: item.itemCode,
        itemCode: item.itemCode,
        category: item.category?.name || 'General',
        categoryId: item.categoryId,
        itemType: item.itemType,
        productType:
          item.itemType === 'RAW_MATERIAL'
            ? 'RM'
            : item.itemType === 'PACKAGING_MATERIAL'
            ? 'PM'
            : 'FG',
        unit: item.unit || 'NOS',
        openingStock: 0,
        totalPurchasedQuantity,
        totalReceivedQuantity,
        totalDispatchedQuantity,
        currentStock,
        availableStock,
        reservedStock,
        averagePurchaseCost: avgCost,
        currentStockValue,
        minStockLevel,
        stockStatus,
        batchesCount: item.batches.length,
        batches: (item.batches || []).map((b: any) => ({
          id: b.id,
          batchNumber: b.batchNumber,
          warehouseId: b.warehouseId,
          warehouseName: b.warehouse?.name || 'Warehouse',
          quantity: Number(b.quantity),
          allocatedQuantity: Number(b.allocatedQuantity || 0),
          availableQuantity: Math.max(0, Number(b.quantity) - Number(b.allocatedQuantity || 0)),
          manufacturingDate: b.manufacturingDate,
          expiryDate: b.expiryDate
        }))
      };
    });

    // Filter by stockStatus if specified
    if (query.stockStatus && query.stockStatus !== 'ALL') {
      enriched = enriched.filter((i) => i.stockStatus === query.stockStatus);
    }

    const total = enriched.length;
    const paginated = enriched.slice(skip, skip + limit);

    return {
      items: paginated,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  // ==========================================
  // 3. STOCK INWARD HISTORY (PURCHASE RECEIVED)
  // ==========================================
  static async getStockInwardHistory(companyId: string, query?: { search?: string; limit?: number }) {
    const where: any = { companyId, status: 'APPROVED' };
    if (query?.search) {
      where.OR = [
        { grnNumber: { contains: query.search } },
        { challanNumber: { contains: query.search } }
      ];
    }

    const grns = await prisma.gRN.findMany({
      where,
      include: {
        supplier: { select: { id: true, name: true, supplierCode: true, vendorCode: true } },
        purchaseOrder: { select: { id: true, poNumber: true, poDate: true } },
        warehouse: { select: { id: true, name: true, code: true } },
        items: {
          include: {
            item: { select: { id: true, itemCode: true, name: true, unit: true } }
          }
        }
      },
      orderBy: { grnDate: 'desc' },
      take: Number(query?.limit) || 50
    });

    return grns.map((grn: any) => ({
      id: grn.id,
      grnNumber: grn.grnNumber,
      grnDate: grn.grnDate,
      supplierName: grn.supplier?.name || 'Direct Supplier',
      supplierCode: grn.supplier?.supplierCode || grn.supplier?.vendorCode || '—',
      poNumber: grn.purchaseOrder?.poNumber || 'Direct Consignment',
      warehouseName: grn.warehouse?.name || 'Main Warehouse',
      challanNumber: grn.challanNumber,
      vehicleNumber: grn.vehicleNumber,
      totalReceivedQty: (grn.items || []).reduce((s: number, it: any) => s + Number(it.receivedQuantity), 0),
      totalAcceptedQty: (grn.items || []).reduce((s: number, it: any) => s + Number(it.acceptedQuantity), 0),
      totalRejectedQty: (grn.items || []).reduce((s: number, it: any) => s + Number(it.rejectedQuantity || 0), 0),
      items: (grn.items || []).map((it: any) => ({
        itemId: it.itemId,
        productName: it.item?.name || it.productName,
        productCode: it.item?.itemCode,
        receivedQuantity: Number(it.receivedQuantity),
        acceptedQuantity: Number(it.acceptedQuantity),
        rejectedQuantity: Number(it.rejectedQuantity || 0),
        unitPrice: Number(it.unitRate || 0),
        batchNumber: it.batchNumber,
        unit: it.item?.unit || 'NOS'
      }))
    }));
  }

  // ==========================================
  // 4. STOCK OUTWARD HISTORY (ORDER DISPATCHES)
  // ==========================================
  static async getStockOutwardHistory(companyId: string, query?: { search?: string; limit?: number }) {
    const where: any = { companyId };
    if (query?.search) {
      where.OR = [
        { dispatchNumber: { contains: query.search } },
        { challanNumber: { contains: query.search } },
        { vehicleNumber: { contains: query.search } },
        { salesOrder: { orderNumber: { contains: query.search } } },
        { customer: { name: { contains: query.search } } }
      ];
    }

    const dispatches = await prisma.dispatchNote.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        salesOrder: { select: { id: true, orderNumber: true, orderDate: true, status: true } },
        warehouse: { select: { id: true, name: true, code: true } },
        items: {
          include: {
            item: { select: { id: true, itemCode: true, name: true, unit: true } },
            batch: { select: { batchNumber: true, costPerUnit: true } }
          }
        }
      },
      orderBy: { dispatchDate: 'desc' },
      take: Number(query?.limit) || 50
    });

    return dispatches.map((dsp) => {
      const totalDispatchedQty = dsp.items.reduce((s, it) => s + Number(it.dispatchedQuantity), 0);
      const totalCOGS = dsp.items.reduce(
        (s, it) => s + Number(it.dispatchedQuantity) * Number(it.batch?.costPerUnit || 0),
        0
      );

      return {
        id: dsp.id,
        dispatchNumber: dsp.dispatchNumber,
        dispatchDate: dsp.dispatchDate,
        salesOrderId: dsp.salesOrderId,
        salesOrder: dsp.salesOrder,
        customerName: dsp.customer?.name || 'Walk-in Customer',
        orderNumber: dsp.salesOrder?.orderNumber || 'Direct Dispatch',
        warehouseName: dsp.warehouse?.name || 'Main Warehouse',
        challanNumber: dsp.challanNumber,
        vehicleNumber: dsp.vehicleNumber,
        transporterName: dsp.transporterName,
        carrierName: dsp.transporterName || 'Self Transport',
        lrNumber: dsp.lrNumber,
        ewayBillNumber: dsp.ewayBillNumber,
        status: dsp.status,
        totalDispatchedQty,
        totalCOGS,
        items: dsp.items.map((it) => ({
          id: it.id,
          itemId: it.itemId,
          productName: it.item?.name,
          productCode: it.item?.itemCode,
          orderQuantity: Number(it.orderQuantity),
          dispatchedQuantity: Number(it.dispatchedQuantity),
          quantityDispatched: Number(it.dispatchedQuantity),
          deliveredQuantity: Number(it.deliveredQuantity),
          batchNumber: it.batch?.batchNumber || 'Default Batch',
          unitCost: Number(it.batch?.costPerUnit || 0),
          unit: it.item?.unit || 'KG'
        }))
      };
    });
  }

  // ==========================================
  // 5. RECORD PHYSICAL SALES DISPATCH (FIFO & ORDER SYNC)
  // ==========================================
  static async recordSalesDispatch(companyId: string, userId: string, data: any) {
    if (!data.salesOrderId) throw new Error('Sales Order is required for dispatch');
    if (!data.warehouseId) throw new Error('Dispatch Warehouse is required');
    if (!data.items || !Array.isArray(data.items) || data.items.length === 0) {
      throw new Error('At least one dispatch line item is required');
    }

    const dispatchNumber = await generateDocumentNumber(companyId, 'DISPATCH', 'DSP');

    return prisma.$transaction(async (tx) => {
      // 1. Verify Sales Order
      const salesOrder = await tx.salesOrder.findFirst({
        where: { id: data.salesOrderId, companyId },
        include: {
          items: { include: { item: true } }
        }
      });
      if (!salesOrder) throw new Error('Sales Order not found');
      if (salesOrder.status === 'CANCELLED') {
        throw new Error('Cannot dispatch a cancelled sales order');
      }

      const warehouse = await tx.warehouse.findFirst({
        where: { id: data.warehouseId, companyId }
      });
      if (!warehouse) throw new Error('Selected warehouse not found');

      const dispatcher = await tx.user.findUnique({
        where: { id: userId },
        select: { firstName: true, lastName: true }
      });
      const dispatcherName = dispatcher ? `${dispatcher.firstName} ${dispatcher.lastName}`.trim() : 'Store Staff';

      // 2. Resolve items & validate/deduct stock (Finished Ready Stock + Recipe Raw Material fallback)
      const dispatchItemsToCreate: Array<{
        itemId: string;
        batchId: string | null;
        orderQuantity: number;
        dispatchedQuantity: number;
      }> = [];

      const ledgerEntriesToCreate: Array<{
        itemId: string;
        warehouseId: string;
        batchId: string | null;
        transactionType: string;
        quantity: number;
        balanceAfter: number;
        unitCost: number;
        totalCost: number;
        notes: string;
      }> = [];

      let totalDispatchedNow = 0;

      for (const rawIt of data.items) {
        const dispatchQty = Number(rawIt.dispatchedQuantity ?? rawIt.quantity ?? 0);
        if (dispatchQty <= 0) continue;

        // Match SalesOrderItem by salesOrderItemId or itemId
        const soItem =
          salesOrder.items.find((si) => rawIt.salesOrderItemId && si.id === rawIt.salesOrderItemId) ||
          salesOrder.items.find((si) => rawIt.itemId && si.itemId === rawIt.itemId);

        const orderQty = Number(rawIt.orderQuantity ?? soItem?.quantity ?? dispatchQty);
        const alreadyDispatched = Number(soItem?.dispatchedQuantity || 0);
        if (soItem && dispatchQty > Math.max(0, Number(soItem.quantity) - alreadyDispatched) + 0.0001) {
          const nm = soItem.productNameSnapshot || soItem.item?.name || 'Item';
          throw new Error(
            `Dispatch quantity (${dispatchQty}) exceeds remaining order quantity (${Number(soItem.quantity) - alreadyDispatched}) for "${nm}".`
          );
        }

        // Resolve Inventory Item (auto-sync from text snapshot if order item has no linked itemId)
        const lineUnit = (soItem?.unit || rawIt.unit || 'KG').toUpperCase();
        const baseUnit = (soItem?.item?.unit || lineUnit).toUpperCase();
        const stockDeductQty = computeBaseQuantity({
          quantity: dispatchQty,
          unit: lineUnit,
          baseUnit
        });
        const orderBaseQty = computeBaseQuantity({
          quantity: orderQty,
          unit: lineUnit,
          baseUnit
        });

        let resolvedItemId = rawIt.itemId || soItem?.itemId;
        if (!resolvedItemId) {
          const syncedItem = await InventorySyncService.ensureItemForProduct(tx, companyId, {
            productCode: soItem?.productCodeSnapshot || rawIt.productCode,
            productName: soItem?.productNameSnapshot || rawIt.productName,
            unit: baseUnit,
            sellingPrice: Number(soItem?.unitRate ?? 0)
          });
          resolvedItemId = syncedItem?.id;
          if (resolvedItemId && soItem) {
            await tx.salesOrderItem.update({
              where: { id: soItem.id },
              data: { itemId: resolvedItemId }
            });
          }
        }

        const itemName =
          soItem?.productNameSnapshot ||
          soItem?.item?.name ||
          rawIt.productName ||
          'Product';

        if (!resolvedItemId) {
          throw new Error(`No Inventory SKU linked for "${itemName}". Please link or create the inventory item.`);
        }

        totalDispatchedNow += dispatchQty;

        if (rawIt.batchId) {
          const chosenBatch = await tx.stockBatch.findFirst({
            where: { id: rawIt.batchId, companyId, itemId: resolvedItemId, warehouseId: data.warehouseId }
          });
          if (!chosenBatch || Number(chosenBatch.quantity) < stockDeductQty) {
            throw new Error(
              `Insufficient stock in selected batch for "${itemName}" (Available: ${Number(chosenBatch?.quantity || 0)} ${baseUnit}, Requested: ${stockDeductQty} ${baseUnit}).`
            );
          }
          const newBatchQty = Number(chosenBatch.quantity) - stockDeductQty;
          const releaseAlloc = Math.min(Number(chosenBatch.allocatedQuantity || 0), stockDeductQty);
          await tx.stockBatch.update({
            where: { id: chosenBatch.id },
            data: {
              quantity: newBatchQty,
              allocatedQuantity: Math.max(0, Number(chosenBatch.allocatedQuantity || 0) - releaseAlloc),
              isDepleted: newBatchQty <= 0.0001
            }
          });
          dispatchItemsToCreate.push({
            itemId: resolvedItemId,
            batchId: chosenBatch.id,
            orderQuantity: orderBaseQty,
            dispatchedQuantity: stockDeductQty
          });
          const unitCost = Number(chosenBatch.costPerUnit || 0);
          ledgerEntriesToCreate.push({
            itemId: resolvedItemId,
            warehouseId: data.warehouseId,
            batchId: chosenBatch.id,
            transactionType: 'SALES_DISPATCH',
            quantity: -stockDeductQty,
            balanceAfter: newBatchQty,
            unitCost,
            totalCost: stockDeductQty * unitCost,
            notes: `Dispatched against Sales Order ${salesOrder.orderNumber} (${dispatchQty} ${lineUnit}, Challan: ${data.challanNumber || dispatchNumber})`
          });
        } else {
          // 2a. Deduct as much Ready Stock as available FIFO
          const batches = await tx.stockBatch.findMany({
            where: {
              companyId,
              itemId: resolvedItemId,
              warehouseId: data.warehouseId,
              isDepleted: false,
              quantity: { gt: 0 }
            },
            orderBy: { createdAt: 'asc' }
          });

          const totalWarehouseStock = batches.reduce((s, b) => s + Number(b.quantity || 0), 0);
          if (totalWarehouseStock + 0.0001 < stockDeductQty) {
            throw new Error(
              `Insufficient ready stock for "${itemName}" in ${warehouse.name} (Available: ${totalWarehouseStock} ${baseUnit}, Requested: ${stockDeductQty} ${baseUnit} [${dispatchQty} ${lineUnit}]). Receive stock via Purchase / Inventory first.`
            );
          }

          let leftFinished = stockDeductQty;

          for (const batch of batches) {
            if (leftFinished <= 0.0001) break;
            const avail = Number(batch.quantity || 0);
            if (avail <= 0) continue;

            const takeQty = Math.min(avail, leftFinished);
            const newBatchQty = Math.max(0, avail - takeQty);
            const releaseAlloc = Math.min(Number(batch.allocatedQuantity || 0), takeQty);

            await tx.stockBatch.update({
              where: { id: batch.id },
              data: {
                quantity: newBatchQty,
                allocatedQuantity: Math.max(0, Number(batch.allocatedQuantity || 0) - releaseAlloc),
                isDepleted: newBatchQty <= 0.0001
              }
            });

            dispatchItemsToCreate.push({
              itemId: resolvedItemId,
              batchId: batch.id,
              orderQuantity: orderBaseQty,
              dispatchedQuantity: takeQty
            });
            const unitCost = Number(batch.costPerUnit || 0);
            ledgerEntriesToCreate.push({
              itemId: resolvedItemId,
              warehouseId: data.warehouseId,
              batchId: batch.id,
              transactionType: 'SALES_DISPATCH',
              quantity: -takeQty,
              balanceAfter: newBatchQty,
              unitCost,
              totalCost: takeQty * unitCost,
              notes: `Dispatched against Sales Order ${salesOrder.orderNumber} (${dispatchQty} ${lineUnit}, Challan: ${data.challanNumber || dispatchNumber})`
            });

            leftFinished -= takeQty;
          }
        }

        // Update SalesOrderItem dispatched & allocated quantities
        if (soItem) {
          const newAllocated = Math.max(0, Number(soItem.allocatedQuantity || 0) - stockDeductQty);
          await tx.salesOrderItem.update({
            where: { id: soItem.id },
            data: {
              dispatchedQuantity: { increment: dispatchQty },
              allocatedQuantity: newAllocated
            }
          });
        }
      }

      if (dispatchItemsToCreate.length === 0) {
        throw new Error('All dispatch quantities were zero. Please enter at least one quantity > 0.');
      }

      // 3. Create Dispatch Note & Items
      const dispatchNote = await tx.dispatchNote.create({
        data: {
          companyId,
          dispatchNumber,
          dispatchDate: data.dispatchDate ? new Date(data.dispatchDate) : new Date(),
          salesOrderId: data.salesOrderId,
          customerId: data.customerId || salesOrder.customerId,
          warehouseId: data.warehouseId,
          challanNumber: data.challanNumber || dispatchNumber,
          vehicleNumber: data.vehicleNumber || null,
          transporterName: data.transporterName || data.carrierName || null,
          lrNumber: data.lrNumber || data.trackingNumber || null,
          ewayBillNumber: data.ewayBillNumber || null,
          status: 'DISPATCHED',
          dispatchedById: userId,
          items: {
            create: dispatchItemsToCreate.map((di) => ({
              itemId: di.itemId,
              batchId: di.batchId,
              orderQuantity: di.orderQuantity,
              dispatchedQuantity: di.dispatchedQuantity,
              deliveredQuantity: 0
            }))
          }
        },
        include: {
          items: { include: { item: true, batch: true } },
          warehouse: true,
          customer: true,
          salesOrder: true
        }
      });

      // 4. Post immutable StockTransaction Ledger entries (both Finished Dispatch & Raw Consumption)
      for (const le of ledgerEntriesToCreate) {
        await tx.stockTransaction.create({
          data: {
            companyId,
            itemId: le.itemId,
            warehouseId: le.warehouseId,
            batchId: le.batchId,
            transactionType: le.transactionType,
            referenceType: 'DISPATCH_NOTE',
            referenceId: dispatchNote.id,
            quantity: le.quantity,
            balanceAfter: le.balanceAfter,
            unitCost: le.unitCost,
            totalCost: le.totalCost,
            notes: le.notes,
            createdBy: userId
          }
        });
      }

      // 5. Update Sales Order Status & Activity Timeline
      const updatedSOItems = await tx.salesOrderItem.findMany({
        where: { salesOrderId: data.salesOrderId }
      });
      const allFullyDispatched = updatedSOItems.every(
        (it) => Number(it.dispatchedQuantity) >= Number(it.quantity)
      );
      const nextOrderStatus = allFullyDispatched ? 'DISPATCHED' : 'PARTIALLY_DISPATCHED';

      await tx.salesOrder.update({
        where: { id: data.salesOrderId },
        data: { status: nextOrderStatus }
      });

      await tx.orderActivity.create({
        data: {
          orderId: data.salesOrderId,
          activityType: 'DISPATCHED',
          oldValue: salesOrder.status,
          newValue: nextOrderStatus,
          description: `Dispatch Note ${dispatchNote.dispatchNumber} (Challan: ${dispatchNote.challanNumber}) created for ${totalDispatchedNow} units from ${warehouse.name} by ${dispatcherName}.`,
          performedById: userId,
          performedByName: dispatcherName
        }
      });

      return dispatchNote;
    });
  }

  static async markDispatchDelivered(companyId: string, dispatchId: string, userId: string) {
    return prisma.$transaction(async (tx) => {
      const note = await tx.dispatchNote.findFirst({
        where: { id: dispatchId, companyId },
        include: { items: true, salesOrder: true }
      });
      if (!note) throw new Error('Dispatch note not found');
      if (note.status === 'DELIVERED') return note;

      for (const it of note.items) {
        await tx.dispatchItem.update({
          where: { id: it.id },
          data: { deliveredQuantity: it.dispatchedQuantity }
        });
      }

      const updatedNote = await tx.dispatchNote.update({
        where: { id: note.id },
        data: { status: 'DELIVERED' },
        include: { items: true, warehouse: true, customer: true }
      });

      // Check if all items on SalesOrder are dispatched and all dispatchNotes are DELIVERED
      const [soItems, allNotes] = await Promise.all([
        tx.salesOrderItem.findMany({ where: { salesOrderId: note.salesOrderId } }),
        tx.dispatchNote.findMany({ where: { salesOrderId: note.salesOrderId } })
      ]);

      const allDispatched = soItems.every((i) => Number(i.dispatchedQuantity) >= Number(i.quantity));
      const allDelivered = allNotes.every((n) => n.status === 'DELIVERED');

      const user = await tx.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true } });
      const userName = user ? `${user.firstName} ${user.lastName}`.trim() : 'Staff';

      if (allDispatched && allDelivered) {
        await tx.salesOrder.update({
          where: { id: note.salesOrderId },
          data: { status: 'COMPLETED' }
        });
        await tx.orderActivity.create({
          data: {
            orderId: note.salesOrderId,
            activityType: 'STATUS_CHANGED',
            oldValue: note.salesOrder.status,
            newValue: 'COMPLETED',
            description: `Dispatch ${note.dispatchNumber} marked DELIVERED. All items delivered — Order COMPLETED.`,
            performedById: userId,
            performedByName: userName
          }
        });
      } else {
        await tx.orderActivity.create({
          data: {
            orderId: note.salesOrderId,
            activityType: 'DELIVERED',
            description: `Dispatch Challan ${note.dispatchNumber} marked DELIVERED by ${userName}.`,
            performedById: userId,
            performedByName: userName
          }
        });
      }

      return updatedNote;
    });
  }

  // ==========================================
  // 6. COMPLETE STOCK TRANSACTION LEDGER
  // ==========================================
  static async getStockLedger(
    companyId: string,
    query: {
      itemId?: string;
      warehouseId?: string;
      transactionType?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
      page?: number;
      limit?: number;
    }
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 25));
    const skip = (page - 1) * limit;

    const where: any = { companyId };
    if (query.itemId) where.itemId = query.itemId;
    if (query.warehouseId) where.warehouseId = query.warehouseId;
    if (query.transactionType && query.transactionType !== 'ALL') {
      where.transactionType = query.transactionType;
    }

    if (query.startDate || query.endDate) {
      where.createdAt = {};
      if (query.startDate) where.createdAt.gte = new Date(query.startDate);
      if (query.endDate) {
        const eDate = new Date(query.endDate);
        eDate.setHours(23, 59, 59, 999);
        where.createdAt.lte = eDate;
      }
    }

    if (query.search) {
      where.OR = [
        { referenceId: { contains: query.search } },
        { notes: { contains: query.search } }
      ];
    }

    const [transactions, total] = await Promise.all([
      prisma.stockTransaction.findMany({
        where,
        include: {
          item: { select: { itemCode: true, name: true, unit: true } },
          warehouse: { select: { name: true, code: true } },
          batch: { select: { batchNumber: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit
      }),
      prisma.stockTransaction.count({ where })
    ]);

    return {
      transactions: transactions.map((tx) => ({
        id: tx.id,
        createdAt: tx.createdAt,
        productName: tx.item?.name || 'Raw Material',
        productCode: tx.item?.itemCode,
        unit: tx.item?.unit || 'NOS',
        warehouseName: tx.warehouse?.name || 'Main Warehouse',
        batchNumber: tx.batch?.batchNumber || '—',
        transactionType: tx.transactionType,
        referenceType: tx.referenceType,
        referenceId: tx.referenceId,
        referenceNumber: tx.referenceId,
        item: tx.item,
        warehouse: tx.warehouse,
        quantity: Number(tx.quantity),
        inQuantity: Number(tx.quantity) > 0 ? Number(tx.quantity) : 0,
        outQuantity: Number(tx.quantity) < 0 ? Math.abs(Number(tx.quantity)) : 0,
        balanceAfter: Number(tx.balanceAfter),
        balanceQuantity: Number(tx.balanceAfter),
        unitCost: Number(tx.unitCost),
        totalCost: Number(tx.totalCost),
        notes: tx.notes || '—',
        createdBy: tx.createdBy || 'System'
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  // ==========================================
  // 7. INVENTORY REPORTS HUB
  // ==========================================
  static async getInventoryReport(companyId: string, reportType: string, filters?: any) {
    if (reportType === 'stock-valuation') {
      const items = await prisma.item.findMany({
        where: { companyId, isActive: true },
        include: {
          category: { select: { name: true } },
          batches: { where: { isDepleted: false } }
        }
      });

      return items.map((it) => {
        const qty = it.batches.reduce((s, b) => s + Number(b.quantity), 0);
        const val = it.batches.reduce((s, b) => s + Number(b.quantity) * Number(b.costPerUnit), 0);
        const avg = qty > 0 ? val / qty : Number(it.standardCost || 0);

        return {
          ProductCode: it.itemCode,
          ProductName: it.name,
          Category: it.category?.name || 'General',
          Unit: it.unit,
          StockQuantity: qty,
          AverageUnitCost: avg.toFixed(2),
          TotalValuation: val.toFixed(2),
          MinimumLevel: Number(it.minStockLevel || 10)
        };
      });
    }

    if (reportType === 'low-stock') {
      const items = await prisma.item.findMany({
        where: { companyId, isActive: true },
        include: {
          category: { select: { name: true } },
          batches: { where: { isDepleted: false } }
        }
      });

      return items
        .filter((it) => {
          const qty = it.batches.reduce((s, b) => s + Number(b.quantity), 0);
          return qty <= Number(it.minStockLevel || 10);
        })
        .map((it) => {
          const qty = it.batches.reduce((s, b) => s + Number(b.quantity), 0);
          return {
            ProductCode: it.itemCode,
            ProductName: it.name,
            Category: it.category?.name || 'General',
            CurrentStock: qty,
            MinimumLevel: Number(it.minStockLevel || 10),
            Deficit: Math.max(0, Number(it.minStockLevel || 10) - qty),
            Status: qty === 0 ? 'OUT_OF_STOCK' : 'CRITICAL_LOW'
          };
        });
    }

    if (reportType === 'stock-inward') {
      const grns = await this.getStockInwardHistory(companyId, { limit: 100 });
      return grns.flatMap((g: any) =>
        (g.items || []).map((it: any) => ({
          GRNNumber: g.grnNumber,
          GRNDate: new Date(g.grnDate).toLocaleDateString(),
          Supplier: g.supplierName,
          PONumber: g.poNumber,
          Product: it.productName,
          ReceivedQty: it.receivedQuantity,
          AcceptedQty: it.acceptedQuantity,
          UnitPrice: it.unitPrice,
          BatchNumber: it.batchNumber
        }))
      );
    }

    if (reportType === 'stock-outward') {
      const dsp = await this.getStockOutwardHistory(companyId, { limit: 100 });
      return dsp.flatMap((d) =>
        d.items.map((it) => ({
          DispatchNumber: d.dispatchNumber,
          DispatchDate: new Date(d.dispatchDate).toLocaleDateString(),
          Customer: d.customerName,
          SalesOrder: d.orderNumber,
          Product: it.productName,
          DispatchedQty: it.dispatchedQuantity,
          BatchNumber: it.batchNumber
        }))
      );
    }

    return [];
  }

  // ==========================================
  // 8. ITEMS / SKUs & WAREHOUSES
  // ==========================================
  static async getItems(companyId: string, query: { categoryId?: string; itemType?: string; search?: string }) {
    const where: any = { companyId, isActive: true };
    if (query.categoryId) where.categoryId = query.categoryId;
    if (query.itemType) where.itemType = query.itemType;
    if (query.search) {
      where.OR = [
        { itemCode: { contains: query.search } },
        { name: { contains: query.search } },
        { barcode: { contains: query.search } },
        { hsnCode: { contains: query.search } }
      ];
    }

    const items = await prisma.item.findMany({
      where,
      include: {
        category: { select: { id: true, name: true, code: true } },
        batches: {
          where: { isDepleted: false },
          include: { warehouse: { select: { id: true, name: true, code: true } } }
        }
      },
      orderBy: { itemCode: 'asc' }
    });

    return items.map((item) => {
      const currentStock = item.batches.reduce((sum, b) => sum + Number(b.quantity), 0);
      const allocatedStock = item.batches.reduce((sum, b) => sum + Number(b.allocatedQuantity), 0);
      const availableStock = currentStock - allocatedStock;
      const isLowStock = currentStock <= Number(item.minStockLevel);

      return {
        ...item,
        currentStock,
        allocatedStock,
        availableStock,
        isLowStock,
        inventoryValuation: item.batches.reduce((sum, b) => sum + Number(b.quantity) * Number(b.costPerUnit), 0)
      };
    });
  }

  static async createItem(companyId: string, data: any) {
    return prisma.item.create({
      data: {
        companyId,
        itemCode: data.itemCode.toUpperCase().trim(),
        name: data.name,
        description: data.description,
        itemType: data.itemType || 'RAW_MATERIAL',
        categoryId: data.categoryId,
        unit: data.unit || 'NOS',
        hsnCode: data.hsnCode,
        gstRate: Number(data.gstRate || 18),
        purchasePrice: Number(data.purchasePrice || 0),
        sellingPrice: Number(data.sellingPrice || 0),
        standardCost: Number(data.standardCost || data.purchasePrice || 0),
        minStockLevel: Number(data.minStockLevel || 10),
        reorderPoint: Number(data.reorderPoint || 20),
        barcode: data.barcode || null,
        trackBatch: data.trackBatch !== false,
        trackExpiry: data.trackExpiry === true
      },
      include: { category: true }
    });
  }

  static async getItemById(id: string) {
    const item = await prisma.item.findUnique({
      where: { id },
      include: {
        category: true,
        batches: {
          where: { isDepleted: false },
          include: { warehouse: true }
        },
        stockTransactions: {
          take: 50,
          orderBy: { createdAt: 'desc' },
          include: { warehouse: true }
        }
      }
    });
    if (!item) throw new Error('Item not found');
    return item;
  }

  static async getWarehouses(companyId: string) {
    const warehouses = await prisma.warehouse.findMany({
      where: { companyId },
      include: {
        branch: { select: { id: true, name: true } },
        batches: {
          where: { isDepleted: false },
          include: { item: { select: { id: true, itemCode: true, name: true, unit: true } } }
        }
      },
      orderBy: { code: 'asc' }
    });

    return warehouses.map((w) => ({
      id: w.id,
      name: w.name,
      code: w.code,
      address: w.address,
      branchName: w.branch?.name || 'Main Branch',
      isDefault: w.isDefault,
      totalBatches: w.batches.length,
      totalValuation: w.batches.reduce((sum, b) => sum + Number(b.quantity) * Number(b.costPerUnit), 0)
    }));
  }

  static async createWarehouse(companyId: string, data: any) {
    return prisma.warehouse.create({
      data: {
        companyId,
        branchId: data.branchId || null,
        name: data.name,
        code: data.code.toUpperCase().trim(),
        address: data.address,
        isDefault: data.isDefault === true
      }
    });
  }

  static async getBatches(companyId: string, query: { itemId?: string; warehouseId?: string }) {
    const where: any = { companyId, isDepleted: false };
    if (query.itemId) where.itemId = query.itemId;
    if (query.warehouseId) where.warehouseId = query.warehouseId;

    return prisma.stockBatch.findMany({
      where,
      include: {
        item: { select: { id: true, itemCode: true, name: true, unit: true } },
        warehouse: { select: { id: true, name: true, code: true } }
      },
      orderBy: { manufacturingDate: 'asc' }
    });
  }

  static async adjustStock(companyId: string, userId: string, data: any) {
    const qty = Number(data.quantity);
    if (qty === 0) throw new Error('Adjustment quantity cannot be 0');

    return prisma.$transaction(async (tx) => {
      let batch = await tx.stockBatch.findUnique({
        where: {
          companyId_itemId_warehouseId_batchNumber: {
            companyId,
            itemId: data.itemId,
            warehouseId: data.warehouseId,
            batchNumber: data.batchNumber || 'ADJ-BATCH'
          }
        }
      });

      if (!batch) {
        if (qty < 0) throw new Error('Cannot reduce stock on non-existent batch');
        batch = await tx.stockBatch.create({
          data: {
            companyId,
            itemId: data.itemId,
            warehouseId: data.warehouseId,
            batchNumber: data.batchNumber || 'ADJ-BATCH',
            quantity: qty,
            costPerUnit: Number(data.unitCost || 0)
          }
        });
      } else {
        const newQty = Number(batch.quantity) + qty;
        if (newQty < 0) throw new Error('Insufficient batch quantity for negative adjustment');
        batch = await tx.stockBatch.update({
          where: { id: batch.id },
          data: {
            quantity: newQty,
            isDepleted: newQty === 0
          }
        });
      }

      const allBatches = await tx.stockBatch.findMany({
        where: { itemId: data.itemId, isDepleted: false }
      });
      const balanceAfter = allBatches.reduce((sum, b) => sum + Number(b.quantity), 0);
      const adjType = qty > 0 ? 'ADJUSTMENT_POSITIVE' : 'ADJUSTMENT_NEGATIVE';

      return tx.stockTransaction.create({
        data: {
          companyId,
          itemId: data.itemId,
          warehouseId: data.warehouseId,
          batchId: batch.id,
          transactionType: adjType,
          referenceType: 'AUDIT',
          referenceId: `ADJ-${Date.now()}`,
          quantity: qty,
          balanceAfter,
          unitCost: Number(batch.costPerUnit),
          totalCost: Math.abs(qty) * Number(batch.costPerUnit),
          notes: data.notes || 'Physical inventory audit adjustment',
          createdBy: userId
        }
      });
    });
  }

  static async transferStock(companyId: string, userId: string, data: any) {
    const qty = Number(data.quantity);
    if (qty <= 0) throw new Error('Transfer quantity must be positive');
    if (data.fromWarehouseId === data.toWarehouseId) throw new Error('Source and destination warehouses cannot be the same');

    return prisma.$transaction(async (tx) => {
      const sourceBatch = await tx.stockBatch.findUnique({
        where: { id: data.sourceBatchId }
      });

      if (!sourceBatch || Number(sourceBatch.quantity) < qty) {
        throw new Error('Insufficient stock in source batch');
      }

      await tx.stockBatch.update({
        where: { id: sourceBatch.id },
        data: {
          quantity: { decrement: qty },
          isDepleted: Number(sourceBatch.quantity) - qty === 0
        }
      });

      const destBatch = await tx.stockBatch.upsert({
        where: {
          companyId_itemId_warehouseId_batchNumber: {
            companyId,
            itemId: sourceBatch.itemId,
            warehouseId: data.toWarehouseId,
            batchNumber: sourceBatch.batchNumber
          }
        },
        update: {
          quantity: { increment: qty },
          isDepleted: false
        },
        create: {
          companyId,
          itemId: sourceBatch.itemId,
          warehouseId: data.toWarehouseId,
          batchNumber: sourceBatch.batchNumber,
          quantity: qty,
          costPerUnit: sourceBatch.costPerUnit,
          manufacturingDate: sourceBatch.manufacturingDate,
          expiryDate: sourceBatch.expiryDate
        }
      });

      const transferRef = `TRF-${Date.now()}`;

      await tx.stockTransaction.create({
        data: {
          companyId,
          itemId: sourceBatch.itemId,
          warehouseId: data.fromWarehouseId,
          batchId: sourceBatch.id,
          transactionType: 'TRANSFER_OUT',
          referenceType: 'TRANSFER_NOTE',
          referenceId: transferRef,
          quantity: -qty,
          balanceAfter: 0,
          unitCost: Number(sourceBatch.costPerUnit),
          totalCost: qty * Number(sourceBatch.costPerUnit),
          notes: `Transfer to destination warehouse`,
          createdBy: userId
        }
      });

      await tx.stockTransaction.create({
        data: {
          companyId,
          itemId: sourceBatch.itemId,
          warehouseId: data.toWarehouseId,
          batchId: destBatch.id,
          transactionType: 'TRANSFER_IN',
          referenceType: 'TRANSFER_NOTE',
          referenceId: transferRef,
          quantity: qty,
          balanceAfter: 0,
          unitCost: Number(sourceBatch.costPerUnit),
          totalCost: qty * Number(sourceBatch.costPerUnit),
          notes: `Transfer from source warehouse`,
          createdBy: userId
        }
      });

      return { transferRef, transferredQty: qty };
    });
  }
}
