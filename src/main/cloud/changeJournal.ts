import type { PrismaClient } from '@prisma/client';

/**
 * Local change journal for cloud sync. SQLite triggers append (entity, entityId) to
 * "CloudChange" on every insert / update / delete of a synced table, so every write path
 * (sales, offline replays, imports, restores) is captured without touching the routes, and
 * rows with a back-dated date are never missed. The sync client pushes the journal in order
 * and deletes what the server accepted.
 */

export interface SyncedTable {
  entity: string;
  /** Prisma model delegate */
  model: string;
  /** SQLite table */
  table: string;
  /** Primary key column (id unless stated) */
  idField?: string;
  /** SQL condition on NEW / OLD rows that may be synced (e.g. no private settings) */
  syncIf?: (row: 'NEW' | 'OLD') => string;
  /**
   * Order in which the owner's PC applies a page of rows: rows others point to (foreign keys)
   * first, e.g. products and orders before order lines, refunds and kitchen tickets.
   */
  applyRank: number;
}

/** Cloud entity → Prisma model delegate and SQLite table. */
export const SYNCED_TABLES: readonly SyncedTable[] = [
  { entity: 'category', model: 'category', table: 'Category', applyRank: 0 },
  { entity: 'product', model: 'product', table: 'Product', applyRank: 0 },
  { entity: 'vendor', model: 'vendor', table: 'Vendor', applyRank: 0 },
  { entity: 'khata_customer', model: 'customerKhata', table: 'CustomerKhata', applyRank: 0 },
  { entity: 'staff_user', model: 'staffUser', table: 'StaffUser', applyRank: 0 },
  {
    entity: 'app_setting',
    model: 'appSetting',
    table: 'AppSetting',
    idField: 'key',
    // Private settings (security.*, e.g. the stock-lock PIN hash) never leave the till
    syncIf: (row) => `${row}."key" NOT LIKE 'security.%'`,
    applyRank: 0,
  },
  { entity: 'order', model: 'order', table: 'Order', applyRank: 1 },
  { entity: 'order_refund', model: 'orderRefund', table: 'OrderRefund', applyRank: 2 },
  { entity: 'kitchen_ticket', model: 'kitchenTicket', table: 'KitchenTicket', applyRank: 2 },
  { entity: 'stock_movement', model: 'stockMovement', table: 'StockMovement', applyRank: 2 },
  { entity: 'stock_batch', model: 'stockBatch', table: 'StockBatch', applyRank: 2 },
  { entity: 'batch_allocation', model: 'batchAllocation', table: 'BatchAllocation', applyRank: 2 },
  { entity: 'stock_alert', model: 'stockAlert', table: 'StockAlert', applyRank: 2 },
  { entity: 'expense', model: 'expense', table: 'Expense', applyRank: 2 },
  { entity: 'khata_transaction', model: 'khataTransaction', table: 'KhataTransaction', applyRank: 2 },
  { entity: 'activity_log', model: 'activityLog', table: 'ActivityLog', applyRank: 2 },
  { entity: 'cash_drawer', model: 'cashDrawer', table: 'CashDrawer', applyRank: 2 },
  { entity: 'vendor_transaction', model: 'vendorTransaction', table: 'VendorTransaction', applyRank: 2 },
  { entity: 'purchase_bill', model: 'purchaseBill', table: 'PurchaseBill', applyRank: 2 },
  { entity: 'quotation', model: 'quotation', table: 'Quotation', applyRank: 2 },
  { entity: 'change_request', model: 'changeRequest', table: 'ChangeRequest', applyRank: 2 },
];

export type SyncedEntity = string;

export const syncedTable = (entity: string): SyncedTable | undefined => SYNCED_TABLES.find((t) => t.entity === entity);

/** Entities of the first sync version: a database that back-filled then has them done. */
const FIRST_VERSION_ENTITIES = [
  'order', 'order_refund', 'stock_movement', 'stock_alert', 'expense', 'khata_customer', 'khata_transaction',
  'activity_log', 'product', 'category', 'cash_drawer', 'vendor', 'vendor_transaction', 'purchase_bill', 'staff_user',
];

/** Days whose cloud daily report a sales reset cleared (the sync client deletes them). */
export const DAILY_REPORT_RESET_KEY = 'dailyReportsToDelete';

const TRIGGER_PREFIX = 'cloudchg_';

function triggerSql(): string[] {
  const out: string[] = [];
  const add = (table: string, entity: string, id: string, syncIf?: SyncedTable['syncIf']) => {
    const t = table.toLowerCase();
    const whenNew = syncIf ? ` WHEN ${syncIf('NEW')}` : '';
    const whenOld = syncIf ? ` WHEN ${syncIf('OLD')}` : '';
    out.push(
      `CREATE TRIGGER IF NOT EXISTS "${TRIGGER_PREFIX}${t}_ins" AFTER INSERT ON "${table}"${whenNew} BEGIN INSERT INTO "CloudChange" ("entity", "entityId") VALUES ('${entity}', NEW.${id}); END`,
      `CREATE TRIGGER IF NOT EXISTS "${TRIGGER_PREFIX}${t}_upd" AFTER UPDATE ON "${table}"${whenNew} BEGIN INSERT INTO "CloudChange" ("entity", "entityId") VALUES ('${entity}', NEW.${id}); END`,
      `CREATE TRIGGER IF NOT EXISTS "${TRIGGER_PREFIX}${t}_del" AFTER DELETE ON "${table}"${whenOld} BEGIN INSERT INTO "CloudChange" ("entity", "entityId") VALUES ('${entity}', OLD.${id}); END`
    );
  };
  for (const t of SYNCED_TABLES) add(t.table, t.entity, `"${t.idField || 'id'}"`, t.syncIf);
  // A line change is a change of its order (lines travel inside the order)
  add('OrderItem', 'order', '"orderId"');
  return out;
}

