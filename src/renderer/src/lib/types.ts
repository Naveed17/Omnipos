import type { PackUnit } from '@shared/packUnits';
export type { PackUnit };

export type ModuleKey = "fastfood" | "minimart";

export interface Product {
  id: string;
  module: ModuleKey;
  name: string;
  nameUrdu?: string;
  description?: string;
  costPrice?: number; // PKR purchase cost per unit
  price: number; // PKR retail selling price per unit
  pricingType?: string; // 'fixed' | 'smlxl' | 'halffull' | 'perkg' | 'amountse' | 'perpiece' | 'custom'
  itemRole?: 'food_menu' | 'retail_product' | 'raw_ingredient';
  isKitchenRouted?: boolean; // Send line to Kitchen Display System / KOT
  category: string;
  skuCode?: string; // e.g. SKU-62658411
  barcode?: string; // e.g. barcode scanner string
  rackLocation?: string; // e.g. Rack A-01
  unit?: string; // e.g. PCS / KG / LTR / PACK
  primaryUnit?: string; // e.g. "Carton" / "Box"
  secondaryUnit?: string; // e.g. "Piece" / "Pouch"
  conversionRate?: number; // e.g. 1 Carton = 24 Pieces
  secondaryPrice?: number; // Retail selling price per secondary unit (PKR)
  /** Pack levels above the base unit, e.g. Box = 100 Tablet (JSON string straight from the DB) */
  packUnits?: PackUnit[] | string;
  genericName?: string; // Formula / Generic / Salt name (Pharmacy)
  trackBatchExpiry?: boolean;
  batchNumber?: string;
  mfgDate?: string;
  expiryDate?: string;
  minThreshold?: number; // Low stock threshold e.g. 10
  openingStock?: number; // Initial stock e.g. 50
  prepTime?: number; // Minutes for kitchen timing
  displayOrder?: number; // Rank on POS screen
  tags?: string[]; // Bestseller, New, Spicy, Chef Special, Must Try
  allergens?: string[]; // Nuts, Dairy, Gluten, Egg
  isAvailable?: boolean; // Visible on POS
  imageBase64?: string;
  imageUrl?: string;
  hasVariants?: boolean;
  variants?: ProductVariant[]; // e.g. Small/Medium/Large or Sizes S/M/L
  recipe?: RecipeLine[] | string; // ingredients consumed per unit sold (string when straight from the DB)
  createdAt: string;
  updatedAt: string;
}

/** One ingredient of a menu item's recipe (bill of materials). */
export interface RecipeLine {
  ingredientId: string;
  ingredientName?: string;
  quantity: number; // ingredient stock units used per 1 unit sold
  variantLabel?: string; // only for this size/variant; omitted = every variant
}

export interface ProductVariant {
  id: string;
  label: string; // "Small", "S", "M", "42", "Full", etc.
  price?: number; // direct retail price for this variant
  priceDelta: number; // added to base retail price
  costDelta?: number; // added to base cost price
  stock?: number; // individual stock for this variant
  skuCode?: string; // variant-specific SKU barcode
}

export interface CartLine {
  productId: string;
  name: string;
  nameUrdu?: string;
  unitPrice: number;
  /** Quotation line: discount on this line only, in percent */
  discountPercent?: number;
  /** Quotation line: units already sold through the POS */
  soldQty?: number;
  /** POS cart line loaded from a quotation: index of that quotation line */
  quoteLineIndex?: number;
  quantity: number;
  variantLabel?: string;
  selectedUnit?: string; // 'primary' (wholesale, e.g. Carton) | 'secondary' (retail piece)
  unitLabel?: string; // 'Box' | 'Pcs'
  unitFactor?: number; // stock (base) units per 1 quantity of this line, e.g. 24 for a Carton
  costPrice?: number; // captured at sale time for accurate COGS
  batchNumber?: string;
  expiryDate?: string;
  notes?: string;
  imageUrl?: string;
}

export type OrderStage = "cart" | "kot" | "billed" | "paid";

export interface SplitPaymentBreakdown {
  cash?: number;
  card?: number;
  online?: number;
  khata?: number;
}

