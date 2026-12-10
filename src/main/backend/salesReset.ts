import type { Express, Request, Response } from 'express';
import { getPrisma } from '../database/client';
import { generateLocalBackupZip } from '../backup/backup.ipc';
import { DAILY_REPORT_RESET_KEY, ensureStateTable, readState, writeState } from '../cloud/changeJournal';
import { adjustVariantStockJson, baseQuantity, requestUser } from './routes';
import { restoreAllocations, round3, syncProductNearestBatch } from './stockBatches';
import { evaluateStockAlerts } from './stockAlerts';
import { parseRefundItems } from '@shared/refunds';

/**
 * Sales reset: clears test / practice sales so the shop starts from zero, while the catalog,
 * stock receipts, suppliers and settings stay.
 *
 * Cleared: bills and their lines, returns, kitchen tickets, quotations, expenses, cash drawer
 * days, customer khata entries (balances set to 0) and the activity log.
 *
 * With `restoreStock` the units those sales took out (and recipe ingredients they used) go back
 * on the shelf, into the same batches and sizes, and the sale entries leave the stock ledger.
 * Without it, stock stays as it is now and the ledger keeps its sale entries, so the ledger still
 * adds up to the stock on hand.
 *
 * A backup is saved first. Deletes go through the normal tables, so cloud sync sends them to the
 * server and the owner's PC as deletions.
 */

/** Stock-ledger entries written by a sale, its recipe usage or a sales return. */
const SALE_REASONS = ['POS Sale', 'Recipe Usage', 'Sales Return / Customer Refund'];

function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The variant a sale entry was for: its name ends with " (<label>)" (written at sale time). */
function variantLabelOf(movementName: string, variantsRaw: unknown): string | null {
  let vars: any = variantsRaw;
  try {
    if (typeof vars === 'string') vars = JSON.parse(vars);
    if (typeof vars === 'string') vars = JSON.parse(vars);
  } catch {
    return null;
  }
  if (!Array.isArray(vars)) return null;
  const name = String(movementName || '').trim().toLowerCase();
  const hit = vars.find((v: any) => v?.label && name.endsWith(` (${String(v.label).trim().toLowerCase()})`));
  return hit ? String(hit.label) : null;
}

export interface SalesResetOptions {
  restoreStock: boolean;
  expenses: boolean;
  khata: boolean;
  activityLog: boolean;
}

export interface SalesResetResult {
  orders: number;
  refunds: number;
  quotations: number;
  expenses: number;
  drawerDays: number;
  khataEntries: number;
  khataCustomers: number;
  activityEntries: number;
  stockEntriesRemoved: number;
  productsRestocked: number;
  backupPath: string | null;
}

