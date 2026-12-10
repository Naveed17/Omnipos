import { Express, NextFunction, Request, Response } from 'express';
import { getPosDbPath, getPrisma } from '../database/client';

/**
 * Activity log: who did what, and when.
 *
 * Every change made through the local API (POST / PUT / PATCH / DELETE under /api) is recorded
 * after it is answered, with the signed-in user the app sends in the x-omnipos-user header, a
 * plain-language summary, the result (ok / refused / failed) and the key details. Events that
 * never reach the API on their own (sign-in, sign-out, staff accounts, printing) are posted by
 * the app to POST /api/activity-log.
 *
 * Writing the log never blocks or fails the request it describes.
 */

interface LogUser {
  name: string | null;
  role: string | null;
}

export interface ActivityEntry {
  action: string; // e.g. "sale.create"
  entity: string; // e.g. "Sale"
  entityId?: string | null;
  summary: string;
  details?: unknown;
  amount?: number | null;
  status?: 'ok' | 'refused' | 'failed';
  userName?: string | null;
  userRole?: string | null;
  source?: string; // "api" | "app"
  method?: string | null;
  path?: string | null;
  at?: Date;
}

function readUser(req: Request): LogUser {
  const raw = req.header('x-omnipos-user');
  if (!raw) return { name: null, role: null };
  try {
    const parsed = JSON.parse(decodeURIComponent(Buffer.from(raw, 'base64').toString('utf8')));
    return { name: parsed?.name ? String(parsed.name) : null, role: parsed?.role ? String(parsed.role) : null };
  } catch {
    return { name: null, role: null };
  }
}

const SECRET_KEYS = /pass(word)?|pin|secret|token|license|key$|apikey|imageBase64|imageUrl/i;

/** Copy of a request body that is safe and small enough to keep: no secrets, no images, capped. */
function compact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (typeof value !== 'object') return value;
  if (depth > 3) return '[…]';
  if (Array.isArray(value)) {
    const out = value.slice(0, 50).map((v) => compact(v, depth + 1));
    if (value.length > 50) out.push(`… ${value.length - 50} more`);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEYS.test(k)) continue;
    out[k] = compact(v, depth + 1);
  }
  return out;
}

