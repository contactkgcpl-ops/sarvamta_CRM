export interface OrderItemInput {
  productId?: string;
  variantId?: string;
  itemId?: string;
  productCodeSnapshot?: string;
  productNameSnapshot: string;
  quantity: number;
  baseQuantity?: number;
  unit: string;
  unitRate: number;
  discountPercent?: number;
  discountAmount?: number;
  taxRate?: number;
  taxableAmount?: number;
  taxAmount?: number;
  totalAmount?: number;
  remarks?: string;
}

export interface CreateOrderInput {
  // Customer info
  customerId?: string;
  customerName?: string;
  customerCode?: string;
  contactPerson?: string;
  mobile?: string;
  whatsapp?: string;
  email?: string;
  gstin?: string;
  billingAddress?: string;
  shippingAddress?: string;
  city?: string;
  state?: string;
  country?: string;
  pincode?: string;

  // Lead link
  leadId?: string;
  quotationId?: string;

  // Dates & Delivery
  orderDate?: string;
  expectedDeliveryDate: string;
  deliveryLocation?: string;
  deliveryContactPerson?: string;
  deliveryContactPhone?: string;

  // Commercial Terms
  paymentTerms?: string;
  advancePercentage?: number;
  advanceAmount?: number;
  creditPeriod?: number;
  deliveryTerms?: string;
  freightTerms?: string;
  warrantyTerms?: string;
  specialInstructions?: string;

  // Other details
  priority?: 'LOW' | 'MEDIUM' | 'HIGH';
  assignedToId?: string;
  internalRemarks?: string;
  customerRemarks?: string;

  // Additional charges
  overallDiscount?: number;
  otherCharges?: number;
  freightCharges?: number;
  packagingCharges?: number;

  // Line items
  items: OrderItemInput[];

  // Documents
  documents?: Array<{
    fileName: string;
    originalName: string;
    filePath: string;
    fileType: string;
    fileSize?: number;
    documentType?: string;
  }>;
}

export interface UpdateOrderInput extends Partial<CreateOrderInput> {
  status?: string;
}

export interface OrderQueryFilters {
  status?: string;
  paymentStatus?: string;
  customerId?: string;
  assignedToId?: string;
  productId?: string;
  startDate?: string;
  endDate?: string;
  deliveryStartDate?: string;
  deliveryEndDate?: string;
  search?: string;
  page?: number | string;
  limit?: number | string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  export?: string;
}