const EXPECTED_TRIGGERS = (SYNCED_TABLES.length + 1) * 3;

/** Creates the journal, its triggers and the state table. Idempotent and cheap when present. */
export async function ensureChangeJournal(db: PrismaClient): Promise<void> {
  await ensureStateTable(db);
  const rows = (await db.$queryRawUnsafe(
    `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE '${TRIGGER_PREFIX}%'`
  )) as { n: number | bigint }[];
  if (Number(rows[0]?.n ?? 0) === EXPECTED_TRIGGERS) return;

  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CloudChange" (
      "seq" INTEGER PRIMARY KEY AUTOINCREMENT,
      "entity" TEXT NOT NULL,
      "entityId" TEXT NOT NULL,
      "at" DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  for (const sql of triggerSql()) {
    try {
      await db.$executeRawUnsafe(sql);
    } catch (err) {
      // A table missing in an old database must not stop the others
      console.warn('[CloudSync] trigger:', (err as Error).message);
    }
  }
}

/** The state table (cursors, flags) is needed by both the till and the owner's PC. */
export async function ensureStateTable(db: PrismaClient): Promise<void> {
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CloudSyncState" (
      "key" TEXT NOT NULL PRIMARY KEY,
      "value" TEXT NOT NULL
    )
  `);
}

/** Sync switched off (or this is the owner's PC): stop journalling. */
export async function dropChangeJournalTriggers(db: PrismaClient): Promise<void> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE '${TRIGGER_PREFIX}%'`
  )) as { name: string }[];
  for (const r of rows) await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${r.name}"`);
}

export async function readState(db: PrismaClient, key: string): Promise<string | null> {
  const rows = (await db.$queryRawUnsafe(`SELECT "value" FROM "CloudSyncState" WHERE "key" = ?`, key)) as { value: string }[];
  return rows[0]?.value ?? null;
}

export async function writeState(db: PrismaClient, key: string, value: string): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO "CloudSyncState" ("key", "value") VALUES (?, ?) ON CONFLICT("key") DO UPDATE SET "value" = excluded."value"`,
    key,
    value
  );
}

/**
 * Journal every existing row of each synced table once, so the cloud copy starts complete.
 * Done per table: a till that synced before newer tables were added back-fills just those.
 * A restored backup is a new file and back-fills again; enabling sync again resets it.
 */
export async function backfillOnce(db: PrismaClient): Promise<boolean> {
  const legacy = await readState(db, 'backfilled');
  let done: string[] = [];
  try {
    done = JSON.parse((await readState(db, 'backfilledEntities')) || '[]');
  } catch {
    done = [];
  }
  if (legacy === '1') done = Array.from(new Set([...done, ...FIRST_VERSION_ENTITIES]));
  // Staff rows were first sent without password hashes: send them again once
  if ((await readState(db, 'staffHashesSent')) !== '1') {
    done = done.filter((e) => e !== 'staff_user');
    await writeState(db, 'staffHashesSent', '1');
  }
  const todo = SYNCED_TABLES.filter((t) => !done.includes(t.entity));
  if (!todo.length) return false;
  for (const t of todo) {
    const id = `"${t.idField || 'id'}"`;
    const where = t.syncIf ? ` WHERE ${t.syncIf('NEW').replace(/^NEW\./, '')}` : '';
    try {
      await db.$executeRawUnsafe(`INSERT INTO "CloudChange" ("entity", "entityId") SELECT '${t.entity}', ${id} FROM "${t.table}"${where}`);
      done.push(t.entity);
    } catch (err) {
      console.warn('[CloudSync] backfill', t.table, (err as Error).message);
    }
  }
  await writeState(db, 'backfilledEntities', JSON.stringify(done));
  await writeState(db, 'backfilled', '0');
  return true;
}

/** Forget the back-fill so the next sync sends every row again (re-enabling sync). */
export async function resetBackfill(db: PrismaClient): Promise<void> {
  await writeState(db, 'backfilled', '0');
  await writeState(db, 'backfilledEntities', '[]');
}

export interface JournalEntry {
  seq: number;
  entity: SyncedEntity;
  entityId: string;
}

export async function readJournal(db: PrismaClient, afterSeq: number, limit: number): Promise<JournalEntry[]> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT "seq", "entity", "entityId" FROM "CloudChange" WHERE "seq" > ? ORDER BY "seq" ASC LIMIT ?`,
    afterSeq,
    limit
  )) as { seq: number | bigint; entity: SyncedEntity; entityId: string }[];
  return rows.map((r) => ({ seq: Number(r.seq), entity: r.entity, entityId: String(r.entityId) }));
}

/** Put rows back in the journal (e.g. the server did not accept their type yet: retried later). */
export async function requeue(db: PrismaClient, items: { entity: string; id: string }[]): Promise<void> {
  for (const it of items) {
    await db.$executeRawUnsafe(`INSERT INTO "CloudChange" ("entity", "entityId") VALUES (?, ?)`, it.entity, it.id);
  }
}

export async function pruneJournal(db: PrismaClient, upToSeq: number): Promise<void> {
  await db.$executeRawUnsafe(`DELETE FROM "CloudChange" WHERE "seq" <= ?`, upToSeq);
}

export async function pendingJournalCount(db: PrismaClient, afterSeq: number): Promise<number> {
  const rows = (await db.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM "CloudChange" WHERE "seq" > ?`, afterSeq)) as { n: number | bigint }[];
  return Number(rows[0]?.n ?? 0);
}