const money = (n: unknown) => `PKR ${Math.round((Number(n) || 0) * 100) / 100}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const qty = (n: unknown) => String(Math.round((Number(n) || 0) * 1000) / 1000);

type Describer = (ctx: {
  req: Request;
  body: any;
  params: Record<string, string>;
  result: any;
  before: any;
}) => Omit<ActivityEntry, 'status' | 'userName' | 'userRole' | 'source' | 'method' | 'path'> | null;

interface RouteRule {
  method: string;
  pattern: RegExp;
  keys: string[];
  describe: Describer;
  /** Load the record as it was before the change (for "old → new" details) */
  loadBefore?: (params: Record<string, string>, body: any) => Promise<any>;
}

const PRODUCT_FIELDS: [string, string][] = [
  ['name', 'Name'],
  ['price', 'Sale price'],
  ['costPrice', 'Cost'],
  ['category', 'Category'],
  ['barcode', 'Barcode'],
  ['skuCode', 'SKU'],
  ['minThreshold', 'Low-stock limit'],
  ['isAvailable', 'Available'],
  ['secondaryPrice', 'Unit price'],
  ['conversionRate', 'Units per pack'],
  ['packUnits', 'Pack sizes'],
];

function productChanges(before: any, after: any): string[] {
  if (!before || !after) return [];
  const out: string[] = [];
  for (const [k, label] of PRODUCT_FIELDS) {
    if (after[k] === undefined) continue;
    const a = before[k] ?? null;
    const b = after[k] ?? null;
    if (String(a) !== String(b)) out.push(`${label}: ${a ?? '—'} → ${b ?? '—'}`);
  }
  return out;
}

function orderLinesText(lines: any[]): string {
  if (!Array.isArray(lines)) return '';
  const parts = lines.slice(0, 6).map((l) => `${qty(l.quantity)} × ${l.name || l.productId || 'item'}${l.variantLabel ? ` (${l.variantLabel})` : ''}`);
  return parts.join(', ') + (lines.length > 6 ? ` +${lines.length - 6} more` : '');
}

const rule = (method: string, path: string, describe: Describer, loadBefore?: RouteRule['loadBefore']): RouteRule => {
  const keys: string[] = [];
  const pattern = new RegExp(
    '^' +
      path.replace(/:([a-zA-Z]+)/g, (_m, k) => {
        keys.push(k);
        return '([^/]+)';
      }) +
      '/?$',
  );
  return { method, pattern, keys, describe, loadBefore };
};

const RULES: RouteRule[] = [
  // ── Sales ──
  rule('POST', '/api/orders', ({ body, result }) => {
    const total = Number(body?.totalAmount ?? result?.totalAmount ?? 0);
    const mode = body?.paymentMode || 'cash';
    return {
      action: 'sale.create',
      entity: 'Sale',
      entityId: result?.id || body?.id,
      amount: total,
      summary: `Sale #${String(result?.id || body?.id || '').slice(-6)} · ${money(total)} (${mode})${body?.customerName ? ` · ${body.customerName}` : ''} — ${orderLinesText(body?.lines)}`,
      details: {
        customer: body?.customerName,
        paymentMode: mode,
        splitPayments: body?.splitPayments,
        discountPercent: body?.discountPercent,
        lines: (body?.lines || []).map((l: any) => ({ name: l.name, qty: l.quantity, price: l.unitPrice, variant: l.variantLabel, unit: l.selectedUnit })),
      },
    };
  }),
  rule('PUT', '/api/orders/:id', ({ params, body }) => ({
    action: 'sale.update',
    entity: 'Sale',
    entityId: params.id,
    summary: `Sale #${params.id.slice(-6)} updated${body?.stage ? ` (stage: ${body.stage})` : ''}`,
    details: compact(body),
  })),
  rule('POST', '/api/orders/:id/refund', ({ params, body, result }) => {
    const refund = result?.refund;
    if (result?.duplicate) return null;
    const amount = Number(refund?.refundAmount ?? body?.refundAmount ?? 0);
    let items: any[] = [];
    try {
      items = refund?.items ? (typeof refund.items === 'string' ? JSON.parse(refund.items) : refund.items) : body?.returnedLines || [];
    } catch {
      items = body?.returnedLines || [];
    }
    return {
      action: body?.replay ? 'refund.sync' : 'refund.create',
      entity: 'Sales Return',
      entityId: refund?.id || params.id,
      amount,
      summary: `Return on sale #${params.id.slice(-6)}${refund?.creditNoteNo ? ` (${refund.creditNoteNo})` : ''}${amount ? ` · ${money(amount)}` : ''} via ${body?.paymentMode || 'cash'} — ${orderLinesText(items)}${body?.reason ? ` · Reason: ${body.reason}` : ''}`,
      details: { orderId: params.id, reason: body?.reason, paymentMode: body?.paymentMode, items },
    };
  }),

  // ── Stock ──
  rule('POST', '/api/stock-movements', ({ body, result }) => {
    const m = result || body || {};
    const isIn = m.type === 'in';
    const value = Number(m.quantity || 0) * Number(m.unitCost || 0);
    return {
      action: isIn ? 'stock.in' : 'stock.out',
      entity: isIn ? 'Stock In' : 'Stock Out',
      entityId: m.id,
      amount: value || null,
      summary: `${isIn ? 'Stock in' : 'Stock out'}: ${qty(m.quantity)} × ${m.productName}${m.reason ? ` · ${m.reason}` : ''}${m.vendorName ? ` · ${m.vendorName}` : ''}${m.unitCost ? ` @ ${money(m.unitCost)}` : ''}`,
      details: compact({
        productId: m.productId,
        quantity: m.quantity,
        unitCost: m.unitCost,
        reason: m.reason,
        note: m.note,
        vendor: m.vendorName,
        invoice: m.referenceInvoice,
        batch: m.batchNumber,
        expiry: m.expiryDate,
        sizes: m.variantAllocations,
      }),
    };
  }),
  rule(
    'PUT',
    '/api/stock-movements/:id',
    ({ params, body, before }) => ({
      action: 'stock.edit',
      entity: 'Stock Entry',
      entityId: params.id,
      summary: `Edit stock entry: ${before?.productName || body?.productName || params.id}${
        body?.quantity !== undefined && before && Number(body.quantity) !== Number(before.quantity) ? ` · qty ${qty(before.quantity)} → ${qty(body.quantity)}` : ''
      }${body?.unitCost !== undefined && before && Number(body.unitCost) !== Number(before.unitCost) ? ` · cost ${before.unitCost ?? '—'} → ${body.unitCost}` : ''}`,
      details: { before: compact(before), changes: compact(body) },
    }),
    (params) => getPrisma().stockMovement.findUnique({ where: { id: params.id } }),
  ),
  rule(
    'POST',
    '/api/stock-movements/:id/reverse',
    ({ params, body, before }) => ({
      action: 'stock.reverse',
      entity: 'Stock Entry',
      entityId: params.id,
      summary: `Reverse stock entry: ${before ? `${before.type === 'in' ? 'in' : 'out'} ${qty(before.quantity)} × ${before.productName}${before.reason ? ` (${before.reason})` : ''}` : params.id}${body?.reason ? ` · Why: ${body.reason}` : ''}`,
      details: { original: compact(before), reason: body?.reason },
    }),
    (params) => getPrisma().stockMovement.findUnique({ where: { id: params.id } }),
  ),
  rule(
    'DELETE',
    '/api/stock-movements/:id',
    ({ params, before }) => ({
      action: 'stock.reverse',
      entity: 'Stock Entry',
      entityId: params.id,
      summary: `Reverse stock entry: ${before ? `${qty(before.quantity)} × ${before.productName}` : params.id}`,
      details: { original: compact(before) },
    }),
    (params) => getPrisma().stockMovement.findUnique({ where: { id: params.id } }),
  ),
  rule('POST', '/api/products/alert-limits', ({ body }) => ({
    action: 'stock.alert_limits',
    entity: 'Product',
    summary: `Low-stock limits changed for ${(body?.items || []).length} item(s)`,
    details: compact(body?.items),
  })),
  rule('POST', '/api/purchase-bills/receive', ({ body, result }) => {
    if (result?.alreadyReceived) return null;
    const bill = body?.bill || {};
    return {
      action: 'purchase.receive',
      entity: 'Purchase Bill',
      entityId: bill.id,
      amount: Number(bill.grandTotal || 0),
      summary: `Purchase bill #${bill.billNumber} received from ${bill.vendorName || 'supplier'} · ${money(bill.grandTotal)} (paid ${money(bill.paidAmount)}) · ${(body?.movements || []).length} item(s)`,
      details: {
        vendor: bill.vendorName,
        billDate: bill.billDate,
        paymentMode: bill.paymentMode,
        items: (body?.movements || []).map((m: any) => ({ name: m.productName, qty: m.quantity, cost: m.unitCost })),
      },
    };
  }),
  rule('POST', '/api/purchase-bills', ({ body }) => ({
    action: 'purchase.save',
    entity: 'Purchase Bill',
    entityId: body?.id,
    amount: Number(body?.grandTotal || 0),
    summary: `Purchase bill #${body?.billNumber} saved · ${body?.vendorName || ''} · ${money(body?.grandTotal)}`,
    details: compact({ vendor: body?.vendorName, billDate: body?.billDate, paymentStatus: body?.paymentStatus }),
  })),

  // ── Catalog ──
  rule(
    'POST',
    '/api/products',
    ({ body, result, before }) => {
      const changes = productChanges(before, result || body);
      return {
        action: before ? 'product.update' : 'product.create',
        entity: 'Product',
        entityId: result?.id || body?.id,
        summary: before
          ? `Item edited: ${result?.name || body?.name}${changes.length ? ` — ${changes.join('; ')}` : ''}`
          : `Item added: ${body?.name} · price ${money(body?.price)}${body?.costPrice ? ` · cost ${money(body.costPrice)}` : ''}${body?.openingStock ? ` · opening stock ${qty(body.openingStock)}` : ''}`,
        details: before ? { changes } : compact({ name: body?.name, category: body?.category, price: body?.price, cost: body?.costPrice, stock: body?.openingStock, barcode: body?.barcode }),
      };
    },
    (_p, body) => (body?.id ? getPrisma().product.findUnique({ where: { id: String(body.id) } }) : Promise.resolve(null)),
  ),
  rule(
    'PUT',
    '/api/products/:id',
    ({ params, body, result, before }) => {
      const changes = productChanges(before, result || body);
      return {
        action: 'product.update',
        entity: 'Product',
        entityId: params.id,
        summary: `Item edited: ${result?.name || before?.name || body?.name}${changes.length ? ` — ${changes.join('; ')}` : ''}`,
        details: { changes },
      };
    },
    (params) => getPrisma().product.findUnique({ where: { id: params.id } }),
  ),
  rule(
    'DELETE',
    '/api/products/:id',
    ({ params, before, result }) => ({
      action: 'product.delete',
      entity: 'Product',
      entityId: params.id,
      summary: `Item ${result?.archived ? 'archived' : 'deleted'}: ${before?.name || params.id}`,
    }),
    (params) => getPrisma().product.findUnique({ where: { id: params.id } }),
  ),
  rule('POST', '/api/products/bulk-import', ({ body }) => ({
    action: 'product.import',
    entity: 'Product',
    summary: `Catalog import: ${(body?.products || body?.items || []).length} item(s)`,
  })),
  rule('POST', '/api/categories', ({ body }) => ({ action: 'category.save', entity: 'Category', entityId: body?.id, summary: `Category saved: ${body?.name}` })),
  rule('DELETE', '/api/categories/:id', ({ params }) => ({ action: 'category.delete', entity: 'Category', entityId: params.id, summary: `Category deleted (${params.id})` })),
  rule('POST', '/api/categories/move-items', ({ body }) => ({
    action: 'category.move',
    entity: 'Category',
    summary: `Items moved from category "${body?.from}" to "${body?.to}"`,
  })),

  // ── Customers / khata ──
  rule('POST', '/api/khata', ({ body, result }) => ({
    action: 'khata.save',
    entity: 'Customer',
    entityId: result?.id || body?.id,
    summary: `Customer account saved: ${body?.name}${body?.phone ? ` (${body.phone})` : ''}`,
    details: compact({ name: body?.name, phone: body?.phone, creditLimit: body?.creditLimit }),
  })),
  rule('PUT', '/api/khata/:id', ({ params, body }) => ({
    action: 'khata.update',
    entity: 'Customer',
    entityId: params.id,
    summary: `Customer account edited: ${body?.name || params.id}`,
    details: compact(body),
  })),
  rule(
    'DELETE',
    '/api/khata/:id',
    ({ params, before }) => ({ action: 'khata.delete', entity: 'Customer', entityId: params.id, summary: `Customer account deleted: ${before?.name || params.id}` }),
    (params) => getPrisma().customerKhata.findUnique({ where: { id: params.id } }),
  ),
  rule(
    'POST',
    '/api/khata/:id/transaction',
    ({ params, body, before }) => {
      const type = String(body?.type || '').toUpperCase();
      return {
        action: body?.reversalOf ? 'khata.reverse' : type === 'DEBIT' ? 'khata.debit' : 'khata.credit',
        entity: 'Khata Entry',
        entityId: body?.id || params.id,
        amount: Number(body?.amount || 0),
        summary: `${body?.reversalOf ? 'Khata entry reversed' : type === 'DEBIT' ? 'Udhaar (debit)' : 'Payment received (credit)'}: ${money(body?.amount)} · ${before?.name || 'customer'}${body?.paymentMethod ? ` · ${body.paymentMethod}` : ''}${body?.description ? ` · ${body.description}` : ''}`,
        details: compact({ khataId: params.id, type, amount: body?.amount, method: body?.paymentMethod, orderId: body?.orderId }),
      };
    },
    (params) => getPrisma().customerKhata.findUnique({ where: { id: params.id } }),
  ),

  // ── Suppliers ──
  rule('POST', '/api/vendors', ({ body, result }) => ({
    action: 'vendor.save',
    entity: 'Supplier',
    entityId: result?.id || body?.id,
    summary: `Supplier saved: ${body?.name}`,
    details: compact({ name: body?.name, phone: body?.phone, openingBalance: body?.openingBalance }),
  })),
  rule('DELETE', '/api/vendors/:id', ({ params }) => ({ action: 'vendor.delete', entity: 'Supplier', entityId: params.id, summary: `Supplier removed (${params.id})` })),
  rule('POST', '/api/vendor-transactions', ({ body }) => ({
    action: `vendor.${String(body?.type || 'entry').toLowerCase()}`,
    entity: 'Supplier Ledger',
    entityId: body?.id,
    amount: Number(body?.amount || 0),
    summary: `Supplier ${String(body?.type || 'entry').toLowerCase()}: ${money(body?.amount)} · ${body?.vendorName || body?.vendorId || ''}${body?.paymentMethod ? ` · ${body.paymentMethod}` : ''}${body?.description ? ` · ${body.description}` : ''}`,
    details: compact(body),
  })),
  rule('POST', '/api/vendors/import', () => ({ action: 'vendor.import', entity: 'Supplier', summary: 'Supplier data synced from this computer' })),

  // ── Money ──
  rule('POST', '/api/staff-users/apply', ({ body, result }) => {
    const u = body?.user || {};
    const parts = [
      u.role ? `role ${u.role}` : '',
      u.isActive === false ? 'disabled' : u.isActive === true ? 'active' : '',
      Array.isArray(u.permissions) ? `permissions: ${u.permissions.join(', ') || 'none'}` : '',
      u.passwordHash ? 'password changed' : '',
    ].filter(Boolean);
    return {
      action: u.id ? 'user.update' : 'user.create',
      entity: 'Staff',
      entityId: result?.id || u.id,
      summary: `Staff account ${u.id ? 'edited' : 'created'} from the admin device: ${result?.name || u.name || u.username || u.id}${parts.length ? ` — ${parts.join('; ')}` : ''}`,
      // Never the password hash
      details: compact({ username: u.username, role: u.role, isActive: u.isActive, permissions: u.permissions }),
    };
  }),
  rule('POST', '/api/expenses', ({ body }) => ({
    action: 'expense.create',
    entity: 'Expense',
    entityId: body?.id,
    amount: Number(body?.amount || 0),
    summary: `Expense: ${money(body?.amount)} · ${body?.category || 'Other'}${body?.paymentMode ? ` (${body.paymentMode})` : ''}${body?.description ? ` · ${body.description}` : ''}`,
    details: compact({ category: body?.category, vendor: body?.vendorName, receipt: body?.receiptNo, date: body?.date }),
  })),
  rule('POST', '/api/cash-drawer/action', ({ body, result }) => {
    const t = String(body?.type || '');
    const label = t === 'CASH_IN' ? 'Cash added to drawer' : t === 'CASH_OUT' ? 'Cash taken from drawer' : t === 'CLOSE' ? 'Cash drawer closed' : `Drawer ${t}`;
    return {
      action: `drawer.${t.toLowerCase()}`,
      entity: 'Cash Drawer',
      entityId: result?.id || body?.id,
      amount: t === 'CLOSE' ? Number(result?.closingCash ?? body?.amount ?? 0) : Number(body?.amount || 0),
      summary: `${label}: ${money(t === 'CLOSE' ? result?.closingCash ?? body?.amount : body?.amount)}${body?.notes ? ` · ${body.notes}` : ''}`,
    };
  }),

  // ── Quotations / kitchen ──
  rule('POST', '/api/quotations', ({ body }) => ({
    action: 'quotation.save',
    entity: 'Quotation',
    entityId: body?.id,
    amount: Number(body?.totalAmount || 0),
    summary: `Quotation ${body?.quoteNumber || ''} saved · ${body?.customerName || ''} · ${money(body?.totalAmount)} (${body?.status || 'draft'})`,
  })),
  rule('POST', '/api/quotations/:id/convert', ({ params }) => ({ action: 'quotation.convert', entity: 'Quotation', entityId: params.id, summary: `Quotation converted to sale (${params.id})` })),
  rule('DELETE', '/api/quotations/:id', ({ params }) => ({ action: 'quotation.delete', entity: 'Quotation', entityId: params.id, summary: `Quotation deleted (${params.id})` })),
  rule('POST', '/api/kitchen/tickets', ({ body, result }) => ({
    action: 'kitchen.ticket',
    entity: 'Kitchen',
    entityId: result?.id,
    summary: `Kitchen order (KOT) sent: ${body?.customerName || body?.orderType || ''} — ${orderLinesText(body?.lines)}`,
  })),
  rule('PUT', '/api/kitchen/tickets/:id/status', ({ params, body }) => ({
    action: 'kitchen.status',
    entity: 'Kitchen',
    entityId: params.id,
    summary: `Kitchen ticket marked ${body?.status}`,
  })),
  rule('DELETE', '/api/kitchen/tickets/:id', ({ params }) => ({ action: 'kitchen.delete', entity: 'Kitchen', entityId: params.id, summary: 'Kitchen ticket removed' })),

  // ── System ──
  // Stock lock: never copy the request body (it holds the PIN)
  rule('POST', '/api/stock-lock', ({ body }) => ({
    action: 'security.stockLock',
    entity: 'Settings',
    entityId: 'security.stockLock',
    summary: `Stock In / Stock Out lock ${body?.enabled ? 'turned on' : 'turned off'} (relock after ${Number(body?.timeoutMinutes) || 15} min)${body?.pin ? ' · PIN changed' : ''}`,
  })),
  rule('POST', '/api/stock-lock/verify', ({ result }) => ({
    action: 'security.stockUnlock',
    entity: 'Settings',
    entityId: 'security.stockLock',
    summary: result?.ok ? 'Stock In / Stock Out unlocked with PIN' : 'Stock In / Stock Out unlock attempt',
  })),
  rule('POST', '/api/settings/:key', ({ params }) => ({ action: 'settings.change', entity: 'Settings', entityId: params.key, summary: `Setting changed: ${params.key}` })),
  rule('POST', '/api/database/reset-sales', ({ body, result }) => ({
    action: 'system.resetSales',
    entity: 'System',
    summary: result?.ok
      ? `Sales data reset: ${result.orders ?? 0} bills, ${result.expenses ?? 0} expenses, ${result.khataEntries ?? 0} khata entries cleared${
          body?.restoreStock === false ? ' (stock kept as is)' : ` (sold stock returned to ${result.productsRestocked ?? 0} items)`
        }`
      : 'Sales data reset attempt',
  })),
  rule('POST', '/api/database/wipe', () => ({ action: 'system.wipe', entity: 'System', summary: 'ALL business data wiped (products, sales, stock, khata, suppliers, expenses)' })),
];