export async function resetSalesData(opts: SalesResetOptions): Promise<SalesResetResult> {
  const db: any = getPrisma();

  // Days that have a cloud daily report to remove: every day with a sale, expense or drawer
  const days = new Set<string>();
  for (const o of await db.order.findMany({ select: { createdAt: true } })) days.add(localDay(new Date(o.createdAt)));
  for (const d of await db.cashDrawer.findMany({ select: { date: true } })) days.add(localDay(new Date(d.date)));
  if (opts.expenses) {
    for (const e of await db.expense.findMany({ select: { date: true } })) days.add(localDay(new Date(e.date)));
  }

  const touched = new Set<string>();
  const result = await db.$transaction(
    async (tx: any) => {
      const saleMovements = await tx.stockMovement.findMany({
        where: { OR: [{ id: { startsWith: 'sale_' } }, { reason: { in: SALE_REASONS } }] },
      });
      let productsRestocked = 0;

      if (opts.restoreStock && saleMovements.length) {
        // Net units per item: a sale / recipe use comes back, a return goes out again
        const stockDelta = new Map<string, number>();
        const variantDelta = new Map<string, Map<string, number>>();
        const addVariant = (productId: string, label: string, qty: number) => {
          const m = variantDelta.get(productId) || new Map<string, number>();
          m.set(label, round3((m.get(label) || 0) + qty));
          variantDelta.set(productId, m);
        };
        const products = new Map<string, any>();
        const productOf = async (id: string) => {
          if (!products.has(id)) products.set(id, await tx.product.findUnique({ where: { id } }));
          return products.get(id);
        };

        for (const m of saleMovements) {
          const qty = Number(m.quantity) || 0;
          const sign = m.type === 'out' ? 1 : -1;
          stockDelta.set(m.productId, round3((stockDelta.get(m.productId) || 0) + sign * qty));
          if (m.type === 'out') {
            // Units still drawn from batches go back to the same batches (returns already did their part)
            await restoreAllocations(tx, m.id);
            if (m.reason === 'POS Sale') {
              const product = await productOf(m.productId);
              const label = product ? variantLabelOf(m.productName, product.variants) : null;
              if (label) addVariant(m.productId, label, qty);
            }
          }
        }

        // Sizes that came back through a return leave again
        for (const r of await tx.orderRefund.findMany({ select: { items: true } })) {
          for (const line of parseRefundItems(r.items) as any[]) {
            if (!line?.productId || !line?.variantLabel) continue;
            const product = await productOf(String(line.productId));
            if (!product || product.openingStock === null || product.openingStock === undefined) continue;
            addVariant(product.id, String(line.variantLabel), -baseQuantity(line, product));
          }
        }

        for (const [productId, delta] of stockDelta) {
          const product = await productOf(productId);
          if (!product) continue;
          let variants: string | null = null;
          for (const [label, q] of variantDelta.get(productId) || []) {
            if (!q) continue;
            variants = adjustVariantStockJson(variants ?? product.variants, label, q) ?? variants;
          }
          if (delta || variants !== null) {
            await tx.product.update({
              where: { id: productId },
              data: {
                ...(product.openingStock !== null && product.openingStock !== undefined
                  ? { openingStock: Math.max(0, round3(Number(product.openingStock) + delta)) }
                  : {}),
                ...(variants !== null ? { variants } : {}),
                updatedAt: new Date(),
              },
            });
            productsRestocked++;
          }
          await syncProductNearestBatch(tx, productId);
          touched.add(productId);
        }

        const ids = saleMovements.map((m: any) => m.id);
        await tx.batchAllocation.deleteMany({ where: { movementId: { in: ids } } });
        await tx.stockMovement.deleteMany({ where: { id: { in: ids } } });
      }

      // Pending pushes of what is being deleted must not bring it back
      const outboxTypes = ['ORDER', 'KHATA_TRANSACTION', 'EXPENSE', 'REFUND', 'ORDER_REFUND'];
      await tx.syncOutbox.deleteMany({ where: { entityType: { in: outboxTypes } } });
      if (opts.restoreStock && saleMovements.length) {
        await tx.syncOutbox.deleteMany({ where: { entityType: 'STOCK_MOVEMENT', entityId: { in: saleMovements.map((m: any) => m.id) } } });
      }

      await tx.kitchenTicket.deleteMany();
      const refunds = await tx.orderRefund.deleteMany();
      await tx.orderItem.deleteMany();
      const orders = await tx.order.deleteMany();
      const quotations = await tx.quotation.deleteMany();
      const drawers = await tx.cashDrawer.deleteMany();
      const expenses = opts.expenses ? await tx.expense.deleteMany() : { count: 0 };

      let khataEntries = { count: 0 };
      let khataCustomers = { count: 0 };
      if (opts.khata) {
        khataEntries = await tx.khataTransaction.deleteMany();
        khataCustomers = await tx.customerKhata.updateMany({ where: { NOT: { currentDebt: 0 } }, data: { currentDebt: 0 } });
      }
      const activity = opts.activityLog ? await tx.activityLog.deleteMany() : { count: 0 };

      return {
        orders: orders.count,
        refunds: refunds.count,
        quotations: quotations.count,
        expenses: expenses.count,
        drawerDays: drawers.count,
        khataEntries: khataEntries.count,
        khataCustomers: khataCustomers.count,
        activityEntries: activity.count,
        stockEntriesRemoved: opts.restoreStock ? saleMovements.length : 0,
        productsRestocked,
      };
    },
    { timeout: 120_000, maxWait: 20_000 },
  );

  if (touched.size) await evaluateStockAlerts(db, Array.from(touched)).catch((e: any) => console.warn('[SalesReset] alerts', e));

  // The sync client removes these days' reports from the cloud on its next run
  try {
    await ensureStateTable(db);
    let earlier: string[] = [];
    try {
      earlier = JSON.parse((await readState(db, DAILY_REPORT_RESET_KEY)) || '[]');
    } catch {
      earlier = [];
    }
    await writeState(db, DAILY_REPORT_RESET_KEY, JSON.stringify(Array.from(new Set([...earlier, ...days])).sort()));
  } catch (e) {
    console.warn('[SalesReset] daily report cleanup not queued', e);
  }

  return { ...result, backupPath: null };
}

export function registerSalesResetRoutes(app: Express): void {
  app.post('/api/database/reset-sales', async (req: Request, res: Response) => {
    try {
      // Admins only (the app always sends the signed-in user)
      const user = requestUser(req);
      if (!user || user.role !== 'admin') {
        return res.status(403).json({ error: 'Only an admin can reset sales data.', code: 'FORBIDDEN' });
      }
      const b = req.body || {};
      const opts: SalesResetOptions = {
        restoreStock: b.restoreStock !== false,
        expenses: b.expenses !== false,
        khata: b.khata !== false,
        activityLog: b.activityLog !== false,
      };

      // Safety copy first: the reset cannot be undone any other way
      let backupPath: string | null = null;
      try {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:.]/g, '-');
        backupPath = (await generateLocalBackupZip(`Omnipos_Before_Sales_Reset_${stamp}.zip`)).finalPath;
      } catch (e: any) {
        return res.status(500).json({ error: `Could not save a backup first, so nothing was reset: ${e?.message || e}` });
      }

      const result = await resetSalesData(opts);
      res.json({ ok: true, ...result, backupPath, options: opts });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
