/**
 * Profit & loss arithmetic shared by the Reports screen and GET /api/reports/analytics, so the
 * till and the backend give the same figures.
 *
 * Rules:
 * - A sale counts once it is settled: stage "paid" or "refunded" (a refunded bill was still a
 *   sale; its return is counted separately as a return). Cart / KOT / billed orders are not sales.
 * - Returns are counted on the day they were made (credit-note date), at the amount refunded.
 * - Cost of goods comes from the stock ledger: the cost recorded on the sale's own stock-out entry
 *   (sale_<order>_<line>) plus any recipe ingredients it used (sale_<order>_<line>_r<k>). Lines
 *   with no ledger entry fall back to the item's current average cost. Returned units take their
 *   cost back out of COGS. Nothing is estimated: lines with no cost at all are reported as such.
 */

import { unitFactorFor } from './packUnits';

export interface ReportOrderLine {
  productId?: string | null;
  name: string;
  unitPrice: number;
  quantity: number;
  selectedUnit?: string | null;
  variantLabel?: string | null;
  costPrice?: number | null;
}

export interface ReportOrder {
  id: string;
  stage?: string | null;
  createdAt: string | Date;
  totalAmount?: number | null;
  discountPercent?: number | null;
  refundedAmount?: number | null;
  paymentMode?: string | null;
  splitPayments?: unknown;
  lines?: ReportOrderLine[];
}

export interface ReportRefund {
  orderId: string;
  refundAmount: number;
  items: unknown;
  createdAt: string | Date;
}

export interface ReportExpense {
  amount: number;
  date?: string | Date | null;
  createdAt?: string | Date | null;
  category?: string | null;
}

export interface ReportProduct {
  id: string;
  name?: string;
  costPrice?: number | null;
  conversionRate?: number | null;
  primaryUnit?: string | null;
  packUnits?: unknown;
}

export interface ReportMovement {
  id: string;
  type: string;
  quantity: number;
  unitCost?: number | null;
  productId?: string;
  reversedAt?: string | Date | null;
}

export interface ProfitReportItem {
  key: string;
  name: string;
  quantity: number;
  revenue: number;
  cost: number;
  profit: number;
}

export interface ProfitReport {
  totalGrossSales: number;
  totalDiscounts: number;
  totalCharges: number;
  totalSalesAfterDiscount: number;
  totalRefunds: number;
  netSales: number;
  saleCOGS: number;
  returnedCOGS: number;
  estimatedCOGS: number;
  grossProfit: number;
  totalExpenses: number;
  netProfit: number;
  totalOrdersCount: number;
  totalRefundsCount: number;
  totalUnitsSold: number;
  /** Units sold in the period with no cost on record (their profit is overstated) */
  unitsWithoutCost: number;
  isRealCostUsed: boolean;
  paymentBreakdown: { cash: number; card: number; online: number; khata: number; other: number };
  topSellingItems: ProfitReportItem[];
  topProfitItems: ProfitReportItem[];
  expensesByCategory: { category: string; amount: number }[];
}

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;
const time = (v: string | Date | null | undefined): number => (v ? new Date(v).getTime() : NaN);

/** Settled sale: paid, or paid and later (partly / fully) returned. No stage = old paid order. */
export function isSettledSale(stage: string | null | undefined): boolean {
  return !stage || stage === 'paid' || stage === 'refunded';
}

/** Base (stock) units per 1 quantity of a line: a pack-unit line (Carton, Box…) counts the units it holds. */
export function lineUnitFactor(
  line: Pick<ReportOrderLine, 'selectedUnit'>,
  product?: Pick<ReportProduct, 'conversionRate' | 'primaryUnit' | 'packUnits'> | null,
): number {
  return unitFactorFor(line.selectedUnit, product);
}