/** Requests that only refresh, sync or mark read: not something a person "did". */
const IGNORED = [
  /^\/api\/activity-log/,
  /^\/api\/sync\//,
  /^\/api\/stock-alerts\//,
  /^\/api\/health/,
  // The app mirroring its own staff list (each change is already logged by the app itself)
  /^\/api\/staff-users$/,
];

let tableReady: Promise<void> | null = null;
let tableDbPath: string | undefined;

/** Create the ActivityLog table when missing (older databases). */
async function ensureTable(): Promise<void> {
  const db: any = getPrisma();
  const key = getPosDbPath();
  if (tableReady && tableDbPath === key) return tableReady;
  tableDbPath = key;
  tableReady = (async () => {
    await db.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "ActivityLog" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "userName" TEXT,
        "userRole" TEXT,
        "action" TEXT NOT NULL,
        "entity" TEXT NOT NULL,
        "entityId" TEXT,
        "summary" TEXT NOT NULL,
        "details" TEXT,
        "amount" REAL,
        "status" TEXT NOT NULL DEFAULT 'ok',
        "source" TEXT NOT NULL DEFAULT 'api',
        "method" TEXT,
        "path" TEXT
      )
    `);
    await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ActivityLog_at_idx" ON "ActivityLog"("at")`);
    await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ActivityLog_userName_idx" ON "ActivityLog"("userName")`);
  })().catch((err) => {
    tableReady = null;
    throw err;
  });
  return tableReady;
}

