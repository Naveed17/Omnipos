import { Prisma, type PrismaClient } from '@prisma/client';
import { SYNCED_TABLES, syncedTable } from './changeJournal';

/**
 * Owner's PC: keeps its own database as an exact copy of the till's. Rows arrive from the cloud
 * feed exactly as the till stored them (same ids, same columns) and are written directly, not
 * through the business routes: the till already applied the business rules (stock ledger, FEFO,
 * averages), so the copy shows the same numbers on the same screens.
 */

export interface FeedRecord {
  entity: string;
  id: string;
  seq: number;
  deleted: boolean;
  data: any;
}

type FieldInfo = { name: string; type: string };
const fieldCache = new Map<string, FieldInfo[]>();

/** Scalar columns of a Prisma model (relations and unknown keys are dropped). */
function scalarFields(modelName: string): FieldInfo[] {
  let f = fieldCache.get(modelName);
  if (!f) {
    const model = Prisma.dmmf.datamodel.models.find((m) => m.name === modelName);
    f = (model?.fields || []).filter((x) => x.kind === 'scalar' || x.kind === 'enum').map((x) => ({ name: x.name, type: x.type }));
    fieldCache.set(modelName, f);
  }
  return f;
}

/** A row from the feed as Prisma data: only real columns, dates as Date. */
function toRow(modelName: string, data: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of scalarFields(modelName)) {
    if (!(f.name in (data || {}))) continue;
    let v = data[f.name];
    if (v !== null && v !== undefined && f.type === 'DateTime') v = new Date(v);
    out[f.name] = v;
  }
  return out;
}

const modelNameOf = (table: string) => table; // the SQLite tables carry the Prisma model names

/**
 * Applies one page of the feed. Rows others point to (products, orders…) go first, so foreign
 * keys hold. Returns what changed so the app can refresh, and the rows that could not be applied.
 */
export async function applyFeed(
  db: PrismaClient,
  records: FeedRecord[]
): Promise<{ applied: number; failed: { entity: string; id: string; error: string }[]; staffChanged: boolean }> {
  const rank = (e: string) => syncedTable(e)?.applyRank ?? 9;
  // Only the latest version of a row matters within a page
  const latest = new Map<string, FeedRecord>();
  for (const r of records) {
    const key = `${r.entity}\u0000${r.id}`;
    const prev = latest.get(key);
    if (!prev || prev.seq < r.seq) latest.set(key, r);
  }
  const list = Array.from(latest.values())
    .filter((r) => syncedTable(r.entity))
    .sort((a, b) => rank(a.entity) - rank(b.entity) || a.seq - b.seq);

  let applied = 0;
  let staffChanged = false;
  const failed: { entity: string; id: string; error: string }[] = [];
  for (const r of list) {
    const t = syncedTable(r.entity)!;
    const delegate = (db as any)[t.model];
    const idField = t.idField || 'id';
    try {
      if (r.deleted) {
        await delegate.deleteMany({ where: { [idField]: r.id } });
      } else {
        const row = toRow(modelNameOf(t.table), r.data);
        row[idField] = r.id;
        const { [idField]: _id, ...update } = row;
        await delegate.upsert({ where: { [idField]: r.id }, create: row, update });
        if (r.entity === 'order') await replaceOrderLines(db, r.id, r.data?.lines);
      }
      if (r.entity === 'staff_user') staffChanged = true;
      applied++;
    } catch (err) {
      failed.push({ entity: r.entity, id: r.id, error: (err as Error).message.split('\n').pop() || String(err) });
    }
  }
  return { applied, failed, staffChanged };
}

/** Order lines travel inside the order: the copy's lines are replaced by the till's. */
async function replaceOrderLines(db: PrismaClient, orderId: string, lines: any[]): Promise<void> {
  const d = db as any;
  await d.orderItem.deleteMany({ where: { orderId } });
  if (!Array.isArray(lines) || !lines.length) return;
  const known = new Set(
    (await d.product.findMany({ where: { id: { in: lines.map((l) => l.productId).filter(Boolean) } }, select: { id: true } })).map((p: any) => p.id)
  );
  for (const l of lines) {
    const row = toRow('OrderItem', l);
    row.orderId = orderId;
    // A line whose item was deleted on the till keeps its name and price, like there
    if (row.productId && !known.has(row.productId as string)) row.productId = null;
    await d.orderItem.create({ data: row });
  }
}

/**
 * Before the first copy: this PC's own shop data is cleared (the till's replaces it). Private
 * local settings (security.*) stay. Children first, so foreign keys never block.
 */
export async function clearLocalShopData(db: PrismaClient): Promise<void> {
  const d = db as any;
  await d.orderItem.deleteMany({});
  const tables = [...SYNCED_TABLES].sort((a, b) => b.applyRank - a.applyRank);
  for (const t of tables) {
    if (t.entity === 'app_setting') {
      await d.appSetting.deleteMany({ where: { NOT: { key: { startsWith: 'security.' } } } });
    } else {
      await d[t.model].deleteMany({});
    }
  }
}
