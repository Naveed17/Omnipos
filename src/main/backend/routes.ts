import { Express, Request, Response } from 'express';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { getPrisma } from '../database/client';
import { getImagesDir, resolveImagePath } from '../backup/images-paths';
import {
  round3,
  openBatchForReceipt,
  consumeFefo,
  restoreAllocations,
  resizeReceiptBatch,
  syncProductNearestBatch,
} from './stockBatches';
import { parseRefundItems, returnedQtyByLine, billPriceFactor, lineRefundValue } from '@shared/refunds';
import { nextQuoteNumber, sameQuoteNumber, nextCreditNoteNumber, applyQuotationSale, nextYearlyNumber } from '@shared/quotes';
import { computeKhataAging } from '@shared/khataAging';
import { computeProfitReport } from '@shared/salesReport';
import { parsePackUnits, legacyConversionOf, unitFactorFor } from '@shared/packUnits';
import { evaluateStockAlerts, readLowStockDefault, alertLimitFor, LOW_STOCK_DEFAULT_SETTING } from './stockAlerts';
import { isPrivateSettingKey, registerStockLockRoutes } from './stockLock';

export function saveBase64Image(dataUrlOrBase64: string, prefix: string): string | null {
  if (!dataUrlOrBase64 || typeof dataUrlOrBase64 !== 'string') return null;
  if (dataUrlOrBase64.startsWith('images/') || dataUrlOrBase64.startsWith('/images/')) {
    return dataUrlOrBase64;
  }
  let ext = 'png';
  let base64 = dataUrlOrBase64;
  const match = dataUrlOrBase64.match(/^data:(image\/([a-zA-Z0-9+.-]+));base64,(.+)$/);
  if (match) {
    ext = match[2] === 'jpeg' ? 'jpg' : match[2];
    base64 = match[3];
  } else if (dataUrlOrBase64.startsWith('data:')) {
    return dataUrlOrBase64;
  }

  try {
    const dir = getImagesDir('products');
    const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `${safePrefix}.${ext}`;
    const dest = join(dir, filename);
    writeFileSync(dest, Buffer.from(base64, 'base64'));
    return `images/products/${filename}`;
  } catch (err) {
    console.warn('[saveBase64Image] Error saving image file:', err);
    return dataUrlOrBase64;
  }
}

/**
 * Quantity of a sale / return line in the product's base (retail) unit. A line sold in a pack
 * unit (selectedUnit 'primary' for the legacy wholesale unit, 'pack:<UNIT>' for a pack level,
 * e.g. 1 Carton) is multiplied by the base units that pack holds.
 */
export function baseQuantity(
  line: { quantity?: unknown; selectedUnit?: unknown },
  product: { conversionRate?: number | null; primaryUnit?: string | null; packUnits?: unknown } | null,
): number {
  const qty = Number(line.quantity || 1);
  return round3(qty * unitFactorFor(line.selectedUnit, product));
}

/** Deterministic id for the 'out' movement of a POS sale line (client writes the same id offline). */
/** User sent by the app in the x-omnipos-user header (base64 of URI-encoded JSON), if any. */
export function requestUser(req: Request): { name?: string; role?: string; permissions: string[] } | null {
  const raw = req.header('x-omnipos-user');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(Buffer.from(raw, 'base64').toString('utf8')));
    return { name: parsed?.name, role: parsed?.role, permissions: Array.isArray(parsed?.permissions) ? parsed.permissions : [] };
  } catch {
    return null;
  }
}

/**
 * Stock corrections (edit, reverse, physical count) need the "Stock Corrections" permission.
 * Requests that carry no user (queued offline sync, older app versions) are allowed so retries
 * never get stuck; the app always sends the signed-in user. Not a security boundary: the local
 * backend has no login of its own. Returns true when the request was refused.
 */
export function refuseWithoutStockAdjust(req: Request, res: Response): boolean {
  return refuseWithoutPermission(req, res, 'stock_adjust', 'Stock Corrections');
}

/** Same rule as refuseWithoutStockAdjust, for any permission key. */
export function refuseWithoutPermission(req: Request, res: Response, key: string, label: string): boolean {
  const user = requestUser(req);
  if (!user) return false;
  if (user.role === 'admin' || user.permissions.includes(key)) return false;
  res.status(403).json({ error: `${user.name || 'This user'} does not have the "${label}" permission.`, code: 'FORBIDDEN' });
  return true;
}

/** Digits of a phone number in local form (03001234567), so +92 / 0 / spaces all compare equal. */
export function normalizePhone(v: unknown): string {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('0092')) d = d.slice(4);
  else if (d.startsWith('92') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith('3')) d = '0' + d;
  return d;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

const DEFAULT_OPENING_FLOAT = 5000;

/**
 * Today's cash drawer, created on first use. Every cash movement (sale refunds, supplier cash,
 * khata cash collected, expenses) is posted to the drawer of the day it happened, so a drawer
 * left open overnight never collects the next day's cash. A new day opens with the cash the
 * last drawer was closed with.
 */
export async function todaysDrawer(tx: any) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const today = await tx.cashDrawer.findFirst({ where: { date: { gte: start } }, orderBy: { date: 'desc' } });
  if (today) return today;
  const last = await tx.cashDrawer.findFirst({ where: { date: { lt: start } }, orderBy: { date: 'desc' } });
  const carried = last && last.status === 'closed' && Number(last.closingCash) >= 0 ? Number(last.closingCash) : DEFAULT_OPENING_FLOAT;
  return tx.cashDrawer.create({
    data: { openingFloat: carried, cashSales: 0, cashIn: 0, cashOut: 0, status: 'open' },
  });
}

/** Cash taken at the counter on the drawer's day: cash bills plus the cash part of split bills. */
export async function cashSalesForDay(tx: any, day: Date): Promise<number> {
  const start = new Date(day);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const orders = await tx.order.findMany({
    where: { createdAt: { gte: start, lt: end }, stage: { in: ['paid', 'refunded'] } },
    select: { totalAmount: true, paymentMode: true, splitPayments: true },
  });
  let cash = 0;
  for (const o of orders) {
    const mode = String(o.paymentMode || 'cash').toLowerCase();
    if (mode === 'cash') cash += Number(o.totalAmount || 0);
    else if (mode === 'split' && o.splitPayments) {
      try {
        const split = typeof o.splitPayments === 'string' ? JSON.parse(o.splitPayments) : o.splitPayments;
        cash += Number(split?.cash || 0);
      } catch {
        /* unreadable split: no cash counted */
      }
    }
  }
  return round2(cash);
}

const toOptionalStr = (v: unknown): string | null => (v === undefined || v === null || v === '' ? null : String(v));

export function saleMovementId(orderId: string, lineIndex: number): string {
  return `sale_${orderId}_${lineIndex}`;
}

/**
 * Apply a stock delta to the variant whose label matches, inside a product's
 * JSON-encoded variants column. Returns the new JSON string, or null when there
 * is nothing to change (no label, no parsable variants, or the variant has no stock tracking).
 */
export function adjustVariantStockJson(variantsRaw: unknown, variantLabel: unknown, delta: number): string | null {
  if (!variantLabel || variantsRaw === null || variantsRaw === undefined) return null;
  try {
    let vars: any = typeof variantsRaw === 'string' ? JSON.parse(variantsRaw) : variantsRaw;
    if (typeof vars === 'string') vars = JSON.parse(vars);
    if (!Array.isArray(vars)) return null;
    const label = String(variantLabel).trim().toLowerCase();
    let changed = false;
    const next = vars.map((v: any) => {
      if (!changed && v && String(v.label || '').trim().toLowerCase() === label && v.stock !== undefined && v.stock !== null) {
        changed = true;
        return { ...v, stock: Math.max(0, Number(v.stock || 0) + delta) };
      }
      return v;
    });
    return changed ? JSON.stringify(next) : null;
  } catch {
    return null;
  }
}

export interface RecipeLine {
  ingredientId: string;
  ingredientName?: string;
  quantity: number; // ingredient stock units consumed per 1 unit of the menu item sold
  variantLabel?: string; // only for this size/variant; omitted = every variant
}