/** Write one entry. Never throws. */
export async function recordActivity(entry: ActivityEntry): Promise<void> {
  try {
    await ensureTable();
    let details: string | null = null;
    if (entry.details !== undefined && entry.details !== null) {
      details = JSON.stringify(compact(entry.details));
      if (details.length > 8000) details = details.slice(0, 8000);
    }
    await (getPrisma() as any).activityLog.create({
      data: {
        at: entry.at || new Date(),
        userName: entry.userName || null,
        userRole: entry.userRole || null,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId ? String(entry.entityId) : null,
        summary: String(entry.summary || entry.action).slice(0, 1000),
        details,
        amount: Number.isFinite(Number(entry.amount)) && entry.amount !== null ? Number(entry.amount) : null,
        status: entry.status || 'ok',
        source: entry.source || 'api',
        method: entry.method || null,
        path: entry.path || null,
      },
    });
  } catch (err) {
    console.warn('[ActivityLog] could not record entry:', err);
  }
}

/**
 * One-line description of a change that has not happened yet (e.g. a change waiting for the
 * owner's approval), in the same words as the activity log: "Stock in: 5 × Sugar …".
 */
export async function describeChange(req: Request): Promise<{ summary: string; entity: string; amount?: number | null }> {
  const method = req.method.toUpperCase();
  const path = req.path;
  for (const r of RULES) {
    if (r.method !== method) continue;
    const m = path.match(r.pattern);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    let before: any = null;
    try {
      before = r.loadBefore ? await r.loadBefore(params, req.body) : null;
    } catch {
      before = null;
    }
    try {
      const d = r.describe({ req, body: req.body || {}, params, result: undefined, before });
      if (d) return { summary: d.summary, entity: d.entity, amount: d.amount ?? null };
    } catch {
      /* fall through */
    }
    break;
  }
  return { summary: `${method} ${path}`, entity: path.split('/')[2] || 'api' };
}

