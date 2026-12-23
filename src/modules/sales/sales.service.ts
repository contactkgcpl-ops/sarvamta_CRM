import { prisma } from '../../config/db';
import { generateDocumentNumber } from '../../services/documentSequence.service';

export class SalesService {
  // ==========================================
  // SALES ORDERS
  // ==========================================
  static async getOrders(companyId: string, query: { status?: string }) {
    const where: any = { companyId };
    if (query.status) where.status = query.status;

    return prisma.salesOrder.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true, phone: true, state: true } },
        items: { include: { item: { select: { itemCode: true, name: true, unit: true } } } },
        invoices: { select: { id: true, invoiceNumber: true, paymentStatus: true } },
        dispatchNotes: { select: { id: true, dispatchNumber: true, status: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  static async createOrder(companyId: string, data: any) {
    const orderNumber = await generateDocumentNumber(companyId, 'SALES_ORDER', 'SO');

    let subTotal = 0;
    let totalTax = 0;

    const itemsData = data.items.map((it: any) => {
      const qty = Number(it.quantity);
      const rate = Number(it.unitRate);
      const discount = Number(it.discountPercent || 0);
      const itemSub = qty * rate * (1 - discount / 100);
      const taxRate = Number(it.taxRate || 18);
      const taxAmount = itemSub * (taxRate / 100);
      const totalAmount = itemSub + taxAmount;

      subTotal += itemSub;
      totalTax += taxAmount;

      return {
        itemId: it.itemId,
        quantity: qty,
        unit: it.unit || 'NOS',
        unitRate: rate,
        discountPercent: discount,
        taxRate,
        taxAmount,
        totalAmount
      };
    });

    const grandTotal = subTotal + totalTax;

    const order = await prisma.salesOrder.create({
      data: {
        companyId,
        orderNumber,
        orderDate: data.orderDate ? new Date(data.orderDate) : new Date(),
        customerId: data.customerId,
        quotationId: data.quotationId || null,
        deliveryDate: data.deliveryDate ? new Date(data.deliveryDate) : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
        subTotal,
        discountAmount: data.discountAmount ? Number(data.discountAmount) : 0,
        taxAmount: totalTax,
        grandTotal,
        status: data.status || 'CONFIRMED',
        paymentTerms: data.paymentTerms || 'NET_30',
        shippingAddress: data.shippingAddress,
        remarks: data.remarks,
        items: { create: itemsData }
      },
      include: {
        customer: true,
        items: { include: { item: true } }
      }
    });

    // If converted from quotation, update quotation status
    if (data.quotationId) {
      await prisma.quotation.update({
        where: { id: data.quotationId },
        data: { status: 'CONVERTED' }
      });
    }

    return order;
  }

  static async getOrderById(id: string) {
    const order = await prisma.salesOrder.findUnique({
      where: { id },
      include: {
        customer: true,
        items: {
          include: {
            item: {
              include: {
                batches: {
                  where: { isDepleted: false },
                  include: { warehouse: true }
                }
              }
            }
          }
        },
        invoices: true,
        dispatchNotes: true,
        productionOrders: true
      }
    });
    if (!order) throw new Error('Sales order not found');
    return order;
  }

  static async checkOrderInventory(orderId: string) {
    const order = await prisma.salesOrder.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            item: {
              include: {
                batches: {
                  where: { isDepleted: false }
                }
              }
            }
          }
        }
      }
    });
    if (!order) throw new Error('Order not found');

    const inventoryCheck = order.items.map(orderItem => {
      const requiredQty = Number(orderItem.quantity);
      const totalAvailable = orderItem.item?.batches
        ? orderItem.item.batches.reduce(
            (sum, b) => sum + (Number(b.quantity) - Number(b.allocatedQuantity)),
            0
          )
        : 0;
      const shortage = Math.max(0, requiredQty - totalAvailable);
      const isAvailable = totalAvailable >= requiredQty;

      return {
        itemId: orderItem.itemId || null,
        itemCode: orderItem.item?.itemCode || orderItem.productCodeSnapshot || 'PROD',
        itemName: orderItem.item?.name || orderItem.productNameSnapshot || 'Product',
        unit: orderItem.unit,
        requiredQty,
        availableQty: totalAvailable,
        shortage,
        isAvailable
      };
    });

    const hasShortage = inventoryCheck.some(i => i.shortage > 0);

    return {
      orderId,
      orderNumber: order.orderNumber,
      hasShortage,
      items: inventoryCheck
    };
  }

  static async updateOrderStatus(id: string, status: string, userId?: string) {
    return prisma.salesOrder.update({
      where: { id },
      data: {
        status,
        approvedById: status === 'CONFIRMED' ? userId : undefined,
        approvedAt: status === 'CONFIRMED' ? new Date() : undefined
      }
    });
  }

  // ==========================================
  // INVOICES & GST
  // ==========================================
  static async getInvoices(companyId: string) {
    return prisma.salesInvoice.findMany({
      where: { companyId },
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        salesOrder: { select: { id: true, orderNumber: true } },
        items: { include: { item: { select: { itemCode: true, name: true } } } },
        payments: true
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  static async createInvoice(companyId: string, data: any) {
    const invoiceNumber = await generateDocumentNumber(companyId, 'INVOICE', 'INV');
    const company = await prisma.company.findUnique({ where: { id: companyId } });
    const customer = await prisma.customer.findUnique({ where: { id: data.customerId } });

    if (!customer) throw new Error('Customer not found');

    // Indian GST Logic:
    // If company state == customer state -> CGST (taxRate/2) + SGST (taxRate/2)
    // If company state != customer state -> IGST (full taxRate)
    const isInterState = company?.state?.toLowerCase().trim() !== customer.state?.toLowerCase().trim();

    let subTotal = 0;
    let cgstTotal = 0;
    let sgstTotal = 0;
    let igstTotal = 0;

    const itemsData = data.items.map((it: any) => {
      const qty = Number(it.quantity);
      const rate = Number(it.unitRate);
      const discount = Number(it.discountAmount || 0);
      const taxable = (qty * rate) - discount;
      const gstRate = Number(it.gstRate || 18);

      let cgst = 0;
      let sgst = 0;
      let igst = 0;

      if (isInterState) {
        igst = taxable * (gstRate / 100);
        igstTotal += igst;
      } else {
        cgst = taxable * (gstRate / 200);
        sgst = taxable * (gstRate / 200);
        cgstTotal += cgst;
        sgstTotal += sgst;
      }

      subTotal += taxable;

      return {
        itemId: it.itemId,
        quantity: qty,
        unitRate: rate,
        discountAmount: discount,
        hsnCode: it.hsnCode || '8538',
        gstRate,
        cgstAmount: cgst,
        sgstAmount: sgst,
        igstAmount: igst,
        totalAmount: taxable + cgst + sgst + igst
      };
    });

    const totalTax = cgstTotal + sgstTotal + igstTotal;
    const grandTotal = subTotal + totalTax;

    const invoice = await prisma.salesInvoice.create({
      data: {
        companyId,
        invoiceNumber,
        invoiceDate: data.invoiceDate ? new Date(data.invoiceDate) : new Date(),
        dueDate: data.dueDate ? new Date(data.dueDate) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        salesOrderId: data.salesOrderId || null,
        customerId: data.customerId,
        subTotal,
        taxableAmount: subTotal,
        cgstAmount: cgstTotal,
        sgstAmount: sgstTotal,
        igstAmount: igstTotal,
        totalTax,
        grandTotal,
        paidAmount: 0,
        balanceAmount: grandTotal,
        paymentStatus: 'UNPAID',
        status: 'POSTED',
        items: { create: itemsData }
      },
      include: {
        customer: true,
        items: { include: { item: true } }
      }
    });

    // Update customer outstanding balance
    await prisma.customer.update({
      where: { id: customer.id },
      data: { currentBalance: { increment: grandTotal } }
    });

    return invoice;
  }

  // ==========================================
  // CUSTOMER PAYMENTS
  // ==========================================
  static async recordPayment(companyId: string, data: any) {
    const paymentNumber = await generateDocumentNumber(companyId, 'PAYMENT', 'RCP');
    const amount = Number(data.amount);

    const payment = await prisma.customerPayment.create({
      data: {
        companyId,
        paymentNumber,
        paymentDate: data.paymentDate ? new Date(data.paymentDate) : new Date(),
        customerId: data.customerId,
        invoiceId: data.invoiceId || null,
        amount,
        paymentMode: data.paymentMode || 'BANK_TRANSFER',
        referenceNumber: data.referenceNumber,
        notes: data.notes
      }
    });

    // If linked to invoice, update invoice balances
    if (data.invoiceId) {
      const invoice = await prisma.salesInvoice.findUnique({ where: { id: data.invoiceId } });
      if (invoice) {
        const newPaid = Number(invoice.paidAmount) + amount;
        const newBalance = Math.max(0, Number(invoice.grandTotal) - newPaid);
        const paymentStatus = newBalance <= 0 ? 'PAID' : 'PARTIAL';

        await prisma.salesInvoice.update({
          where: { id: data.invoiceId },
          data: {
            paidAmount: newPaid,
            balanceAmount: newBalance,
            paymentStatus
          }
        });
      }
    }

    // Reduce customer outstanding balance
    await prisma.customer.update({
      where: { id: data.customerId },
      data: { currentBalance: { decrement: amount } }
    });

    return payment;
  }
}

