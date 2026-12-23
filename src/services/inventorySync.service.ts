import { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../config/db';

type DbClient = PrismaClient | Prisma.TransactionClient;

export interface EnsureItemParams {
  productId?: string | null;
  itemId?: string | null;
  productCode?: string | null;
  productName?: string | null;
  unit?: string | null;
  sellingPrice?: number | null;
}

export interface EnsureRawMaterialItemParams {
  rawMaterialId?: string | null;
  materialCode?: string | null;
  name?: string | null;
  unit?: string | null;
  standardCost?: number | null;
  category?: string | null;
}

export class InventorySyncService {
  private static async findOrCreateCategory(
    db: DbClient,
    companyId: string,
    code: string,
    name: string,
    description: string
  ) {
    let category = await db.itemCategory.findFirst({
      where: { companyId, code }
    });
    if (!category) {
      category = await db.itemCategory.findFirst({
        where: { companyId }
      });
    }
    if (!category) {
      category = await db.itemCategory.create({
        data: { companyId, code, name, description }
      });
    }
    return category;
  }

  /**
   * Resolves or creates the corresponding Inventory Item for a RawMaterial.
   */
  static async ensureItemForRawMaterial(
    db: DbClient,
    companyId: string,
    params: EnsureRawMaterialItemParams
  ) {
    const rmCode = params.materialCode?.trim() || null;
    const rmName = params.name?.trim() || null;
    const unit = params.unit?.trim().toUpperCase() || 'KG';
    const standardCost = Number(params.standardCost || 0);

    if (!rmCode && !rmName) return null;

    const companyItems = await db.item.findMany({ where: { companyId } });
    const normalizedCode = rmCode?.toUpperCase().trim();
    const normalizedName = rmName?.toLowerCase().trim();

    const matched = companyItems.find((it) => {
      if (normalizedCode && it.itemCode.toUpperCase().trim() === normalizedCode) return true;
      if (normalizedName && it.name.toLowerCase().trim() === normalizedName) return true;
      return false;
    });

    if (matched) return matched;

    const category = await this.findOrCreateCategory(
      db,
      companyId,
      'RM',
      params.category?.trim() || 'Raw Materials',
      'Auto-created category for raw material items'
    );

    const fallbackCode = (rmCode || `RM-${Date.now().toString().slice(-6)}`).toUpperCase().trim();
    return db.item.create({
      data: {
        companyId,
        itemCode: fallbackCode,
        name: rmName || fallbackCode,
        itemType: 'RAW_MATERIAL',
        categoryId: category.id,
        unit,
        sellingPrice: 0,
        purchasePrice: standardCost,
        standardCost,
        minStockLevel: 0,
        reorderPoint: 0,
        trackBatch: true,
        isActive: true
      }
    });
  }
  /**
   * Resolves or creates the corresponding Inventory Item for a Product or SalesOrderItem.
   * Keeps Product (Sales/CRM) and Item (Inventory/Purchase/Dispatch) unified without duplicates.
   */
  static async ensureItemForProduct(
    db: DbClient,
    companyId: string,
    params: EnsureItemParams
  ) {
    if (params.itemId) {
      const byId = await db.item.findFirst({
        where: { id: params.itemId, companyId }
      });
      if (byId) return byId;
    }

    let prodCode = params.productCode?.trim() || null;
    let prodName = params.productName?.trim() || null;
    let unit = params.unit?.trim().toUpperCase() || 'KG';
    let sellingPrice = Number(params.sellingPrice || 0);
    let description: string | null = null;
    let productType = 'FG';
    let barcode: string | null = null;
    const hsnCode: string | null = null;
    const gstRate = 18;
    const trackBatch = true;
    const trackExpiry = false;

    if (!prodCode && !prodName) {
      return null;
    }

    const mappedItemType =
      productType === 'RM'
        ? 'RAW_MATERIAL'
        : productType === 'PM'
        ? 'PACKAGING_MATERIAL'
        : 'FINISHED_GOODS';

    // Match against existing company items case-insensitively
    const companyItems = await db.item.findMany({
      where: { companyId }
    });

    const normalizedCode = prodCode?.toUpperCase().trim();
    const normalizedName = prodName?.toLowerCase().trim();

    const matched = companyItems.find((it) => {
      if (normalizedCode && it.itemCode.toUpperCase().trim() === normalizedCode) return true;
      if (normalizedName && it.name.toLowerCase().trim() === normalizedName) return true;
      return false;
    });

    if (matched) {
      if (
        params.productId &&
        (matched.itemType !== mappedItemType || matched.trackBatch !== trackBatch || matched.trackExpiry !== trackExpiry)
      ) {
        return db.item.update({
          where: { id: matched.id },
          data: {
            itemType: mappedItemType,
            trackBatch,
            trackExpiry,
            barcode: barcode ?? matched.barcode,
            hsnCode: hsnCode ?? matched.hsnCode,
            gstRate
          }
        });
      }
      return matched;
    }

    const catMeta =
      productType === 'RM'
        ? { code: 'RM', name: 'Raw Materials', desc: 'Auto-created category for raw material items' }
        : productType === 'PM'
        ? { code: 'PM', name: 'Packaging Materials', desc: 'Auto-created category for packaging material items' }
        : { code: 'FG', name: 'Finished Goods', desc: 'Auto-created default category for finished products' };

    const category = await this.findOrCreateCategory(
      db,
      companyId,
      catMeta.code,
      catMeta.name,
      catMeta.desc
    );

    const fallbackCode = (prodCode || `SKU-${Date.now().toString().slice(-6)}`).toUpperCase().trim();
    const finalName = prodName || fallbackCode;

    return db.item.create({
      data: {
        companyId,
        itemCode: fallbackCode,
        name: finalName,
        description,
        itemType: mappedItemType,
        categoryId: category.id,
        unit,
        hsnCode,
        gstRate,
        barcode,
        sellingPrice,
        purchasePrice: 0,
        standardCost: 0,
        minStockLevel: 0,
        reorderPoint: 0,
        trackBatch,
        trackExpiry,
        isActive: true
      }
    });
  }

  /**
   * Computes currentStock, allocatedStock, and availableStock per itemId from non-depleted batches.
   */
  static async getStockSummaryMap(db: DbClient, companyId: string, itemIds?: string[]) {
    const where: any = { companyId, isDepleted: false };
    if (itemIds && itemIds.length > 0) {
      where.itemId = { in: itemIds };
    }

    const batches = await db.stockBatch.findMany({
      where,
      include: {
        warehouse: { select: { id: true, name: true, code: true } }
      },
      orderBy: { createdAt: 'asc' }
    });

    const map = new Map<
      string,
      {
        totalStock: number;
        allocatedStock: number;
        availableStock: number;
        batches: typeof batches;
      }
    >();

    for (const b of batches) {
      const entry = map.get(b.itemId) || {
        totalStock: 0,
        allocatedStock: 0,
        availableStock: 0,
        batches: []
      };
      const qty = Number(b.quantity || 0);
      const alloc = Number(b.allocatedQuantity || 0);
      entry.totalStock += qty;
      entry.allocatedStock += alloc;
      entry.availableStock = Math.max(0, entry.totalStock - entry.allocatedStock);
      entry.batches.push(b);
      map.set(b.itemId, entry);
    }

    return map;
  }

  /**
   * Links unlinked SalesOrderItems that have a text snapshot to Inventory Items.
   */
  static async syncAllProductsAndOrderItems(companyId: string) {
    const unlinkedOrderItems = await prisma.salesOrderItem.findMany({
      where: {
        salesOrder: { companyId },
        itemId: null,
        productNameSnapshot: { not: null }
      }
    });

    let linkedOrderItems = 0;
    for (const soi of unlinkedOrderItems) {
      const item = await this.ensureItemForProduct(prisma, companyId, {
        productCode: soi.productCodeSnapshot,
        productName: soi.productNameSnapshot,
        unit: soi.unit,
        sellingPrice: Number(soi.unitRate || 0)
      });
      if (item?.id) {
        await prisma.salesOrderItem.update({
          where: { id: soi.id },
          data: { itemId: item.id }
        });
        linkedOrderItems += 1;
      }
    }

    return { syncedProducts: 0, linkedOrderItems };
  }
}