/** Express middleware: records every change made through the API once it has been answered. */
export function activityLogMiddleware() {
  return async (req: Request, res: Response, next: NextFunction) => {
    const method = req.method.toUpperCase();
    const path = req.path;
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || !path.startsWith('/api/') || IGNORED.some((re) => re.test(path))) {
      return next();
    }

    let matched: RouteRule | undefined;
    let params: Record<string, string> = {};
    for (const r of RULES) {
      if (r.method !== method) continue;
      const m = path.match(r.pattern);
      if (!m) continue;
      matched = r;
      params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      break;
    }

    let before: any = null;
    if (matched?.loadBefore) {
      try {
        before = await matched.loadBefore(params, req.body);
      } catch {
        before = null;
      }
    }

    // Keep the response body so the entry can name what was created (ids, credit-note no …)
    let responseBody: any = undefined;
    const originalJson = res.json.bind(res);
    res.json = ((body: any) => {
      responseBody = body;
      return originalJson(body);
    }) as any;

    res.on('finish', () => {
      const user = readUser(req);
      const statusCode = res.statusCode;
      const status: ActivityEntry['status'] = statusCode < 400 ? 'ok' : statusCode === 403 || statusCode === 409 || statusCode === 400 ? 'refused' : 'failed';
      let described: ReturnType<Describer> = null;
      try {
        described = matched
          ? matched.describe({ req, body: req.body || {}, params, result: statusCode < 400 ? responseBody : undefined, before })
          : {
              action: `${method.toLowerCase()} ${path}`,
              entity: path.split('/')[2] || 'api',
              summary: `${method} ${path}`,
              details: compact(req.body),
            };
      } catch (err) {
        described = { action: `${method.toLowerCase()} ${path}`, entity: path.split('/')[2] || 'api', summary: `${method} ${path}` };
      }
      if (!described) return; // a retry of something already recorded
      // A route can mark an idempotent re-post (already applied earlier) as not a new action
      if (statusCode < 400 && res.locals.skipActivityLog) return;
      const error = statusCode >= 400 && responseBody?.error ? String(responseBody.error) : null;
      // A record that names who made it (a sale's cashier, a stock entry's author) wins over the
      // header: an offline entry synced later may be sent while someone else is signed in.
      const author = typeof req.body?.createdBy === 'string' && req.body.createdBy.trim() ? req.body.createdBy.trim() : null;
      const actor = author || user.name;
      void recordActivity({
        ...described,
        summary: error ? `${described.summary} — ${status === 'refused' ? 'REFUSED' : 'FAILED'}: ${error}` : described.summary,
        status,
        userName: actor,
        userRole: actor === user.name ? user.role : null,
        source: 'api',
        method,
        path,
      });
    });

    next();
  };
}

