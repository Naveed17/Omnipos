import type { PrismaClient } from '@prisma/client';

/**
 * Local change journal for cloud sync. SQLite triggers append (entity, entityId) to
 * "CloudChange" on every insert / update / delete of a synced table, so every write path
 * (sales, offline replays, imports, restores) is captured without touching the routes, and
 * rows with a back-dated date are never missed. The sync client pushes the journal in order
 * and deletes what the server accepted.
 */

/** Cloud entity → Prisma model delegate and SQLite table. */
export const SYNCED_TABLES = [
  { entity: 'order', model: 'order', table: 'Order' },
  { entity: 'order_refund', model: 'orderRefund', table: 'OrderRefund' },
  { entity: 'stock_movement', model: 'stockMovement', table: 'StockMovement' },
  { entity: 'stock_alert', model: 'stockAlert', table: 'StockAlert' },
  { entity: 'expense', model: 'expense', table: 'Expense' },
  { entity: 'khata_customer', model: 'customerKhata', table: 'CustomerKhata' },
  { entity: 'khata_transaction', model: 'khataTransaction', table: 'KhataTransaction' },
  { entity: 'activity_log', model: 'activityLog', table: 'ActivityLog' },
  { entity: 'product', model: 'product', table: 'Product' },
  { entity: 'category', model: 'category', table: 'Category' },
  { entity: 'cash_drawer', model: 'cashDrawer', table: 'CashDrawer' },
  { entity: 'vendor', model: 'vendor', table: 'Vendor' },
  { entity: 'vendor_transaction', model: 'vendorTransaction', table: 'VendorTransaction' },
  { entity: 'purchase_bill', model: 'purchaseBill', table: 'PurchaseBill' },
  { entity: 'staff_user', model: 'staffUser', table: 'StaffUser' },
] as const;

export type SyncedEntity = (typeof SYNCED_TABLES)[number]['entity'];

const TRIGGER_PREFIX = 'cloudchg_';

function triggerSql(): string[] {
  const out: string[] = [];
  const add = (table: string, entity: string, newId: string, oldId: string) => {
    const t = table.toLowerCase();
    out.push(
      `CREATE TRIGGER IF NOT EXISTS "${TRIGGER_PREFIX}${t}_ins" AFTER INSERT ON "${table}" BEGIN INSERT INTO "CloudChange" ("entity", "entityId") VALUES ('${entity}', NEW.${newId}); END`,
      `CREATE TRIGGER IF NOT EXISTS "${TRIGGER_PREFIX}${t}_upd" AFTER UPDATE ON "${table}" BEGIN INSERT INTO "CloudChange" ("entity", "entityId") VALUES ('${entity}', NEW.${newId}); END`,
      `CREATE TRIGGER IF NOT EXISTS "${TRIGGER_PREFIX}${t}_del" AFTER DELETE ON "${table}" BEGIN INSERT INTO "CloudChange" ("entity", "entityId") VALUES ('${entity}', OLD.${oldId}); END`
    );
  };
  for (const t of SYNCED_TABLES) add(t.table, t.entity, '"id"', '"id"');
  // A line change is a change of its order (lines travel inside the order)
  add('OrderItem', 'order', '"orderId"', '"orderId"');
  return out;
}

const EXPECTED_TRIGGERS = (SYNCED_TABLES.length + 1) * 3;

/** Creates the journal, its triggers and the state table. Idempotent and cheap when present. */
export async function ensureChangeJournal(db: PrismaClient): Promise<void> {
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
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CloudSyncState" (
      "key" TEXT NOT NULL PRIMARY KEY,
      "value" TEXT NOT NULL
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

/** Sync switched off: stop journalling (the journal and cursor stay for when it is switched on again). */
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
 * First sync of this database: journal every existing row once so the cloud mirror starts
 * complete. Runs once per database file (a restored backup is a new file and back-fills again).
 */
export async function backfillOnce(db: PrismaClient): Promise<boolean> {
  if ((await readState(db, 'backfilled')) === '1') return false;
  for (const t of SYNCED_TABLES) {
    try {
      await db.$executeRawUnsafe(`INSERT INTO "CloudChange" ("entity", "entityId") SELECT '${t.entity}', "id" FROM "${t.table}"`);
    } catch (err) {
      console.warn('[CloudSync] backfill', t.table, (err as Error).message);
    }
  }
  await writeState(db, 'backfilled', '1');
  return true;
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

export async function pruneJournal(db: PrismaClient, upToSeq: number): Promise<void> {
  await db.$executeRawUnsafe(`DELETE FROM "CloudChange" WHERE "seq" <= ?`, upToSeq);
}

export async function pendingJournalCount(db: PrismaClient, afterSeq: number): Promise<number> {
  const rows = (await db.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM "CloudChange" WHERE "seq" > ?`, afterSeq)) as { n: number | bigint }[];
  return Number(rows[0]?.n ?? 0);
}