function parseItems(items: unknown): any[] {
  if (Array.isArray(items)) return items;
  if (typeof items === 'string') {
    try {
      const v = JSON.parse(items);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseSplit(raw: unknown): Record<string, number> | null {
  let v: any = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  return v && typeof v === 'object' ? v : null;
}

function paymentBucket(mode: string | null | undefined): 'cash' | 'card' | 'online' | 'khata' | 'other' {
  const m = String(mode || 'cash').toLowerCase();
  if (m === 'cash') return 'cash';
  if (m === 'card') return 'card';
  if (['online', 'bank', 'easypaisa', 'jazzcash'].includes(m)) return 'online';
  if (['khata', 'credit', 'udhaar'].includes(m)) return 'khata';
  return 'other';
}

export function computeProfitReport(input: {
  orders: ReportOrder[];
  refunds: ReportRefund[];
  expenses: ReportExpense[];
  products: ReportProduct[];
  movements: ReportMovement[];
  start: Date | number;
  end: Date | number;
}): ProfitReport {
  const startMs = typeof input.start === 'number' ? input.start : input.start.getTime();
  const endMs = typeof input.end === 'number' ? input.end : input.end.getTime();
  const inRange = (v: string | Date | null | undefined) => {
    const t = time(v);
    return Number.isFinite(t) && t >= startMs && t <= endMs;
  };

  const productById = new Map(input.products.map((p) => [p.id, p]));
  const productByName = new Map(input.products.filter((p) => p.name).map((p) => [String(p.name).toLowerCase().trim(), p]));
  // Sale ledger entries by order: sale_<orderId>_<line>[_r<k>]
  const saleMoves = new Map<string, ReportMovement[]>();
  for (const m of input.movements) {
    if (!m?.id || !String(m.id).startsWith('sale_') || m.type !== 'out' || m.reversedAt) continue;
    const rest = String(m.id).slice(5);
    const match = rest.match(/^(.*)_(\d+)(?:_r\d+)?$/);
    if (!match) continue;
    const key = `${match[1]}#${match[2]}`;
    const list = saleMoves.get(key) || [];
    list.push(m);
    saleMoves.set(key, list);
  }

  const productFor = (l: ReportOrderLine) =>
    (l.productId ? productById.get(l.productId) : undefined) || productByName.get(String(l.name || '').toLowerCase().trim());

  /** Cost of 1 quantity of an order line (in the line's own unit); null when unknown. */
  const lineCostCache = new Map<string, number | null>();
  const lineUnitCost = (order: ReportOrder, idx: number): number | null => {
    const cacheKey = `${order.id}#${idx}`;
    if (lineCostCache.has(cacheKey)) return lineCostCache.get(cacheKey)!;
    const line = (order.lines || [])[idx];
    let result: number | null = null;
    if (line) {
      const qty = Number(line.quantity || 0);
      const product = productFor(line);
      const moves = saleMoves.get(cacheKey) || [];
      if (moves.length > 0 && qty > 0) {
        let total = 0;
        let known = true;
        for (const m of moves) {
          const ledgerProduct = m.productId ? productById.get(m.productId) : undefined;
          const c = Number(m.unitCost) > 0 ? Number(m.unitCost) : Number(ledgerProduct?.costPrice || 0);
          if (!(c > 0)) known = false;
          total += Number(m.quantity || 0) * c;
        }
        result = known || total > 0 ? total / qty : null;
      } else {
        const productCost = Number(product?.costPrice || 0);
        const perBase = productCost > 0 ? productCost : Number(line.costPrice || 0);
        result = perBase > 0 ? perBase * lineUnitFactor(line, product) : null;
      }
    }
    lineCostCache.set(cacheKey, result);
    return result;
  };

  const r: ProfitReport = {
    totalGrossSales: 0,
    totalDiscounts: 0,
    totalCharges: 0,
    totalSalesAfterDiscount: 0,
    totalRefunds: 0,
    netSales: 0,
    saleCOGS: 0,
    returnedCOGS: 0,
    estimatedCOGS: 0,
    grossProfit: 0,
    totalExpenses: 0,
    netProfit: 0,
    totalOrdersCount: 0,
    totalRefundsCount: 0,
    totalUnitsSold: 0,
    unitsWithoutCost: 0,
    isRealCostUsed: false,
    paymentBreakdown: { cash: 0, card: 0, online: 0, khata: 0, other: 0 },
    topSellingItems: [],
    topProfitItems: [],
    expensesByCategory: [],
  };

  const items = new Map<string, ProfitReportItem>();
  const itemFor = (l: ReportOrderLine): ProfitReportItem => {
    const key = l.productId || String(l.name || 'Item').toLowerCase().trim();
    let it = items.get(key);
    if (!it) {
      it = { key, name: l.name || 'Item', quantity: 0, revenue: 0, cost: 0, profit: 0 };
      items.set(key, it);
    }
    return it;
  };

  const orderById = new Map(input.orders.map((o) => [o.id, o]));

  for (const o of input.orders) {
    if (!isSettledSale(o.stage) || !inRange(o.createdAt)) continue;
    const lines = o.lines || [];
    const sub = lines.reduce((s, l) => s + Number(l.unitPrice || 0) * Number(l.quantity || 0), 0);
    const discount = Math.min(sub, (sub * Number(o.discountPercent || 0)) / 100);
    const net = typeof o.totalAmount === 'number' && o.totalAmount >= 0 ? o.totalAmount : sub - discount;
    // Whatever the bill adds beyond the discounted lines (delivery fee, rounding) is a charge
    const charges = net - (sub - discount);
    r.totalOrdersCount++;
    r.totalGrossSales += sub;
    r.totalDiscounts += charges < 0 ? discount - charges : discount;
    r.totalCharges += Math.max(0, charges);
    r.totalSalesAfterDiscount += net;

    const split = String(o.paymentMode || '') === 'split' ? parseSplit(o.splitPayments) : null;
    if (split) {
      for (const [k, v] of Object.entries(split)) r.paymentBreakdown[paymentBucket(k)] += Number(v) || 0;
    } else {
      r.paymentBreakdown[paymentBucket(o.paymentMode)] += net;
    }

    const factor = sub > 0 ? net / sub : 1;
    lines.forEach((l, idx) => {
      const qty = Number(l.quantity || 0);
      r.totalUnitsSold += qty;
      const unitCost = lineUnitCost(o, idx);
      const cost = unitCost === null ? 0 : unitCost * qty;
      if (unitCost === null) r.unitsWithoutCost += qty;
      r.saleCOGS += cost;
      const it = itemFor(l);
      const revenue = Number(l.unitPrice || 0) * qty * factor;
      it.quantity += qty;
      it.revenue += revenue;
      it.cost += cost;
    });
  }

  for (const ref of input.refunds) {
    if (!inRange(ref.createdAt)) continue;
    r.totalRefundsCount++;
    const amount = Number(ref.refundAmount || 0);
    r.totalRefunds += amount;
    const order = orderById.get(ref.orderId);
    const returned = parseItems(ref.items);
    const returnedGross = returned.reduce((s, it) => s + Number(it?.unitPrice || 0) * Number(it?.quantity || 0), 0);
    for (const it of returned) {
      const qty = Number(it?.quantity || 0);
      if (!(qty > 0)) continue;
      let idx = Number.isInteger(it?.lineIndex) ? Number(it.lineIndex) : -1;
      if (order && (idx < 0 || idx >= (order.lines || []).length)) {
        idx = (order.lines || []).findIndex(
          (l) =>
            String(l.productId || '') === String(it?.productId || '') &&
            (l.variantLabel || '') === (it?.variantLabel || '') &&
            (l.selectedUnit || '') === (it?.selectedUnit || ''),
        );
      }
      const line: ReportOrderLine = order && idx >= 0 ? order.lines![idx] : it;
      let unitCost: number | null = order && idx >= 0 ? lineUnitCost(order, idx) : null;
      if (unitCost === null) {
        const p = productFor(line);
        unitCost = Number(p?.costPrice) > 0 ? Number(p!.costPrice) * lineUnitFactor(line, p) : null;
      }
      const cost = unitCost === null ? 0 : unitCost * qty;
      r.returnedCOGS += cost;
      const item = itemFor(line);
      // Share of the refund that belongs to this line
      const share = returnedGross > 0 ? (Number(it?.unitPrice || 0) * qty) / returnedGross : 1 / returned.length;
      item.quantity -= qty;
      item.revenue -= amount * share;
      item.cost -= cost;
    }
  }

  const byCategory = new Map<string, number>();
  for (const e of input.expenses) {
    if (!inRange(e.date || e.createdAt)) continue;
    const amt = Number(e.amount) || 0;
    r.totalExpenses += amt;
    const cat = e.category || 'Other';
    byCategory.set(cat, (byCategory.get(cat) || 0) + amt);
  }

  r.netSales = r.totalSalesAfterDiscount - r.totalRefunds;
  r.estimatedCOGS = r.saleCOGS - r.returnedCOGS;
  r.isRealCostUsed = r.unitsWithoutCost === 0;
  r.grossProfit = r.netSales - r.estimatedCOGS;
  r.netProfit = r.grossProfit - r.totalExpenses;

  const list = Array.from(items.values()).map((it) => ({
    ...it,
    quantity: Math.round(it.quantity * 1000) / 1000,
    revenue: round2(it.revenue),
    cost: round2(it.cost),
    profit: round2(it.revenue - it.cost),
  }));
  r.topSellingItems = list.filter((i) => i.quantity > 0).sort((a, b) => b.quantity - a.quantity).slice(0, 5);
  r.topProfitItems = list.filter((i) => i.quantity > 0).sort((a, b) => b.profit - a.profit).slice(0, 5);
  r.expensesByCategory = Array.from(byCategory, ([category, amount]) => ({ category, amount: round2(amount) })).sort((a, b) => b.amount - a.amount);

  for (const k of [
    'totalGrossSales', 'totalDiscounts', 'totalCharges', 'totalSalesAfterDiscount', 'totalRefunds', 'netSales',
    'saleCOGS', 'returnedCOGS', 'estimatedCOGS', 'grossProfit', 'totalExpenses', 'netProfit',
  ] as const) {
    r[k] = round2(r[k]);
  }
  for (const k of Object.keys(r.paymentBreakdown) as (keyof ProfitReport['paymentBreakdown'])[]) {
    r.paymentBreakdown[k] = round2(r.paymentBreakdown[k]);
  }
  r.totalUnitsSold = Math.round(r.totalUnitsSold * 1000) / 1000;
  r.unitsWithoutCost = Math.round(r.unitsWithoutCost * 1000) / 1000;
  return r;
}