/** GET /api/activity-log (filters) and POST /api/activity-log (events from the app). */
export function registerActivityLogRoutes(app: Express): void {
  app.get('/api/activity-log', async (req: Request, res: Response) => {
    try {
      await ensureTable();
      const q = req.query as Record<string, string | undefined>;
      const where: any = {};
      if (q.from || q.to) {
        where.at = {};
        if (q.from) where.at.gte = new Date(q.from);
        if (q.to) where.at.lte = new Date(q.to);
      }
      if (q.user) where.userName = q.user === '__none__' ? null : q.user;
      if (q.entity) where.entity = q.entity;
      if (q.status) where.status = q.status;
      if (q.search) {
        where.OR = [{ summary: { contains: q.search } }, { entityId: { contains: q.search } }, { details: { contains: q.search } }];
      }
      const limit = Math.min(1000, Math.max(1, Number(q.limit) || 200));
      const offset = Math.max(0, Number(q.offset) || 0);
      const db: any = getPrisma();
      const [rows, total, users, entities] = await Promise.all([
        db.activityLog.findMany({ where, orderBy: { at: 'desc' }, take: limit, skip: offset }),
        db.activityLog.count({ where }),
        db.activityLog.findMany({ distinct: ['userName'], select: { userName: true } }),
        db.activityLog.findMany({ distinct: ['entity'], select: { entity: true } }),
      ]);
      res.json({
        total,
        rows: rows.map((r: any) => {
          let details: unknown = null;
          try {
            details = r.details ? JSON.parse(r.details) : null;
          } catch {
            details = r.details;
          }
          return { ...r, details };
        }),
        users: users.map((u: any) => u.userName).filter(Boolean).sort(),
        entities: entities.map((e: any) => e.entity).filter(Boolean).sort(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/activity-log', async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const user = readUser(req);
      if (!b.action || !b.summary) return res.status(400).json({ error: 'action and summary are required' });
      await recordActivity({
        action: String(b.action).slice(0, 80),
        entity: String(b.entity || 'App').slice(0, 80),
        entityId: b.entityId ? String(b.entityId) : null,
        summary: String(b.summary),
        details: b.details,
        amount: b.amount ?? null,
        status: b.status === 'refused' || b.status === 'failed' ? b.status : 'ok',
        userName: b.userName || user.name,
        userRole: b.userRole || user.role,
        source: 'app',
        at: b.at ? new Date(b.at) : undefined,
      });
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