/** Parse a product's recipe column (JSON string or array) into clean lines. */
export function parseRecipe(raw: unknown): RecipeLine[] {
  let value: any = raw;
  try {
    if (typeof value === 'string') value = value.trim() ? JSON.parse(value) : [];
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((r: any) => r && r.ingredientId && Number(r.quantity) > 0)
    .map((r: any) => ({
      ingredientId: String(r.ingredientId),
      ingredientName: r.ingredientName ? String(r.ingredientName) : undefined,
      quantity: Number(r.quantity),
      variantLabel: r.variantLabel ? String(r.variantLabel) : undefined,
    }));
}

/**
 * Recipe lines that apply to a sold variant: lines for that exact variant when any exist,
 * otherwise the lines that apply to every variant.
 */
export function recipeLinesFor(recipe: RecipeLine[], variantLabel?: string | null): RecipeLine[] {
  const label = (variantLabel || '').trim().toLowerCase();
  const generic = recipe.filter((r) => !r.variantLabel);
  if (!label) return generic;
  const specific = recipe.filter((r) => (r.variantLabel || '').trim().toLowerCase() === label);
  return specific.length > 0 ? specific : generic;
}

/** Deterministic id for the ingredient movement of a sale line (client writes the same id offline). */
export function recipeMovementId(orderId: string, lineIndex: number, ingredientIndex: number): string {
  return `sale_${orderId}_${lineIndex}_r${ingredientIndex}`;
}

/**
 * Deduct a sold menu item's recipe ingredients and log each as a 'Recipe Usage' out movement,
 * inside the sale's transaction. Returns the ingredient ids whose stock changed.
 */
async function consumeRecipeIngredients(tx: any, order: any, lineIndex: number, line: any, product: any, by?: string | null): Promise<string[]> {
  const lines = recipeLinesFor(parseRecipe(product.recipe), line.variantLabel);
  const touched: string[] = [];
  if (lines.length === 0) return touched;
  const soldQty = baseQuantity(line, product);

  for (let k = 0; k < lines.length; k++) {
    const r = lines[k];
    const used = round3(r.quantity * soldQty);
    if (used <= 0) continue;
    {
        const ingredient = await tx.product.findUnique({ where: { id: r.ingredientId } });
        if (!ingredient || ingredient.openingStock === null || ingredient.openingStock === undefined) continue;
        const id = recipeMovementId(order.id, lineIndex, k);
        if (await tx.stockMovement.findUnique({ where: { id } })) continue;
        await tx.stockMovement.create({
          data: {
            id,
            module: order.module || ingredient.module || 'fastfood',
            productId: ingredient.id,
            productName: ingredient.name,
            type: 'out',
            quantity: used,
            unitCost: ingredient.costPrice ?? null,
            reason: 'Recipe Usage',
            createdBy: by || 'POS',
            note: `Sale Order #${order.id}: ${soldQty} × ${product.name}${line.variantLabel ? ` (${line.variantLabel})` : ''}`,
            date: order.createdAt || new Date(),
          },
        });
        await tx.product.update({
          where: { id: ingredient.id },
          data: { openingStock: Math.max(0, round3((ingredient.openingStock || 0) - used)), updatedAt: new Date() },
        });
        await consumeFefo(tx, ingredient.id, used, id);
        await syncProductNearestBatch(tx, ingredient.id);
        touched.push(ingredient.id);
    }
  }
  return touched;
}

/**
 * Order fields the database accepts. The POS sends extra client-only fields (synced flags,
 * cashier info…); passing those straight to Prisma made every order with a payment mode fail,
 * so orders never reached the backend and its stock was never reduced.
 */
export function sanitizeOrder(raw: any, opts: { forUpdate?: boolean } = {}) {
  const out: any = {};
  if (!raw || typeof raw !== 'object') return out;
  if (!opts.forUpdate && raw.id) out.id = String(raw.id);
  for (const k of ['module', 'customerName', 'customerId', 'customerPhone', 'orderType', 'stage', 'paymentMode', 'syncStatus']) {
    if (raw[k] !== undefined) out[k] = raw[k] === null ? null : String(raw[k]);
  }
  for (const k of ['discountPercent', 'totalAmount', 'refundedAmount']) {
    if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') out[k] = Number(raw[k]) || 0;
  }
  if (raw.splitPayments !== undefined) {
    out.splitPayments =
      raw.splitPayments === null ? null : typeof raw.splitPayments === 'string' ? raw.splitPayments : JSON.stringify(raw.splitPayments);
  }
  if (raw.createdAt && !opts.forUpdate) {
    const d = new Date(raw.createdAt);
    if (!Number.isNaN(d.getTime())) out.createdAt = d;
  }
  return out;
}

/** Order as returned to the app: split payments parsed back into an object. */
function presentOrder(o: any) {
  if (!o || typeof o.splitPayments !== 'string') return o;
  try {
    return { ...o, splitPayments: JSON.parse(o.splitPayments) };
  } catch {
    return o;
  }
}

export function sanitizeProduct(raw: any) {
  if (!raw || typeof raw !== 'object') return {};
  const allowed = [
    'id', 'module', 'name', 'description', 'costPrice', 'price',
    'category', 'skuCode', 'rackLocation', 'unit', 'minThreshold',
    'openingStock', 'prepTime', 'displayOrder', 'tags', 'allergens',
    'isAvailable', 'imageBase64', 'imageUrl', 'variants', 'batchNumber', 'expiryDate', 'recipe',
    'itemRole', 'barcode', 'primaryUnit', 'secondaryUnit', 'conversionRate', 'secondaryPrice',
    'genericName', 'packUnits'
  ];
  const out: any = {};
  for (const k of allowed) {
    if (raw[k] !== undefined) {
      if (k === 'price' || k === 'costPrice' || k === 'conversionRate' || k === 'secondaryPrice') {
        out[k] = raw[k] === null || raw[k] === '' ? null : Number(raw[k]);
      } else if (k === 'openingStock') {
        // Decimal stock is allowed (KG, L, meters)
        out[k] = raw[k] === null || raw[k] === '' || raw[k] === undefined ? null : round3(Number(raw[k]));
      } else if (k === 'minThreshold') {
        // Low-stock alert limit: decimals allowed, empty = use the store default
        out[k] = raw[k] === null || raw[k] === '' || raw[k] === undefined ? null : Math.max(0, round3(Number(raw[k])));
      } else if (k === 'prepTime' || k === 'displayOrder') {
        out[k] = raw[k] === null || raw[k] === '' || raw[k] === undefined ? null : Math.round(Number(raw[k]));
      } else if (k === 'variants') {
        out[k] = Array.isArray(raw[k]) ? JSON.stringify(raw[k]) : typeof raw[k] === 'string' ? raw[k] : null;
      } else if (k === 'packUnits') {
        // Pack levels (Carton / Box / Strip …): stored cleaned; the largest also fills the
        // single wholesale-unit fields so older code paths see a matching conversion.
        const packs = raw[k] === null || raw[k] === '' ? [] : parsePackUnits(raw[k]);
        out[k] = packs.length ? JSON.stringify(packs) : null;
        const legacy = legacyConversionOf(packs);
        if (legacy) {
          out.primaryUnit = legacy.primaryUnit;
          out.conversionRate = legacy.conversionRate;
        }
      } else if (k === 'recipe') {
        out[k] = Array.isArray(raw[k]) ? JSON.stringify(raw[k]) : typeof raw[k] === 'string' ? raw[k] : null;
      } else if (k === 'tags' || k === 'allergens') {
        out[k] = Array.isArray(raw[k]) ? JSON.stringify(raw[k]) : typeof raw[k] === 'string' ? raw[k] : null;
      } else if (k === 'isAvailable') {
        out[k] = Boolean(raw[k]);
      } else {
        out[k] = raw[k];
      }
    }
  }

  // An image URL this backend served (http://host/images/products/x.png) is stored as its relative path
  if (typeof out.imageUrl === 'string') {
    const served = out.imageUrl.match(/^https?:\/\/[^/]+\/(images\/products\/[^?#]+)/i);
    if (served) out.imageUrl = served[1];
  }
  if (typeof out.imageBase64 === 'string' && /^https?:\/\//i.test(out.imageBase64)) delete out.imageBase64;

  // If image is given as base64, save to disk under userData/images/products and store clean relative path
  const prodId = out.id || `prod_${Date.now()}`;
  if (out.imageUrl && typeof out.imageUrl === 'string' && out.imageUrl.startsWith('data:image/')) {
    const savedPath = saveBase64Image(out.imageUrl, prodId);
    if (savedPath) out.imageUrl = savedPath;
  } else if (out.imageBase64 && typeof out.imageBase64 === 'string' && out.imageBase64.startsWith('data:image/')) {
    const savedPath = saveBase64Image(out.imageBase64, prodId);
    if (savedPath) {
      if (!out.imageUrl || String(out.imageUrl).startsWith('data:')) out.imageUrl = savedPath;
      // The file is the copy; the database does not keep the base64 as well
      out.imageBase64 = null;
    }
  }
  if (out.imageUrl && typeof out.imageUrl === 'string' && out.imageUrl.startsWith('images/') && out.imageBase64 && String(out.imageBase64).startsWith('data:')) {
    out.imageBase64 = null;
  }

  return out;
}

export function sanitizeCategory(raw: any) {
  if (!raw || typeof raw !== 'object') return {};
  const allowed = ['id', 'module', 'name', 'color', 'icon', 'displayOrder', 'profile', 'suggestedUnits', 'suggestedSizes'];
  const out: any = {};
  for (const k of allowed) {
    if (raw[k] === undefined) continue;
    if (k === 'displayOrder') {
      out[k] = raw[k] === null || raw[k] === '' ? 0 : Math.round(Number(raw[k])) || 0;
    } else if (k === 'profile') {
      out[k] = raw[k] === null || raw[k] === '' ? null : String(raw[k]).slice(0, 40);
    } else if (k === 'color' || k === 'icon') {
      out[k] = raw[k] === null ? null : String(raw[k]).slice(0, 40);
    } else if (k === 'suggestedUnits' || k === 'suggestedSizes') {
      out[k] = Array.isArray(raw[k]) ? JSON.stringify(raw[k]) : typeof raw[k] === 'string' ? raw[k] : null;
    } else {
      out[k] = raw[k];
    }
  }
  return out;
}

function decodeCategory(c: any) {
  if (!c || typeof c !== 'object') return c;
  const parseArr = (v: unknown): string[] | undefined => {
    if (Array.isArray(v)) return v.map(String);
    if (typeof v === 'string' && v.trim()) {
      try {
        const parsed = JSON.parse(v);
        if (Array.isArray(parsed)) return parsed.map(String);
      } catch {}
    }
    return undefined;
  };
  return {
    ...c,
    suggestedUnits: parseArr(c.suggestedUnits),
    suggestedSizes: parseArr(c.suggestedSizes),
  };
}

export function registerRoutes(app: Express): void {
  const db = new Proxy({} as any, {
    get(_target, prop) {
      return (getPrisma() as any)[prop];
    },
  });

  // ── Products ──
  /**
   * Barcodes and SKUs identify one item: a scan must never match two products.
   * Archived items do not count.
   */
  /** File an item under the existing category whose name matches apart from case / spaces. */
  async function normaliseProductCategory(tx: any, data: any) {
    if (!data.category) return;
    const wanted = String(data.category).trim().toLowerCase();
    const cats = await tx.category.findMany({ where: data.module ? { module: data.module } : {} });
    const match = cats.find((c: any) => String(c.name).trim().toLowerCase() === wanted);
    if (match) data.category = match.name;
  }

  async function assertUniqueProductCodes(tx: any, id: string, data: any) {
    await normaliseProductCategory(tx, data);
    for (const field of ['barcode', 'skuCode'] as const) {
      const code = String(data[field] || '').trim();
      if (!code) continue;
      const clash = await tx.product.findFirst({ where: { [field]: code, id: { not: id }, archivedAt: null } });
      if (clash) {
        throw Object.assign(new Error(`${field === 'barcode' ? 'Barcode' : 'SKU'} ${code} is already used by "${clash.name}".`), { status: 409 });
      }
    }
  }

  /**
   * Edit an item's details. Stock is never written here: it changes only through stock entries
   * (receive, stock out, count, sales), so the ledger always explains it. Size stock in the
   * variants is kept too; a newly added size starts at 0.
   */
  async function updateProductKeepingStock(tx: any, existing: any, data: any, costOverride = false) {
    const { openingStock: _ignored, ...rest } = data;
    // The average cost is kept by receipts; a stale copy of the item must not overwrite it
    if (!costOverride) delete rest.costPrice;
    if (rest.variants !== undefined) rest.variants = keepVariantStock(existing.variants, rest.variants);
    return tx.product.update({ where: { id: existing.id }, data: { ...rest, updatedAt: new Date() } });
  }

  function keepVariantStock(prevRaw: unknown, nextRaw: unknown): string | null {
    const parse = (v: unknown) => {
      if (Array.isArray(v)) return v;
      try {
        const a = typeof v === 'string' ? JSON.parse(v) : null;
        return Array.isArray(a) ? a : null;
      } catch {
        return null;
      }
    };
    const next = parse(nextRaw);
    if (!next) return (nextRaw as string) ?? null;
    const prev = parse(prevRaw) || [];
    const merged = next.map((v: any) => {
      const before = prev.find((p: any) => (v.id && p.id === v.id) || (v.label && p.label === v.label));
      if (v.stock === undefined && (!before || before.stock === undefined)) return v;
      return { ...v, stock: before && before.stock !== undefined ? before.stock : 0 };
    });
    return JSON.stringify(merged);
  }

  app.get('/api/products', async (req: Request, res: Response) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const module = req.query.module as string | undefined;
      const includeArchived = req.query.includeArchived === '1';
      const where = { ...(module ? { module } : {}), ...(includeArchived ? {} : { archivedAt: null }) };
      const products = await db.product.findMany({
        where,
        orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
      });
      // One-time move of pictures stored only as base64 in the database into image files
      for (const p of products as any[]) {
        if (typeof p.imageBase64 === 'string' && p.imageBase64.startsWith('data:image/') && !(p.imageUrl && String(p.imageUrl).startsWith('images/'))) {
          const saved = saveBase64Image(p.imageBase64, p.id);
          if (saved) {
            await db.product.update({ where: { id: p.id }, data: { imageUrl: saved, imageBase64: null } }).catch(() => undefined);
            p.imageUrl = saved;
            p.imageBase64 = null;
          }
        }
      }
      const parsed = products.map((p: any) => {
        let v = p.variants;
        if (typeof v === 'string') {
          try {
            v = JSON.parse(v);
          } catch {
            /* ignore */
          }
        }
        // Images are files served from /images: the list carries their URL, not the picture itself
        let imageUrl = p.imageUrl;
        let imageBase64 = p.imageBase64;
        if (imageUrl && imageUrl.startsWith('images/') && existsSync(resolveImagePath(imageUrl))) {
          imageUrl = `${origin}/${imageUrl}`;
          imageBase64 = undefined;
        }
        return { ...p, imageUrl, imageBase64, variants: v };
      });
      res.json(parsed);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/products', async (req: Request, res: Response) => {
    try {
      const safeData = sanitizeProduct(req.body);
      const id = safeData.id || `prod_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const by = requestUser(req)?.name || null;
      const costOverride = (req.body || {}).costOverride === true;
      if (costOverride && refuseWithoutPermission(req, res, 'stock_adjust', "Stock Corrections (needed to change an item's average cost)")) return;
      const product = await db.$transaction(async (tx: any) => {
        await assertUniqueProductCodes(tx, id, safeData);
        const existing = await tx.product.findUnique({ where: { id } });
        if (existing) return updateProductKeepingStock(tx, existing, safeData, costOverride);
        // A new item's opening stock is a ledger entry ("Opening Stock") with its cost and batch,
        // so the ledger, valuation and FEFO batches start complete
        const opening = safeData.openingStock === null || safeData.openingStock === undefined ? null : Math.max(0, Number(safeData.openingStock) || 0);
        if (opening && opening > 0 && !(Number(safeData.costPrice) > 0)) {
          throw Object.assign(new Error('Enter the purchase cost for the opening stock (it is valued at cost).'), { status: 400 });
        }
        await tx.product.create({ data: { ...safeData, id, openingStock: opening === null ? null : 0, updatedAt: new Date() } });
        if (opening && opening > 0) {
          await createMovementTx(tx, {
            id: `open_${id}`,
            type: 'in',
            module: safeData.module || 'minimart',
            productId: id,
            productName: safeData.name,
            quantity: opening,
            unitCost: Number(safeData.costPrice) > 0 ? Number(safeData.costPrice) : null,
            reason: 'Opening Stock',
            note: 'Stock entered when the item was created',
            batchNumber: safeData.batchNumber || null,
            expiryDate: safeData.expiryDate || null,
            createdBy: by,
          });
        }
        return tx.product.findUnique({ where: { id } });
      });
      let parsedVariants = product.variants;
      if (typeof parsedVariants === 'string') {
        try { parsedVariants = JSON.parse(parsedVariants); } catch {}
      }
      await evaluateStockAlerts(db, [product.id]).catch((e: any) => console.warn('[StockAlert]', e));
      res.json({ ...product, variants: parsedVariants });
    } catch (err: any) {
      console.error('[API POST /api/products] Error:', err.message);
      res.status(err?.status || 500).json({ error: err.message });
    }
  });

  app.put('/api/products/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const safeData = sanitizeProduct(req.body);
      delete safeData.id;
      const costOverride = (req.body || {}).costOverride === true;
      if (costOverride && refuseWithoutPermission(req, res, 'stock_adjust', "Stock Corrections (needed to change an item's average cost)")) return;
      const product = await db.$transaction(async (tx: any) => {
        const existing = await tx.product.findUnique({ where: { id } });
        if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });
        await assertUniqueProductCodes(tx, id, safeData);
        return updateProductKeepingStock(tx, existing, safeData, costOverride);
      });
      let parsedVariants = product.variants;
      if (typeof parsedVariants === 'string') {
        try { parsedVariants = JSON.parse(parsedVariants); } catch {}
      }
      res.json({ ...product, variants: parsedVariants });
    } catch (err: any) {
      console.error('[API PUT /api/products] Error:', err.message);
      res.status(err?.status || 500).json({ error: err.message });
    }
  });

  app.delete('/api/products/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const product = await db.product.findUnique({ where: { id } });
      if (!product) return res.json({ ok: true });
      if (Number(product.openingStock) > 0) {
        return res.status(409).json({
          error: `${product.name} still has ${product.openingStock} ${product.unit || 'units'} in stock. Write it off or return it (Stock Out) before removing the item.`,
        });
      }
      const history =
        (await db.stockMovement.count({ where: { productId: id } })) +
        (await db.orderItem.count({ where: { productId: id } })) +
        (await db.stockBatch.count({ where: { productId: id } }));
      if (history > 0) {
        // Sales, ledger and batches stay linked; the item is just hidden from lists and the POS
        await db.product.update({ where: { id }, data: { archivedAt: new Date(), isAvailable: false } });
        return res.json({ ok: true, archived: true });
      }
      await db.product.delete({ where: { id } });
      res.json({ ok: true, archived: false });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Predefined Default Business Categories Registry ──
  const DEFAULT_BUSINESS_CATEGORIES = [
    // footwear
    { name: 'Formal Shoes', profile: 'footwear', module: 'minimart' },
    { name: 'Sneakers & Joggers', profile: 'footwear', module: 'minimart' },
    { name: 'Slippers & Chappal', profile: 'footwear', module: 'minimart' },
    { name: 'Sandals & Peshawari', profile: 'footwear', module: 'minimart' },
    { name: 'Boots & High Tops', profile: 'footwear', module: 'minimart' },
    { name: 'Kids Footwear', profile: 'footwear', module: 'minimart' },

    // apparel
    { name: 'Gents Kurta & Shalwar Kameez', profile: 'apparel', module: 'minimart' },
    { name: 'Casual Shirts & Polos', profile: 'apparel', module: 'minimart' },
    { name: 'Trousers, Jeans & Pants', profile: 'apparel', module: 'minimart' },
    { name: 'Ladies Unstitched Suits', profile: 'apparel', module: 'minimart' },
    { name: 'Ladies Ready-to-Wear (Pret)', profile: 'apparel', module: 'minimart' },
    { name: 'Kids Wear', profile: 'apparel', module: 'minimart' },
    { name: 'Jackets & Winter Wear', profile: 'apparel', module: 'minimart' },

    // grocery
    { name: 'Beverages & Cold Drinks', profile: 'grocery', module: 'minimart' },
    { name: 'Snacks, Chips & Biscuits', profile: 'grocery', module: 'minimart' },
    { name: 'Dairy, Milk & Eggs', profile: 'grocery', module: 'minimart' },
    { name: 'Staples, Rice, Flour & Daal', profile: 'grocery', module: 'minimart' },
    { name: 'Cooking Oil & Banaspati Ghee', profile: 'grocery', module: 'minimart' },
    { name: 'Household & Cleaning', profile: 'grocery', module: 'minimart' },
    { name: 'Spices & Condiments', profile: 'grocery', module: 'minimart' },

    // cosmetics
    { name: 'Lipsticks & Lip Gloss', profile: 'cosmetics', module: 'minimart' },
    { name: 'Foundations & Face Powders', profile: 'cosmetics', module: 'minimart' },
    { name: 'Skin Care, Creams & Serums', profile: 'cosmetics', module: 'minimart' },
    { name: 'Eye Makeup & Mascara', profile: 'cosmetics', module: 'minimart' },
    { name: 'Perfumes & Body Mists', profile: 'cosmetics', module: 'minimart' },
    { name: 'Hair Care & Shampoos', profile: 'cosmetics', module: 'minimart' },
    { name: 'Nail Polishes & Nail Care', profile: 'cosmetics', module: 'minimart' },

    // pharmacy
    { name: 'Tablets & Capsules', profile: 'pharmacy', module: 'minimart' },
    { name: 'Syrups & Suspensions', profile: 'pharmacy', module: 'minimart' },
    { name: 'Injections & Infusions', profile: 'pharmacy', module: 'minimart' },
    { name: 'Ointments & Topical Drops', profile: 'pharmacy', module: 'minimart' },
    { name: 'Medical Devices & Surgicals', profile: 'pharmacy', module: 'minimart' },
    { name: 'Baby Food & Diapers', profile: 'pharmacy', module: 'minimart' },

    // electronics
    { name: 'Smartphones & Handsets', profile: 'electronics', module: 'minimart' },
    { name: 'Chargers, Adapters & Cables', profile: 'electronics', module: 'minimart' },
    { name: 'Wireless Earbuds & Audio', profile: 'electronics', module: 'minimart' },
    { name: 'Screen Protectors & Glass', profile: 'electronics', module: 'minimart' },
    { name: 'Mobile Covers & Pouches', profile: 'electronics', module: 'minimart' },
    { name: 'Power Banks & Batteries', profile: 'electronics', module: 'minimart' },

    // bakery
    { name: 'Traditional Sweets & Mithai', profile: 'bakery', module: 'minimart' },
    { name: 'Cakes, Pastries & Desserts', profile: 'bakery', module: 'minimart' },
    { name: 'Bakery Biscuits & Cookies', profile: 'bakery', module: 'minimart' },
    { name: 'Fresh Breads, Rusk & Buns', profile: 'bakery', module: 'minimart' },
    { name: 'Savories, Samosa & Nimko', profile: 'bakery', module: 'minimart' },

    // food
    { name: 'Burgers & Sandwiches', profile: 'food', module: 'fastfood' },
    { name: 'Pizzas & Calzones', profile: 'food', module: 'fastfood' },
    { name: 'Crispy Broast & Wings', profile: 'food', module: 'fastfood' },
    { name: 'Karahi, Handi & Gravies', profile: 'food', module: 'fastfood' },
    { name: 'BBQ, Tikka & Kebabs', profile: 'food', module: 'fastfood' },
    { name: 'Cold Beverages & Shakes', profile: 'food', module: 'fastfood' },
    { name: 'Family Deals & Combos', profile: 'food', module: 'fastfood' },

    // hardware
    { name: 'Paints, Distemper & Coatings', profile: 'hardware', module: 'minimart' },
    { name: 'Sanitary Fittings & Bathroom Pipes', profile: 'hardware', module: 'minimart' },
    { name: 'Fasteners, Screws & Nails', profile: 'hardware', module: 'minimart' },
    { name: 'Hand Tools & Power Equipment', profile: 'hardware', module: 'minimart' },
    { name: 'Locks, Handles & Security', profile: 'hardware', module: 'minimart' },

    // electric
    { name: 'Electrical Cables & Flexible Wires', profile: 'electric', module: 'minimart' },
    { name: 'Switches, Sockets & Face Plates', profile: 'electric', module: 'minimart' },
    { name: 'LED Lights, Bulbs & Panels', profile: 'electric', module: 'minimart' },
    { name: 'Circuit Breakers & DB Distribution Boxes', profile: 'electric', module: 'minimart' },
    { name: 'PVC Conduit Pipes & Fittings', profile: 'electric', module: 'minimart' },
    { name: 'Ceiling & Exhaust Fans', profile: 'electric', module: 'minimart' },
    { name: 'Extension Boards & Power Strips', profile: 'electric', module: 'minimart' },

    // standard
    { name: 'General Items', profile: 'standard', module: 'minimart' },
    { name: 'Packaged Goods', profile: 'standard', module: 'minimart' },
  ];

  app.get('/api/categories/default-templates', (req: Request, res: Response) => {
    try {
      const profile = req.query.profile as string | undefined;
      const module = req.query.module as string | undefined;
      let list = DEFAULT_BUSINESS_CATEGORIES;
      if (profile) list = list.filter((c) => c.profile === profile);
      if (module) list = list.filter((c) => !c.module || c.module === module);
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  const BUSINESS_PROFILES_MAP: Record<string, any> = {
    footwear: {
      id: 'footwear',
      name: 'Footwear & Shoes Store',
      iconName: 'Footprints',
      module: 'minimart',
      description: 'Specialized for shoe shops with sizes 38 - 45, colors, pairs and article codes',
      suggestedUnits: ['PAIR', 'PCS', 'BOX', 'PACK', 'DOZEN', 'SET'],
      suggestedSizes: ['38', '39', '40', '41', '42', '43', '44', '45'],
      defaultCategories: [
        { name: 'Formal Shoes', profile: 'footwear' },
        { name: 'Sneakers & Joggers', profile: 'footwear' },
        { name: 'Slippers & Chappal', profile: 'footwear' },
        { name: 'Sandals & Peshawari', profile: 'footwear' },
        { name: 'Boots & High Tops', profile: 'footwear' },
        { name: 'Kids Footwear', profile: 'footwear' },
      ],
      features: { hasColorShades: true },
    },
    apparel: {
      id: 'apparel',
      name: 'Garments, Clothing & Boutique',
      iconName: 'Shirt',
      module: 'minimart',
      description: 'Standard apparel sizes (XS to 3XL) and unstitched fabric / meter measurements',
      suggestedUnits: ['PCS', 'SUIT', 'METER', 'GAZ', 'THAN', 'SET', 'PACK', 'DOZEN', 'PAIR', 'BOX'],
      suggestedSizes: ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'],
      defaultCategories: [
        { name: 'Gents Kurta & Shalwar Kameez', profile: 'apparel' },
        { name: 'Casual Shirts & Polos', profile: 'apparel' },
        { name: 'Trousers, Jeans & Pants', profile: 'apparel' },
        { name: 'Ladies Unstitched Suits', profile: 'apparel' },
        { name: 'Ladies Ready-to-Wear (Pret)', profile: 'apparel' },
        { name: 'Kids Wear', profile: 'apparel' },
        { name: 'Jackets & Winter Wear', profile: 'apparel' },
      ],
      features: { hasColorShades: true },
    },
    grocery: {
      id: 'grocery',
      name: 'Grocery, Supermarket & Mini Mart',
      iconName: 'ShoppingBag',
      module: 'minimart',
      description: 'Barcode scanning POS with weighed loose grains (KG/Grams) and FMCG items',
      suggestedUnits: ['KG', 'GRAM', 'LITER', 'ML', 'PCS', 'PACK', 'BOX', 'CARTON', 'BAG', 'DOZEN', 'BOTTLE', 'JAR', 'TIN', 'SACHET', 'TRAY', 'BUNDLE'],
      suggestedSizes: ['250g', '500g', '1 KG', '5 KG'],
      defaultCategories: [
        { name: 'Beverages & Cold Drinks', profile: 'grocery' },
        { name: 'Snacks, Chips & Biscuits', profile: 'grocery' },
        { name: 'Dairy, Milk & Eggs', profile: 'grocery' },
        { name: 'Staples, Rice, Flour & Daal', profile: 'grocery' },
        { name: 'Cooking Oil & Banaspati Ghee', profile: 'grocery' },
        { name: 'Household & Cleaning', profile: 'grocery' },
        { name: 'Spices & Condiments', profile: 'grocery' },
      ],
      features: { hasWeighingScale: true },
    },
    cosmetics: {
      id: 'cosmetics',
      name: 'Cosmetics & Beauty Store',
      iconName: 'Palette',
      module: 'minimart',
      description: 'Beauty products with shade color numbers (#01, #08) and bottle volume sizes',
      suggestedUnits: ['PCS', 'PACK', 'BOTTLE', 'SET', 'KIT', 'TUBE', 'JAR', 'BOX', 'DOZEN', 'ML', 'Gram', 'STRIP'],
      suggestedSizes: ['#01 Red', '#08 Nude', '#14 Maroon', '#22 Gold', '50ml', '100ml', '250ml'],
      defaultCategories: [
        { name: 'Lipsticks & Lip Gloss', profile: 'cosmetics' },
        { name: 'Foundations & Face Powders', profile: 'cosmetics' },
        { name: 'Skin Care, Creams & Serums', profile: 'cosmetics' },
        { name: 'Eye Makeup & Mascara', profile: 'cosmetics' },
        { name: 'Perfumes & Body Mists', profile: 'cosmetics' },
        { name: 'Hair Care & Shampoos', profile: 'cosmetics' },
        { name: 'Nail Polishes & Nail Care', profile: 'cosmetics' },
      ],
      features: { hasColorShades: true, hasBatchExpiry: true },
    },
    pharmacy: {
      id: 'pharmacy',
      name: 'Pharmacy & Medical Store',
      iconName: 'Cross',
      module: 'minimart',
      description: 'Medicines with strip/box/tablet division, batch numbers and expiry tracking',
      suggestedUnits: ['STRIP', 'BOX', 'TABLET', 'CAPSULE', 'SYRUP', 'BOTTLE', 'TUBE', 'SACHET', 'VIAL', 'AMPOULE', 'PACK', 'ROLL', 'BAG', 'PCS'],
      suggestedSizes: ['Strip (10 Tablets)', 'Box (100 Tablets)', '60ml', '120ml'],
      defaultCategories: [
        { name: 'Tablets & Capsules', profile: 'pharmacy' },
        { name: 'Syrups & Suspensions', profile: 'pharmacy' },
        { name: 'Injections & Infusions', profile: 'pharmacy' },
        { name: 'Ointments & Topical Drops', profile: 'pharmacy' },
        { name: 'Medical Devices & Surgicals', profile: 'pharmacy' },
        { name: 'Baby Food & Diapers', profile: 'pharmacy' },
      ],
      features: { hasBatchExpiry: true },
    },
    electronics: {
      id: 'electronics',
      name: 'Mobile, Electronics & Accessories',
      iconName: 'Smartphone',
      module: 'minimart',
      description: 'Smartphones and electronics with unique IMEI/Serial numbers and warranty tracking',
      suggestedUnits: ['PCS', 'SET', 'BOX', 'PACK', 'PAIR', 'KIT', 'METER', 'ROLL'],
      suggestedSizes: ['64GB', '128GB', '256GB', '512GB'],
      defaultCategories: [
        { name: 'Smartphones & Handsets', profile: 'electronics' },
        { name: 'Chargers, Adapters & Cables', profile: 'electronics' },
        { name: 'Wireless Earbuds & Audio', profile: 'electronics' },
        { name: 'Screen Protectors & Glass', profile: 'electronics' },
        { name: 'Mobile Covers & Pouches', profile: 'electronics' },
        { name: 'Power Banks & Batteries', profile: 'electronics' },
      ],
      features: { hasImeiSerial: true },
    },
    bakery: {
      id: 'bakery',
      name: 'Bakery & Sweets / Confectionery',
      iconName: 'Cake',
      module: 'minimart',
      description: 'Fresh confectionery and traditional sweets sold by box / weight (250g, 500g, 1 KG)',
      suggestedUnits: ['KG', 'GRAM', 'POUND', 'DABBA', 'BOX', 'PCS', 'DOZEN', 'PACK', 'TRAY'],
      suggestedSizes: ['250g', '500g', '1 KG', '2 KG'],
      defaultCategories: [
        { name: 'Traditional Sweets & Mithai', profile: 'bakery' },
        { name: 'Cakes, Pastries & Desserts', profile: 'bakery' },
        { name: 'Bakery Biscuits & Cookies', profile: 'bakery' },
        { name: 'Fresh Breads, Rusk & Buns', profile: 'bakery' },
        { name: 'Savories, Samosa & Nimko', profile: 'bakery' },
      ],
      features: { hasWeighingScale: true },
    },
    food: {
      id: 'food',
      name: 'Fast Food, Cafe & Restaurant',
      iconName: 'Utensils',
      module: 'fastfood',
      description: 'Food and kitchen menu with KDS ticket dispatch, portion sizes and deal combos',
      suggestedUnits: ['PCS', 'SERVING', 'PORTION', 'PLATE', 'DEAL', 'PACK', 'CUP', 'GLASS', 'BOTTLE', 'CAN', 'KG', 'BOX'],
      suggestedSizes: ['Regular', 'Small', 'Medium', 'Large', 'Family', 'Half', 'Full'],
      defaultCategories: [
        { name: 'Burgers & Sandwiches', profile: 'food' },
        { name: 'Pizzas & Calzones', profile: 'food' },
        { name: 'Crispy Broast & Wings', profile: 'food' },
        { name: 'Karahi, Handi & Gravies', profile: 'food' },
        { name: 'BBQ, Tikka & Kebabs', profile: 'food' },
        { name: 'Cold Beverages & Shakes', profile: 'food' },
        { name: 'Family Deals & Combos', profile: 'food' },
      ],
      features: { hasKitchenKDS: true },
    },
    hardware: {
      id: 'hardware',
      name: 'Hardware, Sanitary & Paint Store',
      iconName: 'Wrench',
      module: 'minimart',
      description: 'Building materials, paints, plumbing, sanitary fittings, fasteners and tools',
      suggestedUnits: ['PCS', 'SET', 'FEET', 'LENGTH', 'RFT', 'INCH', 'ROLL', 'TUBE', 'PACK', 'BOX', 'BAG', 'DOZEN', 'PAIR', 'METER', 'KG', 'COIL', 'SHEET', 'GALLON', 'QUARTER', 'BALTI'],
      suggestedSizes: ['Quarter (1L)', 'Gallon (4L)', 'Balti (16L)', '0.5 KG', '1.0 KG', 'Half Inch', 'One Inch'],
      defaultCategories: [
        { name: 'Paints, Distemper & Coatings', profile: 'hardware' },
        { name: 'Sanitary Fittings & Bathroom Pipes', profile: 'hardware' },
        { name: 'Fasteners, Screws & Nails', profile: 'hardware' },
        { name: 'Hand Tools & Power Equipment', profile: 'hardware' },
        { name: 'Locks, Handles & Security', profile: 'hardware' },
      ],
      features: { hasPipeDecimals: true, hasWeighingScale: true },
    },
    electric: {
      id: 'electric',
      name: 'Electrical Store & Lighting',
      iconName: 'Zap',
      module: 'minimart',
      description: 'Electrical cables, switches, sockets, LED lights, breakers, conduits and appliances',
      suggestedUnits: ['COIL', 'METER', 'FEET', 'LENGTH', 'ROLL', 'PCS', 'SET', 'PACK', 'BOX', 'DOZEN', 'PAIR', 'GAZ'],
      suggestedSizes: ['1.5mm', '2.5mm', '7/29', '7/36', '7/44', '9W', '12W', '18W'],
      defaultCategories: [
        { name: 'Electrical Cables & Flexible Wires', profile: 'electric' },
        { name: 'Switches, Sockets & Face Plates', profile: 'electric' },
        { name: 'LED Lights, Bulbs & Panels', profile: 'electric' },
        { name: 'Circuit Breakers & DB Distribution Boxes', profile: 'electric' },
        { name: 'PVC Conduit Pipes & Fittings', profile: 'electric' },
        { name: 'Ceiling & Exhaust Fans', profile: 'electric' },
        { name: 'Extension Boards & Power Strips', profile: 'electric' },
      ],
      features: { hasPipeDecimals: true },
    },
  };

  app.get('/api/business-profiles', (_req: Request, res: Response) => {
    try {
      res.json(Object.values(BUSINESS_PROFILES_MAP));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/business-profiles/:id', (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const profile = BUSINESS_PROFILES_MAP[id] || null;
      if (!profile) {
        return res.status(404).json({ error: 'Business profile not found' });
      }
      res.json(profile);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Categories ──
  app.get('/api/categories', async (req: Request, res: Response) => {
    try {
      const module = req.query.module as string | undefined;
      const where = module ? { module } : {};
      const categories = await db.category.findMany({ where, orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }] });
      res.json(categories.map(decodeCategory));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/categories', async (req: Request, res: Response) => {
    try {
      const safeData = sanitizeCategory(req.body);
      if (safeData.name !== undefined) safeData.name = String(safeData.name).trim();
      const cat = await db.$transaction(async (tx: any) => {
        const existing = safeData.id ? await tx.category.findUnique({ where: { id: safeData.id } }) : null;
        const module = safeData.module || existing?.module || 'minimart';
        const name = safeData.name ?? existing?.name;
        if (!name) throw Object.assign(new Error('Category name is required.'), { status: 400 });
        // One category per name in a department (case and spaces ignored)
        const same = (await tx.category.findMany({ where: { module } })).find(
          (c: any) => c.id !== (existing?.id || safeData.id) && String(c.name).trim().toLowerCase() === String(name).toLowerCase()
        );
        if (same) throw Object.assign(new Error(`A category named "${same.name}" already exists.`), { status: 409 });
        if (!existing) return tx.category.create({ data: { ...safeData, module, name } });
        const updated = await tx.category.update({ where: { id: existing.id }, data: safeData });
        // Items are filed by category name: a rename moves them with it
        if (name !== existing.name) {
          await tx.product.updateMany({ where: { module: existing.module, category: existing.name }, data: { category: name } });
        }
        return updated;
      });
      res.json(decodeCategory(cat));
    } catch (err: any) {
      console.error('[API POST /api/categories] Error:', err.message);
      res.status(err?.status || 500).json({ error: err.message });
    }
  });

  // ── Pre-backup flush: Bulk upsert products & categories into SQLite ──
  app.post('/api/sync/flush-all', async (req: Request, res: Response) => {
    try {
      const { products = [], categories = [] } = req.body;
      let pCount = 0;
      let cCount = 0;

      for (const rawC of categories) {
        if (!rawC || !rawC.name) continue;
        const safeC = sanitizeCategory(rawC);
        const cId = String(safeC.id || `cat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
        try {
          await db.category.upsert({
            where: { id: cId },
            update: safeC,
            create: { ...safeC, id: cId },
          });
          cCount++;
        } catch (catErr: any) {
          console.warn('[flush-all] Category error:', catErr.message);
        }
      }

      for (const rawP of products) {
        if (!rawP || !rawP.name) continue;
        const safeP = sanitizeProduct(rawP);
        const pId = String(safeP.id || `prod_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
        try {
          // Only items the database lacks are added; existing items (and their stock) are never
          // overwritten from a till's cached copy
          await db.product.upsert({
            where: { id: pId },
            update: {},
            create: { ...safeP, id: pId, updatedAt: new Date() },
          });
          pCount++;
        } catch (prodErr: any) {
          console.warn('[flush-all] Product error:', prodErr.message);
        }
      }

      console.log(`[API /api/sync/flush-all] Flushed ${pCount} products, ${cCount} categories to SQLite`);
      res.json({ ok: true, syncedProducts: pCount, syncedCategories: cCount });
    } catch (err: any) {
      console.error('[API POST /api/sync/flush-all] Error:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // ── Bulk Import Catalog (JSON / CSV Export-Import) ──
  app.post('/api/products/bulk-import', async (req: Request, res: Response) => {
    try {
      const {
        products: rawProducts = [],
        categories: rawCategories = [],
        duplicateMode = 'skip',
        resetStock = true,
      } = req.body || {};

      if (!Array.isArray(rawProducts)) {
        return res.status(400).json({ error: 'products array is required' });
      }

      const by = requestUser(req)?.name || 'Bulk Import';

      const result = await db.$transaction(async (tx: any) => {
        // 1. Auto-create missing categories (from both explicit categories[] and product.category)
        const existingCats = await tx.category.findMany();
        const catSet = new Set(
          existingCats.map((c: any) => `${String(c.module || 'minimart')}::${String(c.name || '').trim().toLowerCase()}`)
        );
        let categoriesCreated = 0;

        const ensureCategory = async (name: string, module: string, extra?: any) => {
          const cleanName = String(name || '').trim();
          if (!cleanName) return;
          const cleanMod = module === 'fastfood' ? 'fastfood' : 'minimart';
          const key = `${cleanMod}::${cleanName.toLowerCase()}`;
          if (catSet.has(key)) return;
          catSet.add(key);
          const safeCat = sanitizeCategory({
            name: cleanName,
            module: cleanMod,
            color: extra?.color || '#E51937',
            icon: extra?.icon || 'Tag',
            displayOrder: extra?.displayOrder ?? 0,
            profile: extra?.profile || null,
          });
          const catId = `cat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          await tx.category.create({ data: { ...safeCat, id: catId } });
          categoriesCreated++;
        };

        for (const c of Array.isArray(rawCategories) ? rawCategories : []) {
          if (c && c.name) await ensureCategory(c.name, c.module || 'minimart', c);
        }

        // 2. Build duplicate lookup maps from active products
        const existingProducts = await tx.product.findMany({ where: { archivedAt: null } });
        const bySku = new Map<string, any>();
        const byBarcode = new Map<string, any>();
        const byNameMod = new Map<string, any>();

        for (const ep of existingProducts) {
          if (ep.skuCode) bySku.set(String(ep.skuCode).trim().toLowerCase(), ep);
          if (ep.barcode) byBarcode.set(String(ep.barcode).trim().toLowerCase(), ep);
          if (ep.name) byNameMod.set(`${ep.module || 'minimart'}::${String(ep.name).trim().toLowerCase()}`, ep);
        }

        let created = 0;
        let updated = 0;
        let skipped = 0;
        const errors: string[] = [];

        for (let idx = 0; idx < rawProducts.length; idx++) {
          const rawP = rawProducts[idx];
          if (!rawP || !String(rawP.name || '').trim()) {
            skipped++;
            continue;
          }

          const cleanMod = rawP.module === 'fastfood' ? 'fastfood' : 'minimart';
          if (rawP.category) {
            await ensureCategory(rawP.category, cleanMod);
          }

          const safeData = sanitizeProduct({
            ...rawP,
            module: cleanMod,
            name: String(rawP.name).trim(),
            price: Number(rawP.price) || 0,
          });

          // Handle resetStock option (recommended when cloning catalog to a new client)
          if (resetStock) {
            safeData.openingStock = safeData.openingStock === null ? null : 0;
            safeData.batchNumber = null;
            safeData.expiryDate = null;
            if (safeData.variants) {
              try {
                const parsedVars = typeof safeData.variants === 'string' ? JSON.parse(safeData.variants) : safeData.variants;
                if (Array.isArray(parsedVars)) {
                  safeData.variants = JSON.stringify(
                    parsedVars.map((v: any) => ({
                      ...v,
                      stock: v.stock === null || v.stock === undefined ? v.stock : 0,
                    }))
                  );
                }
              } catch {}
            }
          }

          const skuKey = safeData.skuCode ? String(safeData.skuCode).trim().toLowerCase() : '';
          const barKey = safeData.barcode ? String(safeData.barcode).trim().toLowerCase() : '';
          const nameKey = `${cleanMod}::${String(safeData.name).trim().toLowerCase()}`;

          const matched = (skuKey && bySku.get(skuKey)) || (barKey && byBarcode.get(barKey)) || byNameMod.get(nameKey);

          if (matched) {
            if (duplicateMode === 'skip') {
              skipped++;
              continue;
            }
            // Update existing product while keeping its ID and current stock ledger intact
            try {
              await updateProductKeepingStock(tx, matched, safeData, false);
              updated++;
            } catch (uErr: any) {
              errors.push(`${safeData.name}: ${uErr.message}`);
            }
            continue;
          }

          // Create new product with fresh unique ID
          const newId = `prod_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
          const opening =
            !resetStock && safeData.openingStock !== null && safeData.openingStock !== undefined
              ? Math.max(0, Number(safeData.openingStock) || 0)
              : null;

          try {
            const createdProd = await tx.product.create({
              data: {
                ...safeData,
                id: newId,
                openingStock: safeData.openingStock === null ? null : 0,
                updatedAt: new Date(),
              },
            });

            if (opening && opening > 0) {
              await createMovementTx(tx, {
                id: `open_${newId}`,
                type: 'in',
                module: cleanMod,
                productId: newId,
                productName: safeData.name,
                quantity: opening,
                unitCost: Number(safeData.costPrice) > 0 ? Number(safeData.costPrice) : null,
                reason: 'Opening Stock',
                note: 'Imported via Bulk Catalog Import',
                batchNumber: safeData.batchNumber || null,
                expiryDate: safeData.expiryDate || null,
                createdBy: by,
              });
            }

            if (skuKey) bySku.set(skuKey, createdProd);
            if (barKey) byBarcode.set(barKey, createdProd);
            byNameMod.set(nameKey, createdProd);
            created++;
          } catch (cErr: any) {
            errors.push(`${safeData.name}: ${cErr.message}`);
          }
        }

        return { ok: true, created, updated, skipped, categoriesCreated, errors };
      });

      return res.json(result);
    } catch (err: any) {
      console.error('[API POST /api/products/bulk-import] Error:', err.message);
      return res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/categories/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const moveTo = typeof req.query.moveTo === 'string' ? req.query.moveTo.trim() : '';
      const result = await db.$transaction(async (tx: any) => {
        const cat = await tx.category.findUnique({ where: { id } });
        if (!cat) return { ok: true, moved: 0 };
        const items = await tx.product.count({ where: { module: cat.module, category: cat.name, archivedAt: null } });
        let moved = 0;
        if (items > 0) {
          if (!moveTo) {
            throw Object.assign(new Error(`${items} item(s) are in "${cat.name}". Choose a category to move them to first.`), { status: 409, items });
          }
          const target = (await tx.category.findMany({ where: { module: cat.module } })).find(
            (c: any) => c.id !== cat.id && String(c.name).toLowerCase() === moveTo.toLowerCase()
          );
          if (!target) throw Object.assign(new Error(`Category "${moveTo}" was not found.`), { status: 400 });
          moved = (await tx.product.updateMany({ where: { module: cat.module, category: cat.name }, data: { category: target.name } })).count;
        }
        await tx.category.delete({ where: { id } });
        return { ok: true, moved };
      });
      res.json(result);
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err.message, ...(err?.items ? { items: err.items } : {}) });
    }
  });

  /** Move every item filed under a category name (e.g. one that no longer exists) to a category. */
  app.post('/api/categories/move-items', async (req: Request, res: Response) => {
    try {
      const { module, from, to } = req.body || {};
      if (!module || !from || !to) return res.status(400).json({ error: 'module, from and to are required.' });
      const target = (await db.category.findMany({ where: { module: String(module) } })).find(
        (c: any) => String(c.name).toLowerCase() === String(to).trim().toLowerCase()
      );
      if (!target) return res.status(400).json({ error: `Category "${to}" was not found.` });
      const r = await db.product.updateMany({ where: { module: String(module), category: String(from) }, data: { category: target.name } });
      res.json({ ok: true, moved: r.count });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Orders ──
  app.get('/api/orders', async (req: Request, res: Response) => {
    try {
      const module = req.query.module as string | undefined;
      const where = module ? { module } : {};
      const orders = await db.order.findMany({
        where,
        include: { lines: true },
        orderBy: { createdAt: 'desc' },
      });
      res.json(orders.map(presentOrder));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/orders', async (req: Request, res: Response) => {
    try {
      const { lines, synced, syncError, ...orderData } = req.body;

      if (orderData.id) {
        const existing = await db.order.findUnique({
          where: { id: String(orderData.id) },
          include: { lines: true },
        });
        if (existing) {
          res.locals.skipActivityLog = true; // a re-post of a sale already recorded
          return res.json(presentOrder(existing));
        }
      }
      const cashier = toOptionalStr(orderData.cashierName || orderData.createdBy) || requestUser(req)?.name || null;

      const rawLines = Array.isArray(lines) ? lines : [];
      const orderLines = await Promise.all(
        rawLines.map(async (line: any) => {
          let validProductId: string | null = null;
          const candidateId =
            line.productId ||
            (line.id && !String(line.id).startsWith('item_') && !String(line.id).startsWith('line_')
              ? String(line.id)
              : null);

          if (candidateId) {
            try {
              const p = await db.product.findUnique({
                where: { id: candidateId },
                select: { id: true },
              });
              if (p) validProductId = p.id;
            } catch {
              validProductId = null;
            }
          }

          return {
            productId: validProductId,
            name: line.name || 'Order Item',
            unitPrice: Number(line.unitPrice) || 0,
            quantity: Number(line.quantity) || 1,
            variantLabel: line.variantLabel || null,
            selectedUnit: line.selectedUnit || null,
            notes: line.notes || null,
          };
        })
      );

      // The sale, its stock deduction and its ledger entries are written together: a sale can
      // never be saved without its stock leaving the shelf, nor stock leave without the sale.
      const touched: string[] = [];
      const order = await db.$transaction(async (tx: any) => {
        const created = await tx.order.create({
          data: {
            ...sanitizeOrder(orderData),
            createdBy: cashier,
            isSynced: true,
            updatedAt: new Date(),
            lines: {
              create: orderLines,
            },
          },
          include: { lines: true },
        });

        // Deduct inventory stock (incl. size/variant stock) for each sold product line and write
        // an 'out' movement so the Stock Movement Ledger reconciles with sales.
        for (let idx = 0; idx < rawLines.length; idx++) {
          const line = rawLines[idx];
          const productId = orderLines[idx]?.productId;
          if (!productId) continue;
          const product = await tx.product.findUnique({ where: { id: productId } });
          if (!product) continue;
          if (product.openingStock !== null && product.openingStock !== undefined) {
            const movementId = saleMovementId(created.id, idx);
            if (!(await tx.stockMovement.findUnique({ where: { id: movementId } }))) {
              const soldQty = baseQuantity(line, product);
              await tx.stockMovement.create({
                data: {
                  id: movementId,
                  module: created.module || product.module || 'minimart',
                  productId: product.id,
                  productName: line.variantLabel ? `${product.name} (${line.variantLabel})` : product.name,
                  type: 'out',
                  quantity: soldQty,
                  // Cost at the moment of sale: what the profit report charges as COGS
                  unitCost: product.costPrice ?? null,
                  unitPrice: Number(line.unitPrice || 0) || null,
                  reason: 'POS Sale',
                  note: `Sale Order #${created.id}`,
                  createdBy: cashier || 'POS',
                  date: created.createdAt || new Date(),
                },
              });
              const updatedVariants = adjustVariantStockJson(product.variants, line.variantLabel, -soldQty);
              await tx.product.update({
                where: { id: product.id },
                data: {
                  openingStock: Math.max(0, round3(Number(product.openingStock) - soldQty)),
                  ...(updatedVariants !== null ? { variants: updatedVariants } : {}),
                  updatedAt: new Date(),
                },
              });
              await consumeFefo(tx, product.id, soldQty, movementId);
              await syncProductNearestBatch(tx, product.id);
              touched.push(product.id);
            }
          }
          // Recipe (bill of materials): consume the ingredients of the sold menu item
          touched.push(...(await consumeRecipeIngredients(tx, created, idx, line, product, cashier)));
        }
        return created;
      });
      if (touched.length > 0) {
        await evaluateStockAlerts(db, Array.from(new Set(touched))).catch((e: any) => console.warn('[StockAlert]', e));
      }

      // Auto-create Kitchen Ticket for Fast Food orders so kitchen staff sees prep card immediately
      if (order.module === 'fastfood') {
        try {
          const typeLabel = order.orderType ? String(order.orderType).toUpperCase() : 'DINE-IN';
          const custNote = order.customerName ? ` (${order.customerName})` : '';
          await db.kitchenTicket.create({
            data: {
              orderId: order.id,
              orderType: `${typeLabel}${custNote}`,
              status: 'pending',
              notes: order.customerName || null,
            },
          });
        } catch (ktErr) {
          console.warn('[KitchenTicket] Auto-create error:', ktErr);
        }
      }

      res.json(presentOrder(order));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/orders/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const { lines, ...orderData } = req.body;
      const order = await db.order.update({
        where: { id },
        data: {
          ...sanitizeOrder(orderData, { forUpdate: true }),
          updatedAt: new Date(),
        },
        include: { lines: true },
      });
      res.json(presentOrder(order));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Order Refunds & Sales Returns ──
  app.get('/api/refunds', async (_req: Request, res: Response) => {
    try {
      // Returns from before credit notes were numbered get a number, oldest first
      const unnumbered = await (db as any).orderRefund.findMany({ where: { creditNoteNo: null }, orderBy: { createdAt: 'asc' } });
      if (unnumbered.length > 0) {
        const numbers: string[] = (await (db as any).orderRefund.findMany({ select: { creditNoteNo: true } }))
          .map((r: any) => r.creditNoteNo)
          .filter(Boolean);
        for (const r of unnumbered) {
          const no = nextCreditNoteNumber(numbers, new Date(r.createdAt));
          numbers.push(no);
          await (db as any).orderRefund.update({ where: { id: r.id }, data: { creditNoteNo: no } });
        }
      }
      const refunds = await (db as any).orderRefund.findMany({
        orderBy: { createdAt: 'desc' },
      });
      res.json(refunds);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/orders/:id/refund', async (req: Request, res: Response) => {
    try {
      const orderId = String(req.params.id);
      const body = (req.body || {}) as any;
      const { returnedLines, reason } = body;
      const isReplay = body.replay === true;
      const refundId = toOptionalStr(body.id);
      // Returns need the "Sales Returns" permission (a replay of a return already made is let through)
      if (!isReplay && refuseWithoutPermission(req, res, 'refunds', 'Sales Returns & Refunds')) return;

      // Idempotent: a retried / replayed return that already landed is answered, not re-applied
      if (refundId) {
        const existing = await (db as any).orderRefund.findUnique({ where: { id: refundId } });
        if (existing) {
          const order = await db.order.findUnique({ where: { id: existing.orderId }, include: { lines: true } });
          return res.json({ ok: true, duplicate: true, refund: existing, order: presentOrder(order), updatedKhata: null });
        }
      }

      const order = await db.order.findUnique({
        where: { id: orderId },
        include: { lines: true, refunds: true },
      });
      if (!order) {
        return res.status(404).json({ error: `Order #${orderId} not found` });
      }
      if (!Array.isArray(returnedLines) || returnedLines.length === 0) {
        return res.status(400).json({ error: 'Select at least one item to return.' });
      }

      const pMode = String(body.paymentMode || 'cash').toLowerCase();
      if (!['cash', 'card', 'khata', 'online'].includes(pMode)) {
        return res.status(400).json({ error: `Unknown refund method "${pMode}".` });
      }

      // ── Validate quantities against what is still returnable on each line ──
      const lines = order.lines as any[];
      const previous = (order as any).refunds.flatMap((r: any) => parseRefundItems(r.items));
      const alreadyReturned = returnedQtyByLine(lines, previous);
      const factor = billPriceFactor(lines, Number(order.totalAmount || 0));

      const accepted: any[] = [];
      const pendingQty = lines.map(() => 0);
      for (const raw of returnedLines) {
        let qty = round3(Number(raw?.quantity || 0));
        if (!(qty > 0)) continue;
        let idx = Number.isInteger(raw?.lineIndex) ? Number(raw.lineIndex) : -1;
        if (idx < 0 || idx >= lines.length) {
          // Older clients / replays without a line index: first line of the same item with room left
          idx = lines.findIndex(
            (l, i) =>
              String(l.productId || '') === String(raw?.productId || '') &&
              (l.variantLabel || '') === (raw?.variantLabel || '') &&
              (l.selectedUnit || '') === (raw?.selectedUnit || '') &&
              Number(l.quantity || 0) - alreadyReturned[i] - pendingQty[i] > 0,
          );
        }
        if (idx < 0) {
          if (isReplay) continue;
          return res.status(400).json({ error: `"${raw?.name || 'Item'}" is not on invoice #${order.id}.` });
        }
        const line = lines[idx];
        const remaining = round3(Number(line.quantity || 0) - alreadyReturned[idx] - pendingQty[idx]);
        if (qty > remaining) {
          if (!isReplay) {
            return res.status(400).json({
              error: `Only ${Math.max(0, remaining)} of "${line.name}" can still be returned on invoice #${order.id}.`,
            });
          }
          qty = Math.max(0, remaining); // a replay of an old till return is capped, never rejected
          if (qty <= 0) continue;
        }
        pendingQty[idx] = round3(pendingQty[idx] + qty);
        accepted.push({
          lineIndex: idx,
          productId: line.productId,
          name: line.name,
          quantity: qty,
          unitPrice: Number(line.unitPrice || 0),
          variantLabel: line.variantLabel || undefined,
          selectedUnit: line.selectedUnit || undefined,
        });
      }
      if (accepted.length === 0) {
        return res.status(400).json({ error: 'Nothing left to return on this invoice.' });
      }

      // The refund is what the customer paid for those units (bill discount included), and never
      // more than is still unrefunded on the invoice.
      const unrefunded = round2(Math.max(0, Number(order.totalAmount || 0) - Number((order as any).refundedAmount || 0)));
      const computed = round2(accepted.reduce((s, l) => s + lineRefundValue(l, l.quantity, factor), 0));
      const requested = Number(body.refundAmount);
      const totalRefund = Math.min(unrefunded, isReplay && requested > 0 ? requested : computed);

      // A khata refund needs the exact ledger account; never guess one from the customer's name
      let khataTarget: any = null;
      if (pMode === 'khata' && totalRefund > 0) {
        const khataId = toOptionalStr(body.khataId);
        if (khataId) khataTarget = await db.customerKhata.findUnique({ where: { id: khataId } });
        if (!khataTarget) {
          return res.status(400).json({ error: 'Choose the customer khata account to credit this refund to.' });
        }
      }

      const custName = toOptionalStr(body.customerName) || order.customerName;
      const createdAt = isReplay && body.createdAt ? new Date(body.createdAt) : new Date();

      // ── Apply everything in one transaction: stock, drawer, ledger, refund record, order ──
      const result = await db.$transaction(async (tx: any) => {
        const touchedProducts: string[] = [];
        for (const line of accepted) {
          const product = line.productId ? await tx.product.findUnique({ where: { id: String(line.productId) } }) : null;
          // Made-to-order items (no stock tracking) are not restocked, nor their recipe ingredients
          if (!product || product.openingStock === null || product.openingStock === undefined) continue;
          const qty = baseQuantity(line, product);

          const updatedVariants = line.variantLabel ? adjustVariantStockJson(product.variants, line.variantLabel, qty) : null;
          await tx.product.update({
            where: { id: product.id },
            data: {
              openingStock: round3(Number(product.openingStock ?? 0) + qty),
              ...(updatedVariants !== null ? { variants: updatedVariants } : {}),
              updatedAt: new Date(),
            },
          });

          await tx.stockMovement.create({
            data: {
              module: order.module || 'minimart',
              productId: product.id,
              productName: line.name || product.name || 'Returned Product',
              type: 'in',
              quantity: qty,
              unitCost: product.costPrice || null,
              unitPrice: Number(line.unitPrice || 0),
              reason: 'Sales Return / Customer Refund',
              note: `Return for Order #${order.id}. Reason: ${reason || 'Customer Return'}`,
              createdBy: toOptionalStr(body.createdBy) || null,
              date: createdAt,
            },
          });

          // Put the returned units back into the batches this order's sale drew from
          const saleMovements = await tx.stockMovement.findMany({
            where: { productId: product.id, type: 'out', reason: 'POS Sale', id: { startsWith: `sale_${order.id}_` } },
          });
          let left = qty;
          for (const m of saleMovements) {
            if (left <= 0) break;
            left = round3(left - (await restoreAllocations(tx, m.id, left)));
          }
          await syncProductNearestBatch(tx, product.id);
          touchedProducts.push(product.id);
        }

        // Cash refunds leave today's drawer. A catch-up replay of an old return must not.
        if (pMode === 'cash' && totalRefund > 0 && !isReplay) {
          const drawer = await todaysDrawer(tx);
          if (drawer) {
            await tx.cashDrawer.update({
              where: { id: drawer.id },
              data: { cashOut: Number(drawer.cashOut || 0) + totalRefund },
            });
          }
        }

        // Khata refunds credit the customer's ledger (a credit beyond the debt becomes an advance)
        let updatedKhata: any = null;
        if (khataTarget) {
          const fresh = await tx.customerKhata.findUnique({ where: { id: khataTarget.id } });
          const newDebt = round2(Number(fresh.currentDebt || 0) - totalRefund);
          updatedKhata = await tx.customerKhata.update({
            where: { id: fresh.id },
            data: { currentDebt: newDebt, updatedAt: new Date() },
          });
          await tx.khataTransaction.create({
            data: {
              ...(refundId ? { id: `ktx_${refundId}` } : {}),
              khataId: fresh.id,
              type: 'CREDIT',
              amount: totalRefund,
              balanceAfter: newDebt,
              description: `Sales return - Invoice #${order.id}${reason ? ` (${reason})` : ''}`,
              orderId: order.id,
              date: createdAt,
            },
          });
        }

        const usedNumbers = (await tx.orderRefund.findMany({ select: { creditNoteNo: true } }))
          .map((r: any) => r.creditNoteNo)
          .filter(Boolean);
        const refund = await tx.orderRefund.create({
          data: {
            ...(refundId ? { id: refundId } : {}),
            creditNoteNo: nextCreditNoteNumber(usedNumbers, createdAt),
            orderId: order.id,
            customerName: custName || 'Walk-In Customer',
            refundAmount: totalRefund,
            paymentMode: pMode,
            reason: reason || 'Customer Return',
            items: JSON.stringify(accepted),
            createdAt,
          },
        });

        // Fully refunded once every unit is back (or the whole bill amount is repaid)
        const newRefundedTotal = round2(Number((order as any).refundedAmount || 0) + totalRefund);
        const allUnitsBack = lines.every((l, i) => alreadyReturned[i] + pendingQty[i] >= Number(l.quantity || 0));
        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            refundedAmount: newRefundedTotal,
            stage: allUnitsBack || newRefundedTotal >= Number(order.totalAmount || 0) ? 'refunded' : order.stage,
            updatedAt: new Date(),
          } as any,
          include: { lines: true },
        });

        return { refund, updatedOrder, updatedKhata, touchedProducts };
      });

      await evaluateStockAlerts(db, result.touchedProducts).catch(() => undefined);

      res.json({
        ok: true,
        refund: result.refund,
        order: presentOrder(result.updatedOrder),
        updatedKhata: result.updatedKhata,
      });
    } catch (err: any) {
      console.error('[Refund] Error processing refund:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // ── Stock Movements ──
  // Every write is atomic (movement + product stock in one transaction) and idempotent
  // (re-posting the same id, or deleting an already-deleted id, is a no-op) so offline
  // retries from the client outbox can never double-apply stock or get stuck.

  /** Resolve the product a movement refers to: by id, else by name only when the name is unambiguous. */
  async function resolveMovementProduct(tx: any, productId?: string | null, productName?: string | null) {
    if (productId) {
      const byId = await tx.product.findUnique({ where: { id: String(productId) } });
      if (byId) return byId;
    }
    if (productName) {
      const byName = await tx.product.findMany({ where: { name: String(productName) }, take: 2 });
      if (byName.length === 1) return byName[0];
    }
    return null;
  }

  const movementDelta = (m: { type: string; quantity: number }) => (m.type === 'in' ? m.quantity : -m.quantity);

  /**
   * Weighted average cost after adding (qty > 0) or removing (qty < 0) units bought at unitCost.
   * Falls back to the incoming cost when there is no prior valued stock, and keeps the current
   * cost when a removal would leave no stock or a non-positive value.
   */
  function weightedAverageCost(stock: number, cost: number | null | undefined, qty: number, unitCost: number): number | null {
    const curStock = Math.max(0, stock || 0);
    const curCost = Number(cost || 0);
    const nextStock = curStock + qty;
    if (qty > 0) {
      if (curStock <= 0 || curCost <= 0) return round2(unitCost);
      return round2((curStock * curCost + qty * unitCost) / nextStock);
    }
    if (nextStock <= 0) return cost ?? null;
    const value = curStock * curCost + qty * unitCost;
    return value > 0 ? round2(value / nextStock) : cost ?? null;
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;

  const toOptionalString = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v));

  app.get('/api/stock-movements', async (req: Request, res: Response) => {
    try {
      const module = req.query.module as string | undefined;
      const where = module ? { module } : {};
      const movements = await db.stockMovement.findMany({
        where,
        orderBy: { date: 'desc' },
      });
      res.json(movements);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  /** Parse a movement's size/variant split ({ "S": 2, "M": 3 }) from JSON or object. */
  function parseAllocations(raw: unknown): Record<string, number> {
    let v: any = raw;
    try {
      if (typeof v === 'string') v = v.trim() ? JSON.parse(v) : {};
    } catch {
      return {};
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, number> = {};
    for (const [label, qty] of Object.entries(v)) {
      const n = round3(Number(qty));
      if (label && n > 0) out[label] = n;
    }
    return out;
  }

  /** Apply a size/variant split to a product's variants JSON (sign +1 adds, -1 removes). */
  function applyVariantAllocations(variantsRaw: unknown, allocations: Record<string, number>, sign: 1 | -1): string | null {
    let current: unknown = variantsRaw;
    let changed = false;
    for (const [label, qty] of Object.entries(allocations)) {
      const next = adjustVariantStockJson(current, label, sign * qty);
      if (next !== null) {
        current = next;
        changed = true;
      }
    }
    return changed ? (current as string) : null;
  }

  /**
   * Create one stock movement and apply it (stock, weighted average cost, size split, batches)
   * inside the caller's transaction. Idempotent by id: an existing id is returned unchanged.
   */
  async function createMovementTx(tx: any, b: any) {
    if (b.id) {
      const existing = await tx.stockMovement.findUnique({ where: { id: String(b.id) } });
      if (existing) return existing;
    }
    const allocations = parseAllocations(b.variantAllocations);
    if (b.type === 'out') {
      const prod = await resolveMovementProduct(tx, b.productId, b.productName);
      // Stock leaving the shelf is valued at what it cost (the weighted average), never left blank
      if (!(Number(b.unitCost) > 0) && prod && Number(prod.costPrice) > 0) b = { ...b, unitCost: prod.costPrice };
      // A deduction larger than the stock on hand is refused, not silently clamped to zero.
      // Sales are exempt: they already happened at the counter (possibly offline).
      const exempt = ['POS Sale', 'Recipe Usage', 'Reversal'].includes(String(b.reason || ''));
      const qty = round3(Number(b.quantity || 0));
      if (!exempt && prod && prod.openingStock !== null && prod.openingStock !== undefined && qty > round3(Number(prod.openingStock) || 0) + 0.0005) {
        throw Object.assign(new Error(`Only ${round3(Number(prod.openingStock) || 0)} of "${prod.name}" in stock — cannot remove ${qty}.`), { status: 409 });
      }
    }
    if (b.type === 'out' && b.vendorId && SUPPLIER_RETURN_REASONS.includes(String(b.reason || '')) && !/^DN-\d{4}-\d+$/.test(String(b.referenceInvoice || ''))) {
      const used = await tx.stockMovement.findMany({ where: { referenceInvoice: { startsWith: 'DN-' } }, select: { referenceInvoice: true } });
      b = { ...b, referenceInvoice: nextYearlyNumber('DN', used.map((u: any) => u.referenceInvoice), b.date ? new Date(b.date) : new Date()) };
    }
    const created = await tx.stockMovement.create({
      data: {
        ...(b.id ? { id: String(b.id) } : {}),
        module: b.module || 'minimart',
        productId: b.productId || '',
        productName: b.productName || 'Unknown Product',
        type: b.type === 'out' ? 'out' : 'in',
        quantity: Math.max(0, round3(Number(b.quantity || 0))),
        unitCost: b.unitCost ? Number(b.unitCost) : null,
        unitPrice: b.unitPrice ? Number(b.unitPrice) : null,
        reason: b.reason || null,
        note: b.note || b.referenceInvoice || null,
        vendorName: toOptionalString(b.vendorName),
        vendorId: toOptionalString(b.vendorId),
        referenceInvoice: toOptionalString(b.referenceInvoice),
        batchNumber: toOptionalString(b.batchNumber),
        expiryDate: toOptionalString(b.expiryDate),
        createdBy: toOptionalString(b.createdBy),
        variantAllocations: Object.keys(allocations).length ? JSON.stringify(allocations) : null,
        correctionOf: toOptionalString(b.correctionOf),
        ...(b.date ? { date: new Date(b.date) } : {}),
      },
    });

    const product = await resolveMovementProduct(tx, b.productId, b.productName);
    if (product) {
      const isIn = created.type === 'in';
      const variants = Object.keys(allocations).length ? applyVariantAllocations(product.variants, allocations, isIn ? 1 : -1) : null;
      await tx.product.update({
        where: { id: product.id },
        data: {
          openingStock: Math.max(0, round3((product.openingStock || 0) + movementDelta(created))),
          costPrice:
            isIn && created.unitCost
              ? weightedAverageCost(product.openingStock || 0, product.costPrice, created.quantity, created.unitCost)
              : product.costPrice,
          ...(variants !== null ? { variants } : {}),
          ...(isIn && created.batchNumber ? { batchNumber: created.batchNumber } : {}),
          ...(isIn && created.expiryDate ? { expiryDate: created.expiryDate } : {}),
        },
      });
      // Batch-wise stock: receipts with a batch / expiry open a batch, outflows draw FEFO
      if (isIn) {
        await openBatchForReceipt(tx, { ...created, productId: product.id });
      } else {
        await consumeFefo(tx, product.id, created.quantity, created.id, created.batchNumber);
      }
      await syncProductNearestBatch(tx, product.id);
      await evaluateStockAlerts(tx, [product.id]);
    }
    await postReceiptPayable(tx, created, b.lineTotal);
    return created;
  }

  /** Stock-out reasons that send goods back to a supplier (credit + debit note). */
  const SUPPLIER_RETURN_REASONS = ['Return to Vendor', 'Product Recall'];
  /** Stock-out reasons that are a loss / write-off. */
  const WRITE_OFF_REASONS = ['Damage / Broken', 'Expired Goods', 'Spoiled / Wastage', 'Theft', 'Lost / Missing', 'Other Reason', 'Theft / Lost', 'Audit Adjustment'];
  /** Write-offs that always need a manager, whatever their value. */
  const ALWAYS_APPROVE_REASONS = ['Theft', 'Lost / Missing', 'Theft / Lost'];
  const WRITE_OFF_LIMIT_SETTING = 'inventory.writeOffApprovalLimit';
  /** Loss value (PKR) from which a write-off needs the Stock Corrections permission; 0 = off. */
  async function readWriteOffApprovalLimit(): Promise<number> {
    try {
      const row = await db.appSetting.findUnique({ where: { key: WRITE_OFF_LIMIT_SETTING } });
      const n = Number(row ? JSON.parse(row.value)?.value : NaN);
      return Number.isFinite(n) && n >= 0 ? n : 5000;
    } catch {
      return 5000;
    }
  }

  /** Take cash out of today's open drawer (supplier paid in cash). */
  async function drawerCashOut(tx: any, amount: number) {
    if (!(amount > 0)) return;
    const drawer = await todaysDrawer(tx);
    if (drawer) await tx.cashDrawer.update({ where: { id: drawer.id }, data: { cashOut: round2(Number(drawer.cashOut || 0) + amount) } });
  }

  /**
   * Optional parts of a receipt, in the same transaction as the stock:
   * - newRetailPrice: the product's selling price from now on (new MRP on the delivery)
   * - paidCash: paid to the supplier in cash now: out of the drawer, and a payment on their ledger
   */
  async function applyReceiptExtras(tx: any, m: any, body: any) {
    const newPrice = Number(body.newRetailPrice);
    if (newPrice > 0 && m.productId) {
      await tx.product.updateMany({ where: { id: m.productId }, data: { price: round2(newPrice) } });
    }
    const billed = Number(body.lineTotal) > 0 ? round2(Number(body.lineTotal)) : receiptValue(m);
    const paid = round2(Math.min(Number(body.paidCash) || 0, billed || Number(body.paidCash) || 0));
    if (paid > 0) {
      await drawerCashOut(tx, paid);
      if (m.vendorId) {
        await postVendorTransaction(tx, {
          id: `vtx_pay_${m.id}`,
          vendorId: m.vendorId,
          type: 'PAYMENT',
          amount: paid,
          description: `Cash paid on receipt: ${m.productName}${m.referenceInvoice ? ` (Inv ${m.referenceInvoice})` : ''}`,
          paymentMethod: 'cash',
          createdBy: m.createdBy,
          date: m.date,
        });
      }
    }
  }

  /** What a receipt adds to the supplier's payable: quantity × net unit cost. */
  const receiptValue = (m: any) => round2((Number(m.quantity) || 0) * (Number(m.unitCost) || 0));

  /**
   * A stock receipt from a supplier is a bill on that supplier's ledger. Posted in the same
   * transaction as the stock, once per receipt (the ledger entry id follows the movement id).
   */
  async function postReceiptPayable(tx: any, m: any, lineTotal?: unknown) {
    if (!m.vendorId || m.reversalOf || m.reason === 'Reversal') return;
    if (m.type === 'out') {
      // Only goods sent back to the supplier earn a credit (not a loss that happens to name a supplier)
      if (!SUPPLIER_RETURN_REASONS.includes(String(m.reason || ''))) return;
      // Goods sent back to the supplier: they owe us their value (credit on their ledger)
      const credit = Number(lineTotal) > 0 ? round2(Number(lineTotal)) : receiptValue(m);
      if (!(credit > 0)) return;
      if (!(await tx.vendor.findUnique({ where: { id: m.vendorId } }))) {
        throw Object.assign(new Error('The supplier for this return was not found. Sync suppliers and try again.'), { status: 409 });
      }
      await postVendorTransaction(tx, {
        id: `vtx_${m.id}`,
        vendorId: m.vendorId,
        type: 'ADJUSTMENT',
        amount: -credit,
        description: `${m.reason || 'Purchase return'}: ${m.productName} × ${m.quantity}${m.referenceInvoice ? ` (${m.referenceInvoice})` : ''}`,
        paymentMethod: 'return',
        createdBy: m.createdBy,
        date: m.date,
      });
      return;
    }
    // The bill's own line total when given (unit cost is rounded to paisa, so qty × cost can drift)
    const amount = Number(lineTotal) > 0 ? round2(Number(lineTotal)) : receiptValue(m);
    if (!(amount > 0)) return;
    if (!(await tx.vendor.findUnique({ where: { id: m.vendorId } }))) {
      throw Object.assign(new Error('The supplier for this stock in was not found. Sync suppliers and try again.'), { status: 409 });
    }
    await postVendorTransaction(tx, {
      id: `vtx_${m.id}`,
      vendorId: m.vendorId,
      type: 'BILL',
      amount,
      description: `Stock in: ${m.productName} × ${m.quantity}${m.referenceInvoice ? ` (Inv ${m.referenceInvoice})` : ''}`,
      billId: m.referenceInvoice || null,
      paymentMethod: 'credit',
      createdBy: m.createdBy,
      date: m.date,
    });
  }

  app.post('/api/stock-movements', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      if (body.reason === 'Stock Count Adjustment' && refuseWithoutStockAdjust(req, res)) return;
      // Write-offs that need a manager: theft / missing stock, or a loss worth the approval limit or more
      if (body.type === 'out' && WRITE_OFF_REASONS.includes(String(body.reason || ''))) {
        const already = body.id ? await db.stockMovement.findUnique({ where: { id: String(body.id) } }) : null;
        if (!already) {
          const prod = body.productId ? await db.product.findUnique({ where: { id: String(body.productId) } }) : null;
          const value = round2((Number(body.quantity) || 0) * (Number(body.unitCost) || Number(prod?.costPrice) || 0));
          const limit = await readWriteOffApprovalLimit();
          const needsApproval = ALWAYS_APPROVE_REASONS.includes(String(body.reason)) || (limit > 0 && value >= limit);
          if (
            needsApproval &&
            refuseWithoutPermission(
              req,
              res,
              'stock_adjust',
              ALWAYS_APPROVE_REASONS.includes(String(body.reason))
                ? `Stock Corrections (needed to write off "${body.reason}")`
                : `Stock Corrections (needed for write-offs of PKR ${limit.toLocaleString()} or more; this one is PKR ${value.toLocaleString()})`
            )
          ) {
            return;
          }
        }
      }
      const movement = await db.$transaction(async (tx: any) => {
        const isNew = !body.id || !(await tx.stockMovement.findUnique({ where: { id: String(body.id) } }));
        const created = await createMovementTx(tx, { ...body, createdBy: body.createdBy || requestUser(req)?.name });
        // Receiving extras, applied once with the receipt (a retry of the same id skips them)
        if (isNew && created.type === 'in') {
          await applyReceiptExtras(tx, created, body);
        }
        return created;
      });
      res.json(movement);
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err.message });
    }
  });

  /**
   * Reverse a stock entry: instead of deleting history, post an equal and opposite entry
   * (reason "Reversal") and mark the original as reversed. Stock, average cost, size split and
   * batches are restored. Idempotent: reversing again returns the existing reversal.
   */
  async function reverseMovement(tx: any, id: string, by?: string | null, why?: string | null) {
    const original = await tx.stockMovement.findUnique({ where: { id } });
    if (!original) return { notFound: true };
    if (original.reversalOf) throw Object.assign(new Error('A reversal entry cannot itself be reversed.'), { status: 400 });
    // Stock that left through a sale (or came back through a return) is tied to that bill: undoing
    // it here would put the stock back while the sale still counts. A sales return does it properly.
    if (
      String(original.id).startsWith('sale_') ||
      ['POS Sale', 'Recipe Usage', 'Sales Return / Customer Refund'].includes(String(original.reason || ''))
    ) {
      throw Object.assign(
        new Error('This stock entry belongs to a sale or a sales return. Use Sales Return on the bill instead of reversing it here.'),
        { status: 409 },
      );
    }
    const reversalId = `rev_${original.id}`;
    if (original.reversedAt) {
      return { original, reversal: await tx.stockMovement.findUnique({ where: { id: reversalId } }), alreadyReversed: true };
    }

    const reversal = await tx.stockMovement.create({
      data: {
        id: reversalId,
        module: original.module,
        productId: original.productId,
        productName: original.productName,
        type: original.type === 'in' ? 'out' : 'in',
        quantity: original.quantity,
        unitCost: original.unitCost,
        unitPrice: original.unitPrice,
        reason: 'Reversal',
        note: `Reversal of "${original.reason || original.type}" entry #${original.id.slice(-8)}${why ? ` — ${why}` : ''}`,
        vendorName: original.vendorName,
        referenceInvoice: original.referenceInvoice,
        batchNumber: original.batchNumber,
        expiryDate: original.expiryDate,
        variantAllocations: original.variantAllocations,
        createdBy: toOptionalString(by),
        reversalOf: original.id,
        date: new Date(),
      },
    });
    const updatedOriginal = await tx.stockMovement.update({
      where: { id: original.id },
      data: { reversedAt: new Date(), reversedBy: toOptionalString(by) },
    });
    // A reversed supplier receipt is no longer owed
    if (original.vendorId) {
      const posted = await tx.vendorTransaction.findUnique({ where: { id: `vtx_${original.id}` } });
      if (posted && (await tx.vendor.findUnique({ where: { id: original.vendorId } }))) {
        await postVendorTransaction(tx, {
          id: `vtx_${reversalId}`,
          vendorId: original.vendorId,
          type: 'ADJUSTMENT',
          amount: -Number(posted.amount),
          description: `${original.type === 'in' ? 'Stock in' : 'Return to supplier'} ${why === 'corrected' ? 'corrected' : 'reversed'}: ${original.productName} × ${original.quantity}`,
          createdBy: by,
        });
      }
    }

    const product = await resolveMovementProduct(tx, original.productId, original.productName);
    if (product) {
      const allocations = parseAllocations(original.variantAllocations);
      const variants = Object.keys(allocations).length
        ? applyVariantAllocations(product.variants, allocations, original.type === 'in' ? -1 : 1)
        : null;
      await tx.product.update({
        where: { id: product.id },
        data: {
          openingStock: Math.max(0, round3((product.openingStock || 0) - movementDelta(original))),
          // Undo this receipt's contribution to the weighted average cost
          ...(original.type === 'in' && original.unitCost
            ? { costPrice: weightedAverageCost(product.openingStock || 0, product.costPrice, -original.quantity, original.unitCost) }
            : {}),
          ...(variants !== null ? { variants } : {}),
        },
      });
      if (original.type === 'in') {
        await resizeReceiptBatch(tx, original.id, -original.quantity);
      } else {
        await restoreAllocations(tx, original.id);
      }
      await syncProductNearestBatch(tx, product.id);
      await evaluateStockAlerts(tx, [product.id]);
    }
    return { original: updatedOriginal, reversal };
  }

  app.post('/api/stock-movements/:id/reverse', async (req: Request, res: Response) => {
    try {
      if (refuseWithoutStockAdjust(req, res)) return;
      const id = String(req.params.id);
      const by = req.body?.createdBy || requestUser(req)?.name;
      const result: any = await db.$transaction((tx: any) => reverseMovement(tx, id, by, req.body?.reason));
      if (result.notFound) return res.status(404).json({ error: `Stock movement ${id} not found` });
      res.json(result);
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // Kept for older clients and queued offline deletes: a delete now posts a reversal
  // (history is never erased). Unknown ids are a no-op so retries never get stuck.
  app.delete('/api/stock-movements/:id', async (req: Request, res: Response) => {
    try {
      if (refuseWithoutStockAdjust(req, res)) return;
      const id = String(req.params.id);
      const by = (req.query.by as string | undefined) || requestUser(req)?.name;
      const result: any = await db.$transaction((tx: any) => reverseMovement(tx, id, by));
      if (result.notFound) return res.json({ success: true, alreadyDeleted: true });
      res.json({ success: true, reversed: true, ...result });
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  /** Fields whose change alters stock or value; editing any of them posts a correction. */
  const STOCK_FIELDS = ['quantity', 'type', 'unitCost', 'productId', 'variantAllocations'] as const;

  /**
   * Edit a stock entry.
   * - Descriptive fields only (note, reason, vendor, invoice, date, name): updated in place.
   * - Anything that moves stock or value (qty, type, cost, product, size split): the original is
   *   reversed and a corrected entry is posted (id from `newId`, linked by `correctionOf`), so the
   *   ledger keeps the full history. Response: the corrected entry (or the updated one).
   */
  app.put('/api/stock-movements/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const b = { ...(req.body || {}) };
      b.createdBy = b.createdBy || requestUser(req)?.name;
      // Descriptive-only edits (e.g. the legacy label clean-up) are allowed for any inventory user;
      // anything that changes stock or value needs Stock Corrections.
      const touchesStock = ['quantity', 'type', 'unitCost', 'productId', 'variantAllocations', 'vendorId'].some((f) => b[f] !== undefined);
      if (touchesStock && refuseWithoutStockAdjust(req, res)) return;

      const result = await db.$transaction(async (tx: any) => {
        const prev = await tx.stockMovement.findUnique({ where: { id } });
        if (!prev) return null;
        if (prev.reversedAt || prev.reversalOf) {
          throw Object.assign(new Error('Reversed entries and reversal entries cannot be edited.'), { status: 400 });
        }

        const nextAlloc = b.variantAllocations !== undefined ? JSON.stringify(parseAllocations(b.variantAllocations)) : undefined;
        const prevAlloc = JSON.stringify(parseAllocations(prev.variantAllocations));
        const stockChanged = STOCK_FIELDS.some((f) => {
          if (b[f] === undefined) return false;
          if (f === 'quantity') return round3(Number(b.quantity)) !== prev.quantity;
          if (f === 'unitCost') return (b.unitCost ? Number(b.unitCost) : null) !== prev.unitCost;
          if (f === 'type') return (b.type === 'out' ? 'out' : 'in') !== prev.type;
          if (f === 'variantAllocations') return nextAlloc !== prevAlloc;
          return String(b[f]) !== String(prev[f]);
        }) || (b.vendorId !== undefined && (toOptionalString(b.vendorId) || null) !== (prev.vendorId || null));

        const meta = {
          ...(b.module ? { module: b.module } : {}),
          ...(b.productName ? { productName: b.productName } : {}),
          ...(b.unitPrice !== undefined ? { unitPrice: b.unitPrice ? Number(b.unitPrice) : null } : {}),
          ...(b.reason !== undefined ? { reason: b.reason } : {}),
          ...(b.note !== undefined ? { note: b.note || null } : {}),
          ...(b.vendorName !== undefined ? { vendorName: toOptionalString(b.vendorName) } : {}),
          ...(b.referenceInvoice !== undefined ? { referenceInvoice: toOptionalString(b.referenceInvoice) } : {}),
          ...(b.date ? { date: new Date(b.date) } : {}),
        };

        if (!stockChanged) {
          return tx.stockMovement.update({ where: { id }, data: meta });
        }

        await reverseMovement(tx, id, b.createdBy, 'corrected');
        const merged = {
          module: prev.module,
          productId: prev.productId,
          productName: prev.productName,
          type: prev.type,
          quantity: prev.quantity,
          unitCost: prev.unitCost,
          unitPrice: prev.unitPrice,
          reason: prev.reason,
          note: prev.note,
          vendorName: prev.vendorName,
          vendorId: prev.vendorId,
          referenceInvoice: prev.referenceInvoice,
          batchNumber: prev.batchNumber,
          expiryDate: prev.expiryDate,
          variantAllocations: prev.variantAllocations,
          date: prev.date,
          ...meta,
          ...(b.vendorId !== undefined ? { vendorId: toOptionalString(b.vendorId) } : {}),
          ...(b.productId !== undefined ? { productId: b.productId } : {}),
          ...(b.type !== undefined ? { type: b.type } : {}),
          ...(b.quantity !== undefined ? { quantity: b.quantity } : {}),
          ...(b.unitCost !== undefined ? { unitCost: b.unitCost } : {}),
          ...(b.batchNumber !== undefined ? { batchNumber: b.batchNumber } : {}),
          ...(b.expiryDate !== undefined ? { expiryDate: b.expiryDate } : {}),
          ...(b.variantAllocations !== undefined ? { variantAllocations: b.variantAllocations } : {}),
          id: b.newId ? String(b.newId) : `${id}_c${Date.now().toString(36)}`,
          createdBy: b.createdBy ?? prev.createdBy,
          correctionOf: id,
        };
        return createMovementTx(tx, merged);
      });

      if (!result) return res.status(404).json({ error: `Stock movement ${id} not found` });
      res.json(result);
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  /**
   * Set low-stock alert limits for many products at once. Only minThreshold is written, so
   * stock and prices can never be overwritten from a stale screen.
   * Body: { items: [{ id, minThreshold: number | null }] } (null = use the store default).
   */
  app.post('/api/products/alert-limits', async (req: Request, res: Response) => {
    try {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      let updated = 0;
      await db.$transaction(async (tx: any) => {
        for (const it of items) {
          if (!it?.id) continue;
          const value = it.minThreshold === null || it.minThreshold === '' || it.minThreshold === undefined
            ? null
            : Math.max(0, round3(Number(it.minThreshold)));
          if (value !== null && !Number.isFinite(value)) continue;
          const r = await tx.product.updateMany({ where: { id: String(it.id) }, data: { minThreshold: value } });
          updated += r.count;
        }
        await evaluateStockAlerts(tx, items.map((it: any) => String(it?.id || '')));
      });
      res.json({ ok: true, updated });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Low-stock alerts ──

  /**
   * Active alerts (open, not snoozed) with the product's live stock, limit and a suggested
   * reorder quantity (14 days of average sales over the last 30 days, on top of the limit).
   * ?include=all also returns dismissed and snoozed alerts.
   */
  app.get('/api/stock-alerts', async (req: Request, res: Response) => {
    try {
      const includeAll = req.query.include === 'all';
      const now = new Date();
      const rows = await (db as any).stockAlert.findMany({
        where: includeAll
          ? { status: { in: ['open', 'dismissed'] } }
          : { status: 'open', OR: [{ snoozedUntil: null }, { snoozedUntil: { lt: now } }] },
        orderBy: { createdAt: 'desc' },
      });
      const storeDefault = await readLowStockDefault(db);
      const ids = rows.map((r: any) => r.productId);
      const products = await db.product.findMany({ where: { id: { in: ids } } });
      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const sales = await db.stockMovement.findMany({
        where: { productId: { in: ids }, type: 'out', reason: { in: ['POS Sale', 'Recipe Usage'] }, reversedAt: null, date: { gte: since } },
        select: { productId: true, quantity: true },
      });
      const sold = new Map<string, number>();
      for (const s of sales) sold.set(s.productId, (sold.get(s.productId) || 0) + s.quantity);

      const out = rows.map((r: any) => {
        const p: any = products.find((x: any) => x.id === r.productId);
        const stock = Number(p?.openingStock ?? r.stockAtAlert) || 0;
        const limit = p ? alertLimitFor(p, storeDefault) : r.limitAtAlert;
        const daily = (sold.get(r.productId) || 0) / 30;
        const suggested = Math.max(1, Math.ceil(daily * 14 + (limit || 0) - stock));
        return {
          ...r,
          stock,
          limit,
          unit: p?.unit || null,
          costPrice: p?.costPrice ?? null,
          module: p?.module || null,
          suggestedQty: suggested,
        };
      });
      res.json(out);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/stock-alerts/read-all', async (_req: Request, res: Response) => {
    try {
      const r = await (db as any).stockAlert.updateMany({ where: { status: 'open', readAt: null }, data: { readAt: new Date() } });
      res.json({ ok: true, updated: r.count });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/stock-alerts/:id/:action', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const action = String(req.params.action);
      let data: any;
      if (action === 'read') data = { readAt: new Date() };
      else if (action === 'dismiss') data = { status: 'dismissed', readAt: new Date() };
      else if (action === 'snooze') {
        const hours = Math.min(24 * 30, Math.max(1, Number(req.body?.hours) || 24));
        data = { snoozedUntil: new Date(Date.now() + hours * 60 * 60 * 1000), readAt: new Date() };
      } else return res.status(400).json({ error: `Unknown action "${action}"` });
      const r = await (db as any).stockAlert.updateMany({ where: { id }, data });
      if (r.count === 0) return res.status(404).json({ error: 'Alert not found' });
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/stock-batches', async (req: Request, res: Response) => {
    try {
      const productId = req.query.productId as string | undefined;
      const openOnly = req.query.open === '1';
      const rows = await (db as any).stockBatch.findMany({
        where: { ...(productId ? { productId } : {}), ...(openOnly ? { remaining: { gt: 0 } } : {}) },
        orderBy: { receivedAt: 'asc' },
      });
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Vendors, Vendor Ledger & Purchase Bills ──
  // currentBalance is the running payable and only ever changes together with a
  // VendorTransaction row, inside one database transaction.

  const signedVendorAmount = (type: string, amount: number) => (type === 'PAYMENT' ? -amount : amount);

  const vendorData = (b: any) => ({
    name: String(b.name || b.companyName || 'Unnamed Vendor'),
    companyName: toOptionalString(b.companyName),
    contactPerson: toOptionalString(b.contactPerson),
    phone: toOptionalString(b.phone),
    email: toOptionalString(b.email),
    address: toOptionalString(b.address),
    category: toOptionalString(b.category),
    notes: toOptionalString(b.notes),
    ...(b.creditDays !== undefined && b.creditDays !== null && b.creditDays !== ''
      ? { creditDays: Math.max(0, Math.round(Number(b.creditDays) || 0)) }
      : {}),
  });

  // Payables aging: unpaid bills by age (payments settle the oldest first), overdue past credit days
  app.get('/api/vendors/aging', async (_req: Request, res: Response) => {
    try {
      const vendors = await db.vendor.findMany({ where: { archivedAt: null }, include: { transactions: true } });
      const now = new Date();
      res.json(
        vendors.map((v: any) => ({
          vendorId: v.id,
          ...computeKhataAging(
            v.transactions.map((t: any) => {
              // Bills and positive adjustments add to what we owe; payments and credits reduce it
              const owed = t.type === 'BILL' || (t.type === 'ADJUSTMENT' && Number(t.amount) >= 0);
              return { id: t.id, type: owed ? 'DEBIT' : 'CREDIT', amount: Math.abs(Number(t.amount) || 0), date: t.date };
            }),
            v.creditDays,
            { now, balance: Number(v.currentBalance || 0), openedAt: v.createdAt }
          ),
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/vendors', async (_req: Request, res: Response) => {
    try {
      res.json(await (db as any).vendor.findMany({ orderBy: { createdAt: 'desc' } }));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/vendors', async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const opening = round2(Number(b.openingBalance || 0));
      const vendor = await db.$transaction(async (tx: any) => {
        const existing = b.id ? await tx.vendor.findUnique({ where: { id: String(b.id) } }) : null;
        // One active supplier per name: purchases and returns find suppliers by name too
        const name = String(b.name || b.companyName || existing?.name || '').trim().toLowerCase();
        if (name) {
          const others = await tx.vendor.findMany({ where: { archivedAt: null }, select: { id: true, name: true } });
          const clash = others.find((v: any) => v.id !== (existing?.id || b.id) && String(v.name || '').trim().toLowerCase() === name);
          if (clash) throw Object.assign(new Error(`A supplier named "${clash.name}" already exists.`), { status: 409, existingId: clash.id });
        }
        if (existing) {
          const updated = await tx.vendor.update({
            where: { id: existing.id },
            data: {
              ...vendorData({ ...existing, ...b }),
              ...(b.openingBalance !== undefined ? { openingBalance: opening } : {}),
            },
          });
          // A changed opening balance moves the balance through the ledger, so the change is on record
          const shift = b.openingBalance !== undefined ? round2(opening - (existing.openingBalance || 0)) : 0;
          if (Math.abs(shift) >= 0.01) {
            await postVendorTransaction(tx, {
              vendorId: existing.id,
              type: 'ADJUSTMENT',
              amount: shift,
              description: `Opening balance changed: ${(existing.openingBalance || 0).toLocaleString()} → ${opening.toLocaleString()}`,
              createdBy: requestUser(req)?.name,
            });
            return tx.vendor.findUnique({ where: { id: existing.id } });
          }
          return updated;
        }
        const created = await tx.vendor.create({
          data: { ...(b.id ? { id: String(b.id) } : {}), ...vendorData(b), openingBalance: opening, currentBalance: 0 },
        });
        if (Math.abs(opening) >= 0.01) {
          await postVendorTransaction(tx, {
            id: `vtx_open_${created.id}`,
            vendorId: created.id,
            type: 'ADJUSTMENT',
            amount: opening,
            description: 'Opening balance',
            createdBy: requestUser(req)?.name,
          });
          return tx.vendor.findUnique({ where: { id: created.id } });
        }
        return created;
      });
      res.json(vendor);
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err.message, ...(err?.existingId ? { existingId: err.existingId } : {}) });
    }
  });

  app.delete('/api/vendors/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const vendor = await db.vendor.findUnique({ where: { id } });
      if (!vendor) return res.json({ success: true });
      if (Math.abs(Number(vendor.currentBalance || 0)) >= 0.01) {
        return res.status(409).json({
          error: `${vendor.name} still has a balance of PKR ${Number(vendor.currentBalance).toLocaleString()}. Settle it before removing the supplier.`,
        });
      }
      const history =
        (await db.vendorTransaction.count({ where: { vendorId: id } })) +
        (await db.purchaseBill.count({ where: { vendorId: id } })) +
        (await db.stockMovement.count({ where: { vendorId: id } }));
      if (history > 0) {
        // Keep the ledger, bills and receipts; just hide the supplier
        const archived = await db.vendor.update({ where: { id }, data: { archivedAt: new Date() } });
        return res.json({ success: true, archived: true, vendor: archived });
      }
      await db.vendor.delete({ where: { id } });
      res.json({ success: true, archived: false });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/vendor-transactions', async (req: Request, res: Response) => {
    try {
      const vendorId = req.query.vendorId as string | undefined;
      res.json(
        await (db as any).vendorTransaction.findMany({
          where: vendorId ? { vendorId } : {},
          orderBy: { date: 'desc' },
        })
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * Mark purchase bills paid by a supplier payment: the bill the user picked first, then the
   * oldest unpaid bills, until the payment is used up. Whatever is left is an advance.
   */
  async function allocatePaymentToBills(tx: any, vendorId: string, amount: number, preferredBillId?: string | null) {
    let left = round2(amount);
    const out: { billId: string; billNumber: string; amount: number }[] = [];
    if (!(left > 0)) return out;
    const bills = (await tx.purchaseBill.findMany({ where: { vendorId } }))
      .filter((b: any) => round2(Number(b.grandTotal || 0) - Number(b.paidAmount || 0)) > 0)
      .sort((a: any, b: any) =>
        a.id === preferredBillId ? -1 : b.id === preferredBillId ? 1 : String(a.billDate).localeCompare(String(b.billDate)) || +new Date(a.createdAt) - +new Date(b.createdAt)
      );
    for (const bill of bills) {
      if (left <= 0) break;
      const due = round2(Number(bill.grandTotal || 0) - Number(bill.paidAmount || 0));
      const pay = Math.min(due, left);
      const paid = round2(Number(bill.paidAmount || 0) + pay);
      await tx.purchaseBill.update({
        where: { id: bill.id },
        data: { paidAmount: paid, paymentStatus: paid >= Number(bill.grandTotal || 0) - 0.005 ? 'paid' : 'partial' },
      });
      out.push({ billId: bill.id, billNumber: bill.billNumber, amount: pay });
      left = round2(left - pay);
    }
    return out;
  }

  /** Post a ledger entry and move the vendor's running balance atomically (idempotent by id). */
  async function postVendorTransaction(tx: any, t: any) {
    if (t.id) {
      const existing = await tx.vendorTransaction.findUnique({ where: { id: String(t.id) } });
      if (existing) return { transaction: existing, vendor: await tx.vendor.findUnique({ where: { id: existing.vendorId } }) };
    }
    const vendor = await tx.vendor.findUnique({ where: { id: String(t.vendorId) } });
    if (!vendor) throw Object.assign(new Error(`Vendor ${t.vendorId} not found`), { status: 404 });
    const type = ['BILL', 'PAYMENT', 'ADJUSTMENT'].includes(t.type) ? t.type : 'BILL';
    const amount = Number(t.amount || 0);
    const balanceAfter = (vendor.currentBalance || 0) + signedVendorAmount(type, amount);
    const transaction = await tx.vendorTransaction.create({
      data: {
        ...(t.id ? { id: String(t.id) } : {}),
        vendorId: vendor.id,
        type,
        amount,
        balanceAfter,
        description: toOptionalString(t.description),
        billId: toOptionalString(t.billId),
        paymentMethod: toOptionalString(t.paymentMethod),
        createdBy: toOptionalString(t.createdBy),
        ...(t.date ? { date: new Date(t.date) } : {}),
      },
    });
    const updatedVendor = await tx.vendor.update({ where: { id: vendor.id }, data: { currentBalance: balanceAfter } });
    return { transaction, vendor: updatedVendor };
  }

  app.post('/api/vendor-transactions', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      if (body.type === 'PAYMENT' && !(Number(body.amount) > 0)) {
        return res.status(400).json({ error: 'Enter a payment amount greater than zero.' });
      }
      const result = await db.$transaction(async (tx: any) => {
        const isNew = !body.id || !(await tx.vendorTransaction.findUnique({ where: { id: String(body.id) } }));
        const posted = await postVendorTransaction(tx, { ...body, createdBy: body.createdBy || requestUser(req)?.name });
        let allocations: { billId: string; billNumber: string; amount: number }[] = [];
        if (isNew && body.type === 'PAYMENT') {
          allocations = await allocatePaymentToBills(tx, String(body.vendorId), Number(posted.transaction.amount) || 0, toOptionalString(body.billId));
        }
        // Paid in cash today: the money leaves the drawer (a late sync of an older payment does not)
        const today = new Date().toDateString();
        if (
          isNew &&
          body.type === 'PAYMENT' &&
          String(body.paymentMethod || '').toLowerCase() === 'cash' &&
          new Date(posted.transaction.date).toDateString() === today
        ) {
          await drawerCashOut(tx, Number(posted.transaction.amount) || 0);
        }
        return { ...posted, allocations };
      });
      res.json(result);
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  const billData = (b: any) => ({
    billNumber: String(b.billNumber || '').trim(),
    vendorId: toOptionalString(b.vendorId),
    vendorName: String(b.vendorName || 'Supplier'),
    vendorPhone: toOptionalString(b.vendorPhone),
    billDate: String(b.billDate || new Date().toISOString().slice(0, 10)),
    lines: typeof b.lines === 'string' ? b.lines : JSON.stringify(Array.isArray(b.lines) ? b.lines : []),
    subtotal: Number(b.subtotal || 0),
    discountAmount: Number(b.discountAmount || 0),
    taxAmount: Number(b.taxAmount || 0),
    freightAmount: Number(b.freightAmount || 0),
    grandTotal: Number(b.grandTotal || 0),
    paidAmount: Number(b.paidAmount || 0),
    paymentMode: String(b.paymentMode || 'cash'),
    paymentStatus: String(b.paymentStatus || 'unpaid'),
    notes: toOptionalString(b.notes),
    createdBy: toOptionalString(b.createdBy),
    ...(b.createdAt ? { createdAt: new Date(b.createdAt) } : {}),
  });

  const parseBill = (row: any) => {
    if (!row) return row;
    let lines: any[] = [];
    try {
      lines = JSON.parse(row.lines || '[]');
    } catch {
      lines = [];
    }
    return { ...row, lines };
  };

  app.get('/api/purchase-bills', async (_req: Request, res: Response) => {
    try {
      const rows = await (db as any).purchaseBill.findMany({ orderBy: { createdAt: 'desc' } });
      res.json(rows.map(parseBill));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/purchase-bills', async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const data = billData(b);
      if (!data.billNumber) return res.status(400).json({ error: 'Bill number is required' });

      const sameNumber = await (db as any).purchaseBill.findUnique({ where: { billNumber: data.billNumber } });
      if (sameNumber && sameNumber.id !== b.id) {
        return res.status(409).json({ error: `Purchase bill #${data.billNumber} already exists`, code: 'DUPLICATE_BILL' });
      }
      const existing = b.id ? await (db as any).purchaseBill.findUnique({ where: { id: String(b.id) } }) : null;
      const saved = existing
        ? await (db as any).purchaseBill.update({ where: { id: existing.id }, data })
        : await (db as any).purchaseBill.create({ data: { ...(b.id ? { id: String(b.id) } : {}), ...data } });
      res.json(parseBill(saved));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * Receive a purchase bill atomically: the bill, its stock-in entries (with size split, batch,
   * expiry, landed cost), the vendor ledger rows and retail price updates are written in ONE
   * transaction — all or nothing. Idempotent by bill id (a retry returns the stored bill).
   * Body: { bill, vendor?, movements[], vendorTransactions[], productUpdates[] }.
   */
  app.post('/api/purchase-bills/receive', async (req: Request, res: Response) => {
    try {
      const { bill, vendor, movements = [], vendorTransactions = [], productUpdates = [] } = req.body || {};
      if (!bill?.id) return res.status(400).json({ error: 'Bill id is required' });
      const data = billData(bill);
      if (!data.billNumber) return res.status(400).json({ error: 'Bill number is required' });
      const by = toOptionalString(bill.createdBy) || requestUser(req)?.name || null;

      const result = await db.$transaction(async (tx: any) => {
        const existing = await tx.purchaseBill.findUnique({ where: { id: String(bill.id) } });
        if (existing) return { bill: parseBill(existing), alreadyReceived: true };

        const sameNumber = await tx.purchaseBill.findUnique({ where: { billNumber: data.billNumber } });
        if (sameNumber) {
          throw Object.assign(new Error(`Purchase bill #${data.billNumber} already exists`), { status: 409, code: 'DUPLICATE_BILL' });
        }

        // Vendor typed in on the bill may not have reached the backend yet
        if (vendor?.id && !(await tx.vendor.findUnique({ where: { id: String(vendor.id) } }))) {
          const opening = Number(vendor.openingBalance || 0);
          await tx.vendor.create({ data: { id: String(vendor.id), ...vendorData(vendor), openingBalance: opening, currentBalance: opening } });
        }

        const saved = await tx.purchaseBill.create({ data: { id: String(bill.id), ...data, createdBy: by } });

        const createdMovements = [];
        for (const m of Array.isArray(movements) ? movements : []) {
          createdMovements.push(await createMovementTx(tx, { ...m, type: 'in', createdBy: m.createdBy || by }));
        }
        const ledger = [];
        for (const t of Array.isArray(vendorTransactions) ? vendorTransactions : []) {
          ledger.push((await postVendorTransaction(tx, { ...t, createdBy: t.createdBy || by })).transaction);
        }
        for (const u of Array.isArray(productUpdates) ? productUpdates : []) {
          if (!u?.id || !(Number(u.price) > 0)) continue;
          await tx.product.updateMany({ where: { id: String(u.id) }, data: { price: Number(u.price) } });
        }
        if (data.paymentMode === 'cash' && data.paidAmount > 0) {
          await drawerCashOut(tx, Math.min(data.paidAmount, data.grandTotal || data.paidAmount));
        }
        return { bill: parseBill(saved), movements: createdMovements, ledger };
      });

      res.json(result);
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
  });

  /**
   * Catch-up import of vendor data held in the renderer's localStorage (first run after
   * upgrade, or entries written while the backend was unreachable). Inserts only what the
   * server does not have. Ledger rows for vendors created in this same import are stored
   * as-is (the vendor's balance already includes them); rows for vendors the server already
   * had are posted normally so the running balance moves.
   */
  app.post('/api/vendors/import', async (req: Request, res: Response) => {
    try {
      const { vendors = [], transactions = [], bills = [] } = req.body || {};
      const summary = await db.$transaction(async (tx: any) => {
        const created = new Set<string>();
        let txCount = 0;
        let billCount = 0;

        for (const v of Array.isArray(vendors) ? vendors : []) {
          if (!v?.id) continue;
          const exists = await tx.vendor.findUnique({ where: { id: String(v.id) } });
          if (exists) continue;
          const opening = Number(v.openingBalance || 0);
          await tx.vendor.create({
            data: {
              id: String(v.id),
              ...vendorData(v),
              openingBalance: opening,
              currentBalance: Number(v.currentBalance ?? opening),
              ...(v.createdAt ? { createdAt: new Date(v.createdAt) } : {}),
            },
          });
          created.add(String(v.id));
        }

        const sortedTx = (Array.isArray(transactions) ? [...transactions] : []).sort(
          (a: any, b: any) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime()
        );
        for (const t of sortedTx) {
          if (!t?.id || !t.vendorId) continue;
          const exists = await tx.vendorTransaction.findUnique({ where: { id: String(t.id) } });
          if (exists) continue;
          const vendorExists = await tx.vendor.findUnique({ where: { id: String(t.vendorId) } });
          if (!vendorExists) continue;
          if (created.has(String(t.vendorId))) {
            await tx.vendorTransaction.create({
              data: {
                id: String(t.id),
                vendorId: String(t.vendorId),
                type: String(t.type || 'BILL'),
                amount: Number(t.amount || 0),
                balanceAfter: Number(t.balanceAfter || 0),
                description: toOptionalString(t.description),
                billId: toOptionalString(t.billId),
                paymentMethod: toOptionalString(t.paymentMethod),
                ...(t.date ? { date: new Date(t.date) } : {}),
              },
            });
          } else {
            await postVendorTransaction(tx, t);
          }
          txCount++;
        }

        for (const b of Array.isArray(bills) ? bills : []) {
          if (!b?.id || !b.billNumber) continue;
          const exists = await tx.purchaseBill.findUnique({ where: { id: String(b.id) } });
          if (exists) continue;
          const data = billData(b);
          const numberTaken = await tx.purchaseBill.findUnique({ where: { billNumber: data.billNumber } });
          await tx.purchaseBill.create({
            data: { id: String(b.id), ...data, ...(numberTaken ? { billNumber: `${data.billNumber}-${String(b.id).slice(-4)}` } : {}) },
          });
          billCount++;
        }

        return { vendors: created.size, transactions: txCount, bills: billCount };
      });
      res.json({ ok: true, imported: summary });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Stock In / Stock Out PIN lock (its own routes; the PIN hash never leaves the backend) ──
  registerStockLockRoutes(app, db);

  // ── Settings ──
  app.get('/api/settings/:key', async (req: Request, res: Response) => {
    try {
      const key = String(req.params.key);
      if (isPrivateSettingKey(key)) {
        res.status(403).json({ error: 'This setting is not readable here.', code: 'FORBIDDEN' });
        return;
      }
      const setting = await db.appSetting.findUnique({ where: { key } });
      res.json(setting ? JSON.parse(setting.value) : null);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/settings/:key', async (req: Request, res: Response) => {
    try {
      const key = String(req.params.key);
      if (isPrivateSettingKey(key)) {
        res.status(403).json({ error: 'This setting can only be changed from Admin Settings.', code: 'FORBIDDEN' });
        return;
      }
      const setting = await db.appSetting.upsert({
        where: { key },
        create: { key, value: JSON.stringify(req.body) },
        update: { value: JSON.stringify(req.body) },
      });
      if (key === LOW_STOCK_DEFAULT_SETTING) {
        await evaluateStockAlerts(db).catch((e: any) => console.warn('[StockAlert]', e));
      }
      res.json(JSON.parse(setting.value));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Kitchen KDS ──
  app.get('/api/kitchen/tickets', async (_req: Request, res: Response) => {
    try {
      const tickets = await db.kitchenTicket.findMany({
        where: { status: { in: ['pending', 'cooking', 'ready'] } },
        include: { order: { include: { lines: true } } },
        orderBy: { createdAt: 'asc' },
      });
      res.json(tickets);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/kitchen/tickets', async (req: Request, res: Response) => {
    try {
      const { customerName, orderType, lines } = req.body;

      const rawLines = Array.isArray(lines) ? lines : [];
      const orderLines = await Promise.all(
        rawLines.map(async (l: any) => {
          let validProductId: string | null = null;
          const candidateId =
            l.productId ||
            (l.id && !String(l.id).startsWith('item_') && !String(l.id).startsWith('line_')
              ? String(l.id)
              : null);

          if (candidateId) {
            try {
              const productExists = await db.product.findUnique({
                where: { id: candidateId },
                select: { id: true },
              });
              if (productExists) {
                validProductId = productExists.id;
              }
            } catch {
              validProductId = null;
            }
          }

          return {
            productId: validProductId,
            name: l.name || 'Rush Order Item',
            unitPrice: Number(l.unitPrice) || 0,
            quantity: Number(l.quantity) || 1,
            variantLabel: l.variantLabel || null,
            notes: l.notes || null,
          };
        })
      );

      const order = await db.order.create({
        data: {
          module: 'fastfood',
          orderType: (orderType || 'dine-in').toLowerCase(),
          customerName: customerName || 'Rush / Manual Kitchen Ticket',
          totalAmount: 0,
          stage: 'kot',
          isSynced: true,
          updatedAt: new Date(),
          lines: {
            create: orderLines,
          },
        },
        include: { lines: true },
      });

      const ticket = await db.kitchenTicket.create({
        data: {
          orderId: order.id,
          orderType: orderType ? String(orderType).toUpperCase() : 'DINE-IN',
          status: 'pending',
          notes: customerName || null,
        },
        include: { order: { include: { lines: true } } },
      });

      res.status(201).json(ticket);
    } catch (err: any) {
      console.error('[API POST /api/kitchen/tickets] Error:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/kitchen/tickets/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      await db.kitchenTicket.delete({
        where: { id },
      });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/kitchen/tickets/:id/status', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const { status } = req.body;
      const ticket = await db.kitchenTicket.update({
        where: { id },
        data: { status, updatedAt: new Date() },
      });
      res.json(ticket);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Customer Khata (Ledger) ──
  // Writes are idempotent on the client's ids (accounts and ledger entries) because the till posts
  // them directly and may also replay them from its sync queue. The balance only ever moves through
  // ledger entries, so a profile edit can never rewrite what a customer owes.
  const khataProfile = (b: any) => {
    const out: Record<string, unknown> = {};
    if (b.name !== undefined) out.name = String(b.name || '').trim() || 'Unnamed Customer';
    for (const k of ['phone', 'address', 'cnic', 'note']) if (b[k] !== undefined) out[k] = toOptionalStr(b[k]);
    if (b.customerType !== undefined) {
      out.customerType = ['wholesale', 'employee'].includes(b.customerType) ? b.customerType : 'retail';
    }
    if (b.creditLimit !== undefined) out.creditLimit = Math.max(0, Number(b.creditLimit) || 0);
    if (b.dueDays !== undefined) out.dueDays = Math.max(0, Math.round(Number(b.dueDays) || 0));
    return out;
  };
  const presentKhataTx = (t: any) => (t ? { ...t, createdAt: t.date } : t);
  /** Another account already using this phone number, if any (a phone identifies one customer). */
  const khataWithPhone = async (phone: unknown, exceptId?: string | null) => {
    const wanted = normalizePhone(phone);
    if (wanted.length < 7) return null;
    const all = await db.customerKhata.findMany({ where: { phone: { not: null } }, select: { id: true, name: true, phone: true } });
    return all.find((k: any) => k.id !== exceptId && normalizePhone(k.phone) === wanted) || null;
  };

  app.get('/api/khata', async (_req: Request, res: Response) => {
    try {
      const khatas = await db.customerKhata.findMany({
        include: { entries: { orderBy: { date: 'desc' }, take: 10 } },
        orderBy: { updatedAt: 'desc' },
      });
      res.json(khatas);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/khata', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as any;
      const id = toOptionalStr(body.id);
      if (id) {
        const existing = await db.customerKhata.findUnique({ where: { id } });
        if (existing) return res.json(existing);
      }
      const clash = await khataWithPhone(body.phone, id);
      if (clash) {
        return res.status(409).json({ error: `Phone ${body.phone} already belongs to customer "${clash.name}".`, existingId: clash.id });
      }
      const openingDebt = round2(Number(body.currentDebt) || 0);
      const khata = await db.$transaction(async (tx: any) => {
        const created = await tx.customerKhata.create({
          data: {
            ...(id ? { id } : {}),
            name: 'Unnamed Customer',
            creditLimit: 50000,
            ...khataProfile(body),
            currentDebt: openingDebt,
            updatedAt: new Date(),
          },
        });
        // The opening balance is a ledger line of its own, so the passbook adds up to the balance
        if (openingDebt !== 0) {
          await tx.khataTransaction.create({
            data: {
              id: `ktx_open_${created.id}`,
              khataId: created.id,
              type: openingDebt > 0 ? 'DEBIT' : 'CREDIT',
              amount: Math.abs(openingDebt),
              balanceAfter: openingDebt,
              description: 'Opening balance',
              paymentMethod: 'opening',
            },
          });
        }
        return created;
      });
      res.json(khata);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/khata/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const existing = await db.customerKhata.findUnique({ where: { id } });
      if (!existing) return res.status(404).json({ error: 'Khata account not found' });
      if ((req.body || {}).phone !== undefined) {
        const clash = await khataWithPhone(req.body.phone, id);
        if (clash) return res.status(409).json({ error: `Phone ${req.body.phone} already belongs to customer "${clash.name}".`, existingId: clash.id });
      }
      const khata = await db.customerKhata.update({
        where: { id },
        data: { ...khataProfile(req.body || {}), updatedAt: new Date() },
      });
      res.json(khata);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/khata/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const existing = await db.customerKhata.findUnique({ where: { id } });
      if (!existing) return res.json({ success: true });
      if (Math.abs(Number(existing.currentDebt || 0)) >= 0.01) {
        return res.status(409).json({
          error: `This account still has a balance of PKR ${Number(existing.currentDebt).toLocaleString()}. Settle it before deleting.`,
        });
      }
      await db.customerKhata.delete({ where: { id } });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Receivables aging: unpaid udhaar by age (FIFO), overdue against each customer's credit term
  app.get('/api/khata/aging', async (_req: Request, res: Response) => {
    try {
      const khatas = await db.customerKhata.findMany({ include: { entries: true } });
      const now = new Date();
      res.json(
        khatas.map((k: any) => ({
          khataId: k.id,
          ...computeKhataAging(
            k.entries.map((e: any) => ({ id: e.id, reversalOf: e.reversalOf, type: e.type, amount: e.amount, date: e.date })),
            k.dueDays,
            { now, balance: Number(k.currentDebt || 0), openedAt: k.createdAt }
          ),
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/khata/:id/transactions', async (req: Request, res: Response) => {
    try {
      const entries = await db.khataTransaction.findMany({
        where: { khataId: String(req.params.id) },
        orderBy: { date: 'desc' },
      });
      const reversedBy = new Map<string, string>();
      for (const e of entries as any[]) if (e.reversalOf) reversedBy.set(e.reversalOf, e.id);
      res.json(entries.map((e: any) => ({ ...presentKhataTx(e), reversedBy: reversedBy.get(e.id) || null })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/khata/:id/transaction', async (req: Request, res: Response) => {
    try {
      const khataId = String(req.params.id);
      const body = (req.body || {}) as any;
      const entryId = toOptionalStr(body.id);
      const type = String(body.type || '').toUpperCase();
      const amount = round2(Number(body.amount));
      if (type !== 'DEBIT' && type !== 'CREDIT') {
        return res.status(400).json({ error: 'Entry type must be DEBIT or CREDIT.' });
      }
      if (!(amount > 0)) {
        return res.status(400).json({ error: 'Amount must be greater than zero.' });
      }

      const reversalOf = toOptionalStr(body.reversalOf);
      const refuse = (status: number, message: string) => {
        const e: any = new Error(message);
        e.status = status;
        return e;
      };

      const entry = await db.$transaction(async (tx: any) => {
        if (entryId) {
          const dup = await tx.khataTransaction.findUnique({ where: { id: entryId } });
          if (dup) return dup; // already applied: a retry must not move the balance again
        }
        const current = await tx.customerKhata.findUnique({ where: { id: khataId } });
        if (!current) throw refuse(404, 'Khata account not found');

        // A correction cancels one earlier manual entry with the opposite entry of the same amount.
        // Entries made by a sale or a sales return are corrected through a sales return instead.
        let original: any = null;
        if (reversalOf) {
          original = await tx.khataTransaction.findUnique({ where: { id: reversalOf } });
          if (!original || original.khataId !== khataId) throw refuse(404, 'The entry to reverse was not found on this account.');
          if (original.reversalOf) throw refuse(409, 'A reversal entry cannot itself be reversed.');
          if (original.orderId) throw refuse(409, 'This entry belongs to a sale or a return. Use Sales Return to correct it.');
          const already = await tx.khataTransaction.findFirst({ where: { reversalOf } });
          if (already) throw refuse(409, 'This entry has already been reversed.');
          const expectType = original.type === 'DEBIT' ? 'CREDIT' : 'DEBIT';
          if (type !== expectType || Math.abs(amount - Number(original.amount)) > 0.009) {
            throw refuse(400, 'A reversal must be the opposite entry for the same amount.');
          }
        }
        const newDebt = round2(Number(current.currentDebt || 0) + (type === 'DEBIT' ? amount : -amount));
        const created = await tx.khataTransaction.create({
          data: {
            ...(entryId ? { id: entryId } : {}),
            khataId,
            type,
            amount,
            balanceAfter: newDebt,
            description: toOptionalStr(body.description),
            paymentMethod: toOptionalStr(body.paymentMethod),
            orderId: reversalOf ? null : toOptionalStr(body.orderId),
            reversalOf,
            ...(body.createdAt ? { date: new Date(body.createdAt) } : {}),
          },
        });
        await tx.customerKhata.update({
          where: { id: khataId },
          data: { currentDebt: newDebt, updatedAt: new Date() },
        });
        // Cash received against udhaar is cash in the drawer. An entry made on an earlier day
        // (synced late) belongs to that day's drawer, not today's.
        const when = new Date(created.date);
        const today = new Date();
        const sameDay = when.toDateString() === today.toDateString();
        if (type === 'CREDIT' && !reversalOf && String(body.paymentMethod || '').toLowerCase() === 'cash' && sameDay) {
          const drawer = await todaysDrawer(tx);
          if (drawer) {
            await tx.cashDrawer.update({ where: { id: drawer.id }, data: { cashIn: Number(drawer.cashIn || 0) + amount } });
          }
        }
        // Reversing a cash payment taken today takes it back out of today's drawer
        if (
          original &&
          original.type === 'CREDIT' &&
          String(original.paymentMethod || '').toLowerCase() === 'cash' &&
          new Date(original.date).toDateString() === today.toDateString()
        ) {
          const drawer = await todaysDrawer(tx);
          if (drawer) {
            await tx.cashDrawer.update({ where: { id: drawer.id }, data: { cashIn: Math.max(0, Number(drawer.cashIn || 0) - amount) } });
          }
        }
        return created;
      });

      res.json(presentKhataTx(entry));
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err.message });
    }
  });

  // ── Quotations / Estimates ──
  // Upserts are keyed on the client's id (offline-first tills re-post freely). A converted
  // quotation is a record of a sale: it can no longer be edited, re-opened or deleted.
  const presentQuotation = (q: any) => {
    if (!q) return q;
    let lines: unknown = [];
    try {
      lines = JSON.parse(q.lines || '[]');
    } catch {
      lines = [];
    }
    let sales: unknown = [];
    try {
      sales = JSON.parse(q.sales || '[]');
    } catch {
      sales = [];
    }
    return {
      ...q,
      lines,
      sales,
      convertedAt: q.convertedAt instanceof Date ? q.convertedAt.toISOString() : q.convertedAt,
      validUntil: q.validUntil instanceof Date ? q.validUntil.toISOString() : q.validUntil,
      createdAt: q.createdAt instanceof Date ? q.createdAt.toISOString() : q.createdAt,
      updatedAt: q.updatedAt instanceof Date ? q.updatedAt.toISOString() : q.updatedAt,
    };
  };
  const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'rejected', 'revised', 'partial', 'converted', 'expired'];

  app.get('/api/quotations', async (_req: Request, res: Response) => {
    try {
      const rows = await db.quotation.findMany({ orderBy: { createdAt: 'desc' } });
      res.json(rows.map(presentQuotation));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/quotations', async (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as any;
      const id = toOptionalStr(b.id);
      if (!id) return res.status(400).json({ error: 'Quotation id is required.' });
      if (!String(b.customerName || '').trim()) return res.status(400).json({ error: 'Customer name is required.' });
      if (!Array.isArray(b.lines) || b.lines.length === 0) return res.status(400).json({ error: 'Add at least one item.' });
      const validUntil = new Date(b.validUntil);
      if (Number.isNaN(validUntil.getTime())) return res.status(400).json({ error: 'Invalid validity date.' });

      const existing = await db.quotation.findUnique({ where: { id } });
      if (existing?.status === 'converted') {
        // Already a sale: answer with what is stored instead of letting a stale copy overwrite it
        return res.status(409).json({ error: `Quotation ${existing.quoteNumber} is already converted to a sale.`, quotation: presentQuotation(existing) });
      }
      // Partly sold: its items and sales are a record now; only the advance on it can still change
      if (existing?.status === 'partial') {
        const saved = await db.quotation.update({
          where: { id },
          data: {
            advanceAmount: Math.max(Number(existing.advanceAmount || 0), Number(b.advanceAmount) || 0),
            advanceKhataId: toOptionalStr(b.advanceKhataId) || existing.advanceKhataId,
            updatedAt: new Date(),
          },
        });
        return res.json(presentQuotation(saved));
      }
      // A newer copy on the server wins over an older re-post from another till
      if (existing && b.updatedAt && new Date(b.updatedAt).getTime() < new Date(existing.updatedAt).getTime()) {
        return res.json(presentQuotation(existing));
      }

      const status =
        QUOTE_STATUSES.includes(b.status) && b.status !== 'converted' && b.status !== 'partial'
          ? b.status
          : b.status === 'partial' || b.status === 'converted'
            ? 'accepted' // sold offline before it reached the backend: the sales follow via /convert
            : 'draft';
      const data = {
        quoteNumber: String(b.quoteNumber || id),
        module: b.module === 'fastfood' ? 'fastfood' : 'minimart',
        customerName: String(b.customerName).trim(),
        customerPhone: toOptionalStr(b.customerPhone),
        customerAddress: toOptionalStr(b.customerAddress),
        lines: JSON.stringify(b.lines),
        subtotal: Number(b.subtotal) || 0,
        discountPercent: Number(b.discountPercent) || 0,
        discountAmount: Number(b.discountAmount) || 0,
        taxAmount: b.taxAmount === undefined || b.taxAmount === null ? null : Number(b.taxAmount) || 0,
        totalAmount: Number(b.totalAmount) || 0,
        validUntil,
        notes: toOptionalStr(b.notes),
        terms: toOptionalStr(b.terms),
        status,
        revisionOf: toOptionalStr(b.revisionOf),
        advanceAmount: Math.max(0, Number(b.advanceAmount) || 0),
        advanceKhataId: toOptionalStr(b.advanceKhataId),
        updatedAt: b.updatedAt ? new Date(b.updatedAt) : new Date(),
      };
      // Quote numbers are unique. A new quote made offline on another counter with a number that is
      // already used gets the next free one; renaming an existing quote onto a used number is refused.
      const numbers = await db.quotation.findMany({ select: { id: true, quoteNumber: true } });
      if (numbers.some((o: any) => o.id !== id && sameQuoteNumber(o.quoteNumber, data.quoteNumber))) {
        if (existing) {
          return res.status(409).json({ error: `Quote number ${data.quoteNumber} is already used by another quotation.` });
        }
        data.quoteNumber = nextQuoteNumber(numbers.map((o: any) => o.quoteNumber));
      }
      const saved = await db.quotation.upsert({
        where: { id },
        create: { id, ...data, createdAt: b.createdAt ? new Date(b.createdAt) : new Date() },
        update: data,
      });
      res.json(presentQuotation(saved));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/quotations/:id/convert', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const body = (req.body || {}) as any;
      const orderId = toOptionalStr(body.orderId);
      if (!orderId) return res.status(400).json({ error: 'orderId is required.' });
      const existing = await db.quotation.findUnique({ where: { id } });
      if (!existing) return res.status(404).json({ error: 'Quotation not found' });
      if (['rejected', 'revised'].includes(existing.status)) {
        return res.status(409).json({ error: `Quotation ${existing.quoteNumber} is ${existing.status} and cannot be sold.` });
      }
      const soldLines = Array.isArray(body.lines)
        ? body.lines.map((l: any) => ({ lineIndex: Number(l.lineIndex), qty: Number(l.qty) })).filter((l: any) => Number.isInteger(l.lineIndex))
        : null;
      const result = applyQuotationSale(presentQuotation(existing), orderId, soldLines, body.at || new Date().toISOString());
      if (result.duplicate) return res.json(presentQuotation(existing)); // retry of a sale already recorded
      if (result.error) return res.status(409).json({ error: result.error });
      const q: any = result.quote;
      const saved = await db.quotation.update({
        where: { id },
        data: {
          lines: JSON.stringify(q.lines),
          sales: JSON.stringify(q.sales),
          status: q.status,
          convertedOrderId: q.convertedOrderId,
          convertedAt: q.convertedAt ? new Date(q.convertedAt) : null,
          updatedAt: new Date(),
        },
      });
      res.json(presentQuotation(saved));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/quotations/:id', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const existing = await db.quotation.findUnique({ where: { id } });
      if (!existing) return res.json({ success: true });
      if (existing.status === 'converted' || existing.status === 'partial') {
        return res.status(409).json({ error: `Quotation ${existing.quoteNumber} is linked to a sale and cannot be deleted.` });
      }
      await db.quotation.delete({ where: { id } });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Expenses & Cash Drawer ──
  app.get('/api/expenses', async (_req: Request, res: Response) => {
    try {
      const expenses = await db.expense.findMany({ orderBy: { date: 'desc' } });
      res.json(expenses);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * Record an expense. Idempotent by the app's id (the till posts it straight away and again
   * from its offline queue; it used to be stored twice and counted twice in the P&L).
   * A cash expense paid today leaves today's drawer.
   */
  app.post('/api/expenses', async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const id = toOptionalStr(b.id);
      const amount = round2(parseFloat(b.amount) || 0);
      if (!(amount > 0)) return res.status(400).json({ error: 'Expense amount must be greater than zero.' });
      const expense = await db.$transaction(async (tx: any) => {
        if (id) {
          const existing = await tx.expense.findUnique({ where: { id } });
          if (existing) {
            res.locals.skipActivityLog = true;
            return existing;
          }
        }
        const date = b.date ? new Date(b.date) : new Date();
        const created = await tx.expense.create({
          data: {
            ...(id ? { id } : {}),
            category: b.category || 'Other',
            amount,
            paymentMode: b.paymentMode || 'cash',
            description: b.description || null,
            vendorName: b.vendorName || null,
            receiptNo: b.receiptNo || null,
            createdBy: toOptionalStr(b.createdBy) || requestUser(req)?.name || null,
            date: Number.isNaN(date.getTime()) ? new Date() : date,
          },
        });
        if (String(created.paymentMode).toLowerCase() === 'cash' && new Date(created.date).toDateString() === new Date().toDateString()) {
          const drawer = await todaysDrawer(tx);
          await tx.cashDrawer.update({ where: { id: drawer.id }, data: { cashOut: round2(Number(drawer.cashOut || 0) + amount) } });
        }
        return created;
      });
      res.json(expense);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  /** Today's drawer with its cash sales worked out from today's bills (never stored stale). */
  async function presentDrawer(tx: any, drawer: any) {
    const cashSales = await cashSalesForDay(tx, new Date(drawer.date));
    const expectedCash = round2(Number(drawer.openingFloat || 0) + cashSales + Number(drawer.cashIn || 0) - Number(drawer.cashOut || 0));
    return { ...drawer, cashSales, expectedCash };
  }

  app.get('/api/cash-drawer', async (_req: Request, res: Response) => {
    try {
      const drawer = await todaysDrawer(db);
      res.json(await presentDrawer(db, drawer));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/cash-drawer/action', async (req: Request, res: Response) => {
    try {
      const { type, amount, notes } = req.body || {}; // type: "CASH_IN" | "CASH_OUT" | "CLOSE"
      if (!['CASH_IN', 'CASH_OUT', 'CLOSE'].includes(String(type))) {
        return res.status(400).json({ error: 'Unknown drawer action.' });
      }
      const num = round2(parseFloat(amount) || 0);
      const updated = await db.$transaction(async (tx: any) => {
        // Always today's drawer (the app used to send a local id the backend never had)
        const drawer = await todaysDrawer(tx);
        if (type === 'CASH_IN') {
          return tx.cashDrawer.update({ where: { id: drawer.id }, data: { cashIn: round2(Number(drawer.cashIn || 0) + num), notes: notes ?? drawer.notes } });
        }
        if (type === 'CASH_OUT') {
          return tx.cashDrawer.update({ where: { id: drawer.id }, data: { cashOut: round2(Number(drawer.cashOut || 0) + num), notes: notes ?? drawer.notes } });
        }
        const cashSales = await cashSalesForDay(tx, new Date(drawer.date));
        const expected = round2(Number(drawer.openingFloat || 0) + cashSales + Number(drawer.cashIn || 0) - Number(drawer.cashOut || 0));
        const counted = amount === undefined || amount === null || amount === '' ? expected : num;
        return tx.cashDrawer.update({
          where: { id: drawer.id },
          data: { status: 'closed', cashSales, closingCash: counted, closedAt: new Date(), notes: notes ?? drawer.notes },
        });
      });
      res.json(await presentDrawer(db, updated));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Analytics & Profit/Loss Report ──
  /**
   * Profit & loss for a period (?from=&to= ISO dates; default: all time). Same arithmetic as the
   * Reports screen (src/shared/salesReport.ts): settled sales only, returns by credit-note date,
   * cost of goods from the stock ledger.
   */
  app.get('/api/reports/analytics', async (req: Request, res: Response) => {
    try {
      const from = req.query.from ? new Date(String(req.query.from)) : new Date(2000, 0, 1);
      const to = req.query.to ? new Date(String(req.query.to)) : new Date(8640000000000000);
      const [orders, expenses, products, refunds, movements] = await Promise.all([
        db.order.findMany({ include: { lines: true } }),
        db.expense.findMany(),
        db.product.findMany({ select: { id: true, name: true, costPrice: true, conversionRate: true, primaryUnit: true, packUnits: true } }),
        (db as any).orderRefund.findMany(),
        db.stockMovement.findMany({
          where: { id: { startsWith: 'sale_' } },
          select: { id: true, type: true, quantity: true, unitCost: true, productId: true, reversedAt: true },
        }),
      ]);
      res.json(computeProfitReport({ orders, refunds, expenses, products, movements, start: from, end: to }));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Database Wipe (Clear all records, keep schema) ──
  app.post('/api/database/wipe', async (_req: Request, res: Response) => {
    try {
      await db.$transaction([
        db.kitchenTicket.deleteMany(),
        db.orderItem.deleteMany(),
        db.order.deleteMany(),
        db.product.deleteMany(),
        db.category.deleteMany(),
        db.khataTransaction.deleteMany(),
        db.customerKhata.deleteMany(),
        db.stockMovement.deleteMany(),
        (db as any).vendorTransaction.deleteMany(),
        (db as any).vendor.deleteMany(),
        (db as any).purchaseBill.deleteMany(),
        (db as any).stockBatch.deleteMany(),
        (db as any).batchAllocation.deleteMany(),
        (db as any).stockAlert.deleteMany(),
        (db as any).orderRefund.deleteMany(),
        (db as any).quotation.deleteMany(),
        db.expense.deleteMany(),
        db.cashDrawer.deleteMany(),
        db.syncOutbox.deleteMany(),
      ]);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}