export interface Order {
  id: string;
  module: ModuleKey;
  lines: CartLine[];
  discountPercent: number;
  customerName?: string;
  /** Khata / customer account this sale belongs to */
  customerId?: string;
  customerPhone?: string;
  paymentMode?: 'cash' | 'card' | 'khata' | 'split' | string;
  splitPayments?: SplitPaymentBreakdown;
  orderType?: "dine-in" | "takeaway" | "delivery" | "khata";
  stage: OrderStage | "refunded";
  totalAmount?: number;
  refundedAmount?: number;
  tokenNo?: number | string;
  tableNo?: string;
  /** Cashier (signed-in user) who made the sale */
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReturnedLineItem {
  /** Index of the line on the invoice; lets the backend check what is still returnable */
  lineIndex?: number;
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  variantLabel?: string;
  selectedUnit?: string; // 'primary' when the line was sold in the wholesale unit
}

export interface OrderRefund {
  id: string;
  orderId: string;
  customerName?: string;
  /** CN-<year>-<seq>, given by the backend */
  creditNoteNo?: string;
  refundAmount: number;
  paymentMode: 'cash' | 'khata' | 'card' | string;
  reason?: string;
  /** Ledger account credited when paymentMode is khata */
  khataId?: string;
  items: ReturnedLineItem[] | string;
  createdAt: string;
}

export interface Quotation {
  id: string;
  quoteNumber: string;
  module: ModuleKey;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  lines: CartLine[];
  subtotal: number;
  discountPercent: number;
  discountAmount: number;
  taxAmount?: number;
  totalAmount: number;
  validUntil: string;
  notes?: string;
  terms?: string;
  status: 'draft' | 'sent' | 'accepted' | 'rejected' | 'revised' | 'partial' | 'converted' | 'expired';
  /** Advance taken against this quotation, held as credit on the customer's khata */
  advanceAmount?: number;
  advanceKhataId?: string;
  /** POS sales of this quotation (partial or full) */
  sales?: { orderId: string; at: string; lines: { lineIndex: number; qty: number }[] }[];
  /** Quotation this one revises (set on QT-…-R1, R2…) */
  revisionOf?: string;
  convertedOrderId?: string;
  convertedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type StockMovementType = "in" | "out";

export interface StockMovement {
  id: string;
  module: ModuleKey;
  productId: string;
  productName: string;
  type: StockMovementType;
  quantity: number;
  unitCost?: number | null; // Purchase price per unit
  unitPrice?: number | null; // Retail selling price per unit
  batchNumber?: string;
  expiryDate?: string;
  reason?: string; // for stock-out: sale / damage / waste / adjustment
  note?: string;
  referenceInvoice?: string;
  vendorName?: string;
  /** Supplier whose payable a receipt was posted to (posted by the backend with the stock) */
  vendorId?: string | null;
  createdBy?: string | null; // user who recorded the entry
  reversalOf?: string | null; // set on a reversal entry: the id it reverses
  reversedAt?: string | null; // set on an entry that has been reversed
  reversedBy?: string | null;
  correctionOf?: string | null; // set on a corrected entry: the id it replaces
  variantAllocations?: Record<string, number> | string | null; // size/variant split, e.g. { S: 2, M: 3 }
  date: string;
}

export interface PurchaseBillLine {
  id: string;
  productId?: string;
  productName: string;
  variantId?: string;
  variantLabel?: string;
  quantity: number; // in the line's unit (see unitMode)
  /** 'base', 'wholesale' (the largest pack, older bills) or a pack level key ('pack:BOX'): quantity / cost are per that unit */
  unitMode?: 'base' | 'wholesale' | string;
  /** Name of the pack unit the line was received in (e.g. "BOX"), for printing */
  unitName?: string;
  unitCost: number; // per the line's unit
  /** Free units from the supplier (e.g. 10 + 1), in the line's unit; stocked at no extra cost */
  bonusQty?: number;
  retailPrice?: number;
  batchNumber?: string;
  expiryDate?: string;
  totalCost: number;
}

export interface PurchaseBill {
  id: string;
  billNumber: string;
  vendorId?: string;
  vendorName: string;
  vendorPhone?: string;
  billDate: string;
  lines: PurchaseBillLine[];
  subtotal: number;
  discountAmount?: number;
  taxAmount?: number;
  /** Freight / other charges on the delivery */
  freightAmount?: number;
  grandTotal: number;
  paidAmount: number;
  paymentMode: 'cash' | 'bank' | 'khata' | 'split';
  paymentStatus: 'paid' | 'partial' | 'unpaid';
  notes?: string;
  createdBy?: string; // user who recorded the bill
  createdAt: string;
  updatedAt: string;
}

export type CategoryProfile =
  | 'footwear'
  | 'apparel'
  | 'grocery'
  | 'cosmetics'
  | 'pharmacy'
  | 'electronics'
  | 'bakery'
  | 'food'
  | 'hardware'
  | 'electric'
  | 'cctv'
  | 'standard';

export interface Category {
  id: string;
  module: ModuleKey;
  name: string;
  profile?: CategoryProfile;
  suggestedSizes?: string[];
  suggestedUnits?: string[];
  /** POS tile colour key from CATEGORY_COLORS ("" or missing = automatic). */
  color?: string | null;
  /** POS tile icon key from CATEGORY_ICONS ("" or missing = picked from the name). */
  icon?: string | null;
  /** Position on the POS category board (lower first). */
  displayOrder?: number | null;
  createdAt?: string;
  updatedAt?: string;
}
