import { prisma } from '../../config/db';
import { generateDocumentNumber } from '../../services/documentSequence.service';

export class ProductionService {
  // ==========================================
  // BILL OF MATERIALS (BOM)
  // ==========================================
  static async getBOMs(companyId: string) {
    return prisma.bOM.findMany({
      where: { companyId },
      include: {
        finishedItem: { select: { id: true, itemCode: true, name: true, unit: true } },
        items: {
          include: {
            rawItem: { select: { id: true, itemCode: true, name: true, unit: true, purchasePrice: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  static async createBOM(companyId: string, data: any) {
    const bomCode = data.bomCode || (await generateDocumentNumber(companyId, 'BOM', 'BOM'));

    let totalCost = 0;
    const itemsData = data.items.map((it: any) => {
      const qty = Number(it.quantity);
      const cost = Number(it.standardCost || 0);
      totalCost += qty * cost;

      return {
        rawItemId: it.rawItemId,
        quantity: qty,
        unit: it.unit || 'KG',
        wastagePercent: Number(it.wastagePercent || 0),
        standardCost: cost
      };
    });

    return prisma.bOM.create({
      data: {
        companyId,
        bomCode,
        name: data.name,
        finishedItemId: data.finishedItemId,
        version: data.version || 'v1.0',
        yieldQuantity: Number(data.yieldQuantity || 1),
        unit: data.unit || 'NOS',
        standardCost: totalCost,
        effectiveFrom: data.effectiveFrom ? new Date(data.effectiveFrom) : new Date(),
        notes: data.notes,
        items: { create: itemsData }
      },
      include: {
        finishedItem: true,
        items: { include: { rawItem: true } }
      }
    });
  }

  // ==========================================
  // PRODUCTION ORDERS & MRP
  // ==========================================
  static async getOrders(companyId: string) {
    return prisma.productionOrder.findMany({
      where: { companyId },
      include: {
        finishedItem: { select: { itemCode: true, name: true, unit: true } },
        bom: { select: { bomCode: true, name: true } },
        warehouse: { select: { name: true, code: true } },
        salesOrder: { select: { orderNumber: true } },
        materialIssues: true,
        productionCost: true
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  static async createOrder(companyId: string, data: any) {
    const orderNumber = await generateDocumentNumber(companyId, 'PROD_ORDER', 'PRD');

    return prisma.productionOrder.create({
      data: {
        companyId,
        orderNumber,
        bomId: data.bomId,
        finishedItemId: data.finishedItemId,
        salesOrderId: data.salesOrderId || null,
        plannedQuantity: Number(data.plannedQuantity),
        warehouseId: data.warehouseId,
        startDate: new Date(data.startDate),
        targetDate: new Date(data.targetDate),
        status: 'PLANNED',
        supervisorName: data.supervisorName
      },
      include: {
        finishedItem: true,
        bom: { include: { items: { include: { rawItem: true } } } },
        warehouse: true
      }
    });
  }

  // Material Requirement Planning (MRP) check
  static async checkOrderMRP(orderId: string) {
    const order = await prisma.productionOrder.findUnique({
      where: { id: orderId },
      include: {
        bom: {
          include: {
            items: {
              include: {
                rawItem: {
                  include: {
                    batches: { where: { isDepleted: false } }
                  }
                }
              }
            }
          }
        }
      }
    });
    if (!order) throw new Error('Production order not found');

    const plannedQty = Number(order.plannedQuantity);
    const bomYield = Number(order.bom.yieldQuantity) || 1;
    const multiplier = plannedQty / bomYield;

    const mrpItems = order.bom.items.map(bomItem => {
      const requiredPerUnit = Number(bomItem.quantity);
      const wastage = Number(bomItem.wastagePercent) / 100;
      const totalRequired = requiredPerUnit * multiplier * (1 + wastage);

      const totalStock = bomItem.rawItem.batches.reduce(
        (sum, b) => sum + (Number(b.quantity) - Number(b.allocatedQuantity)),
        0
      );

      const shortage = Math.max(0, totalRequired - totalStock);
      const isAvailable = totalStock >= totalRequired;

      return {
        rawItemId: bomItem.rawItemId,
        rawItemCode: bomItem.rawItem.itemCode,
        rawItemName: bomItem.rawItem.name,
        unit: bomItem.unit,
        requiredQty: totalRequired,
        availableStock: totalStock,
        shortage,
        isAvailable
      };
    });

    const hasShortage = mrpItems.some(i => i.shortage > 0);

    return {
      orderId,
      orderNumber: order.orderNumber,
      plannedQuantity: plannedQty,
      hasShortage,
      rawMaterials: mrpItems
    };
  }

  // ==========================================
  // MATERIAL ISSUE TO PRODUCTION
  // RULE: STRICTLY DEDUCTS RAW BATCHES!
  // ==========================================
  static async issueMaterials(companyId: string, userId: string, data: any) {
    const issueNumber = await generateDocumentNumber(companyId, 'MAT_ISSUE', 'ISS');

    return prisma.$transaction(async (tx) => {
      const issue = await tx.materialIssue.create({
        data: {
          companyId,
          issueNumber,
          productionOrderId: data.productionOrderId,
          warehouseId: data.warehouseId,
          status: 'ISSUED',
          issuedById: userId,
          items: {
            create: data.items.map((it: any) => ({
              itemId: it.itemId,
              batchId: it.batchId || null,
              requiredQuantity: Number(it.requiredQuantity),
              issuedQuantity: Number(it.issuedQuantity),
              actualConsumedQuantity: Number(it.issuedQuantity),
              unitCost: Number(it.unitCost || 0)
            }))
          }
        },
        include: { items: true }
      });

      // Deduct each raw material batch from inventory
      for (const item of issue.items) {
        const issuedQty = Number(item.issuedQuantity);

        if (item.batchId) {
          const batch = await tx.stockBatch.findUnique({ where: { id: item.batchId } });
          if (!batch || Number(batch.quantity) < issuedQty) {
            throw new Error(`Insufficient stock in raw batch for item ${item.itemId}`);
          }

          await tx.stockBatch.update({
            where: { id: item.batchId },
            data: {
              quantity: { decrement: issuedQty },
              isDepleted: Number(batch.quantity) - issuedQty === 0
            }
          });

          // Post to Stock Transaction ledger
          await tx.stockTransaction.create({
            data: {
              companyId,
              itemId: item.itemId,
              warehouseId: data.warehouseId,
              batchId: item.batchId,
              transactionType: 'MATERIAL_ISSUE',
              referenceType: 'PRODUCTION_ORDER',
              referenceId: data.productionOrderId,
              quantity: -issuedQty,
              balanceAfter: Number(batch.quantity) - issuedQty,
              unitCost: Number(batch.costPerUnit),
              totalCost: issuedQty * Number(batch.costPerUnit),
              notes: `Issued to Production Order: ${issue.issueNumber}`,
              createdBy: userId
            }
          });
        }
      }

      // Update Production Order status to MATERIAL_ISSUED
      await tx.productionOrder.update({
        where: { id: data.productionOrderId },
        data: { status: 'MATERIAL_ISSUED' }
      });

      return issue;
    });
  }

  // ==========================================
  // PRODUCTION COMPLETION & FINISHED GOODS RECEIPT
  // ==========================================
  static async completeProduction(companyId: string, userId: string, data: any) {
    return prisma.$transaction(async (tx) => {
      const order = await tx.productionOrder.findUnique({
        where: { id: data.productionOrderId },
        include: { finishedItem: true, warehouse: true }
      });

      if (!order) throw new Error('Production order not found');

      const actualQty = Number(data.actualQuantity);
      const rejectionQty = Number(data.rejectionQuantity || 0);
      const batchNumber = data.batchNumber || `BAT-${Date.now().toString().slice(-6)}`;
      const mfgDate = data.manufacturingDate ? new Date(data.manufacturingDate) : new Date();
      const expDate = data.expiryDate ? new Date(data.expiryDate) : null;

      // 1. Increment Finished Goods Inventory
      const fgBatch = await tx.stockBatch.create({
        data: {
          companyId,
          itemId: order.finishedItemId,
          warehouseId: order.warehouseId,
          batchNumber,
          quantity: actualQty,
          costPerUnit: 0,
          manufacturingDate: mfgDate,
          expiryDate: expDate
        }
      });

      // 3. Post to Stock Transaction Ledger
      const currentBatches = await tx.stockBatch.findMany({
        where: { itemId: order.finishedItemId, isDepleted: false }
      });
      const balanceAfter = currentBatches.reduce((sum, b) => sum + Number(b.quantity), 0);

      await tx.stockTransaction.create({
        data: {
          companyId,
          itemId: order.finishedItemId,
          warehouseId: order.warehouseId,
          batchId: fgBatch.id,
          transactionType: 'PRODUCTION_RECEIPT',
          referenceType: 'PRODUCTION_ORDER',
          referenceId: order.id,
          quantity: actualQty,
          balanceAfter,
          unitCost: 0,
          totalCost: 0,
          notes: `Finished goods receipt from Prod Order: ${order.orderNumber} - Batch: ${batchNumber}`,
          createdBy: userId
        }
      });

      // 4. Update Production Order status to COMPLETED
      const completedOrder = await tx.productionOrder.update({
        where: { id: order.id },
        data: {
          status: 'COMPLETED',
          completedQuantity: actualQty,
          rejectedQuantity: rejectionQty,
          actualEndDate: new Date()
        }
      });

      return {
        order: completedOrder,
        batchNumber,
        receivedQuantity: actualQty
      };
    });
  }
}

