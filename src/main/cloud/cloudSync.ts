import { app, safeStorage } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPrisma } from '../database/client';
import { getDeviceName, getHardwareId, getLicenseApiBase, getSavedKey } from '../license/license.ipc';
import {
  SYNCED_TABLES,
  backfillOnce,
  dropChangeJournalTriggers,
  ensureChangeJournal,
  pendingJournalCount,
  pruneJournal,
  readJournal,
  readState,
  writeState,
  type SyncedEntity,
} from './changeJournal';

/**
 * Cloud sync for the till (role cashier-desktop). Runs in the Electron main process:
 *   - registers this PC as the license's cashier device (token kept encrypted in userData),
 *   - pushes the local change journal to the server in order,
 *   - pulls admin commands and applies them through the local REST backend (so the till's own
 *     validation, stock ledger and activity log apply), then acks them,
 *   - pushes today's P&L report so the owner sees the same numbers as the till.
 * SQLite stays the truth; nothing here ever blocks a sale. All failures are recorded in the
 * status and retried with back-off.
 */

export type CloudSyncPhase = 'off' | 'no-license' | 'registering' | 'pending-approval' | 'active' | 'revoked' | 'error';

export interface CloudSyncStatus {
  enabled: boolean;
  phase: CloudSyncPhase;
  deviceId: string | null;
  deviceName: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  pendingChanges: number;
  commandsApplied: number;
  message: string | null;
}

interface StoredConfig {
  enabled: boolean;
  licenseKey?: string;
  deviceId?: string;
  deviceName?: string;
  /** Device token, encrypted with safeStorage when available (prefix "enc:"). */
  token?: string;
  phase?: CloudSyncPhase;
}

const ROLE = 'cashier-desktop';
const INTERVAL_MS = 60_000;
const MAX_BACKOFF_MS = 10 * 60_000;
const PUSH_BATCH = 200;
const MAX_PUSH_ROUNDS = 10; // per cycle: up to 2000 changes, the rest next minute
const REPORT_EVERY_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_COMMAND_ATTEMPTS = 5;
const REMOTE_USER = { name: 'Admin (remote)', role: 'admin', permissions: [] as string[] };

const configPath = () => join(app.getPath('userData'), 'cloud-sync.json');

function readConfig(): StoredConfig {
  try {
    if (existsSync(configPath())) return { enabled: false, ...JSON.parse(readFileSync(configPath(), 'utf-8')) };
  } catch {
    /* ignore */
  }
  return { enabled: process.env.OMNIPOS_CLOUD_SYNC === '1' };
}

function writeConfig(cfg: StoredConfig): void {
  try {
    writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[CloudSync] cannot save config:', (err as Error).message);
  }
}

function sealToken(token: string): string {
  try {
    if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(token).toString('base64');
  } catch {
    /* fall through */
  }
  return token;
}

function openToken(stored: string | undefined): string | null {
  if (!stored) return null;
  if (!stored.startsWith('enc:')) return stored;
  try {
    return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
  } catch {
    return null;
  }
}

class HttpError extends Error {
  constructor(
    public status: number,
    public code: string | undefined,
    message: string
  ) {
    super(message);
  }
}

/** JSON-safe copy: BigInt → number, Date → ISO, big inline images and password hashes dropped. */
function toJson(row: any): any {
  return JSON.parse(
    JSON.stringify(row, (k, v) => {
      if (typeof v === 'bigint') return Number(v);
      if (k === 'imageBase64' || k === 'passwordHash' || k === 'password') return undefined;
      return v;
    })
  );
}

function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

class CloudSyncClient {
  private cfg: StoredConfig = readConfig();
  private localApiUrl: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private failures = 0;
  private nextRunAt = 0;
  private lastReportAt = 0;
  private commandAttempts = new Map<string, number>();
  private state: CloudSyncStatus = {
    enabled: false,
    phase: 'off',
    deviceId: null,
    deviceName: null,
    lastSyncAt: null,
    lastError: null,
    pendingChanges: 0,
    commandsApplied: 0,
    message: null,
  };

  start(localApiUrl: string): void {
    this.localApiUrl = localApiUrl.replace(/\/+$/, '');
    this.state.enabled = this.cfg.enabled;
    this.state.deviceId = this.cfg.deviceId ?? null;
    this.state.deviceName = this.cfg.deviceName ?? null;
    this.state.phase = this.cfg.enabled ? (this.cfg.phase === 'revoked' ? 'revoked' : 'registering') : 'off';
    if (this.timer) clearInterval(this.timer);
    // First run shortly after start-up, then every minute (back-off decides whether a tick works)
    setTimeout(() => void this.tick(), 10_000);
    this.timer = setInterval(() => void this.tick(), INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  status(): CloudSyncStatus {
    return { ...this.state, enabled: this.cfg.enabled };
  }

  async enable(): Promise<CloudSyncStatus> {
    // Re-enabling after a pause re-sends everything once (unchanged rows are skipped server side)
    const db = getPrisma();
    await ensureChangeJournal(db);
    await writeState(db, 'backfilled', '0');
    // A removed device asks again (it will wait for the admin's approval)
    this.cfg = { ...this.cfg, enabled: true, ...(this.cfg.phase === 'revoked' ? { token: undefined, phase: undefined } : {}) };
    writeConfig(this.cfg);
    this.state.phase = 'registering';
    this.failures = 0;
    this.nextRunAt = 0;
    await this.tick();
    return this.status();
  }

  async disable(): Promise<CloudSyncStatus> {
    this.cfg = { ...this.cfg, enabled: false };
    writeConfig(this.cfg);
    this.state.phase = 'off';
    try {
      await dropChangeJournalTriggers(getPrisma());
    } catch (err) {
      console.warn('[CloudSync] disable:', (err as Error).message);
    }
    return this.status();
  }

  async syncNow(): Promise<CloudSyncStatus> {
    this.nextRunAt = 0;
    await this.tick();
    return this.status();
  }

  // ── cycle ─────────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    if (this.running || !this.cfg.enabled || !this.localApiUrl) return;
    if (Date.now() < this.nextRunAt) return;
    this.running = true;
    try {
      const key = getSavedKey();
      if (!key) {
        this.state.phase = 'no-license';
        this.state.message = 'Activate the license first.';
        return;
      }
      if (this.cfg.phase === 'revoked') {
        this.state.phase = 'revoked';
        return;
      }
      const db = getPrisma();
      await ensureChangeJournal(db);

      const token = await this.ensureRegistered(key);
      if (!token) return;

      await backfillOnce(db);
      const pushed = await this.pushJournal(token);
      const applied = await this.applyCommands(token);
      if (pushed > 0 || applied > 0 || Date.now() - this.lastReportAt > REPORT_EVERY_MS) {
        await this.pushDailyReports(token);
        // Applying commands wrote new rows (movements, product changes): send them now too
        if (applied > 0) await this.pushJournal(token);
      }

      this.state.pendingChanges = await pendingJournalCount(db, Number((await readState(db, 'pushCursor')) || 0));
      this.state.lastSyncAt = new Date().toISOString();
      this.state.lastError = null;
      this.state.phase = 'active';
      this.state.message = null;
      this.failures = 0;
    } catch (err) {
      this.onError(err);
    } finally {
      this.running = false;
    }
  }

  private onError(err: unknown): void {
    const e = err as HttpError;
    this.state.lastError = e?.message || String(err);
    if (e instanceof HttpError && e.status === 401) {
      // Token replaced or device removed by the admin: stop until the user enables sync again
      const revoked = e.code === 'device_revoked';
      this.cfg = { ...this.cfg, token: undefined, ...(revoked ? { phase: 'revoked' as const } : {}) };
      writeConfig(this.cfg);
      this.state.phase = revoked ? 'revoked' : 'registering';
      this.state.message = revoked ? 'This PC was removed from the online account by the admin.' : null;
    } else if (e instanceof HttpError && e.status === 403) {
      this.state.phase = e.code === 'device_pending' ? 'pending-approval' : 'error';
      this.state.message = e.message;
    } else {
      this.state.phase = this.state.phase === 'active' ? 'active' : 'error';
    }
    this.failures++;
    const delay = Math.min(MAX_BACKOFF_MS, INTERVAL_MS * 2 ** Math.min(this.failures - 1, 4));
    this.nextRunAt = Date.now() + delay - 1000;
    console.warn('[CloudSync]', this.state.lastError);
  }

  // ── server calls ──────────────────────────────────────────────────────

  private async cloud<T = any>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
    const res = await fetch(`${getLicenseApiBase()}/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json?.ok === false) {
      // Nest wraps exception bodies: { message: { ok, code, error } } or { ok, code, error }
      const inner = json?.message && typeof json.message === 'object' ? json.message : json;
      throw new HttpError(res.status, inner?.code, inner?.error || inner?.message || `Server error ${res.status}`);
    }
    return json as T;
  }

  private async ensureRegistered(licenseKey: string): Promise<string | null> {
    let token = this.cfg.licenseKey === licenseKey ? openToken(this.cfg.token) : null;
    if (!token) {
      this.state.phase = 'registering';
      const out = await this.cloud<any>('POST', '/devices/register', null, {
        licenseKey,
        role: ROLE,
        fingerprint: getHardwareId(),
        name: getDeviceName(),
        platform: process.platform,
        appVersion: app.getVersion(),
      });
      token = String(out.token);
      this.cfg = {
        ...this.cfg,
        licenseKey,
        token: sealToken(token),
        deviceId: out.device?.id,
        deviceName: out.device?.name,
        phase: out.device?.status === 'active' ? 'active' : 'pending-approval',
      };
      writeConfig(this.cfg);
      this.state.deviceId = this.cfg.deviceId ?? null;
      this.state.deviceName = this.cfg.deviceName ?? null;
      this.state.message = out.message ?? null;
    }
    if (this.cfg.phase === 'pending-approval') {
      const me = await this.cloud<any>('GET', '/devices/me', token);
      if (me.device?.status !== 'active') {
        this.state.phase = 'pending-approval';
        this.state.message = 'Waiting for the admin to approve this PC.';
        return null;
      }
      this.cfg = { ...this.cfg, phase: 'active' };
      writeConfig(this.cfg);
    }
    return token;
  }

  /** Pushes the journal in order; the cursor moves only past what the server accepted. */
  private async pushJournal(token: string): Promise<number> {
    const db = getPrisma();
    let cursor = Number((await readState(db, 'pushCursor')) || 0);
    let total = 0;
    for (let round = 0; round < MAX_PUSH_ROUNDS; round++) {
      const entries = await readJournal(db, cursor, PUSH_BATCH);
      if (!entries.length) break;
      const lastSeq = entries[entries.length - 1].seq;

      const idsByEntity = new Map<SyncedEntity, Set<string>>();
      for (const e of entries) {
        if (!idsByEntity.has(e.entity)) idsByEntity.set(e.entity, new Set());
        idsByEntity.get(e.entity)!.add(e.entityId);
      }
      const changes: { entity: string; id: string; data?: unknown; deleted?: boolean }[] = [];
      for (const [entity, ids] of idsByEntity) {
        const meta = SYNCED_TABLES.find((t) => t.entity === entity);
        if (!meta) continue;
        const delegate = (db as any)[meta.model];
        const rows: any[] = await delegate.findMany({
          where: { id: { in: Array.from(ids) } },
          ...(entity === 'order' ? { include: { lines: true } } : {}),
        });
        const found = new Map(rows.map((r) => [String(r.id), r]));
        for (const id of ids) {
          const row = found.get(id);
          changes.push(row ? { entity, id, data: toJson(row) } : { entity, id, deleted: true });
        }
      }

      if (changes.length) {
        const out = await this.cloud<any>('POST', '/sync/push', token, { changes });
        if (Array.isArray(out.rejected) && out.rejected.length) console.warn('[CloudSync] rejected:', out.rejected.slice(0, 5));
      }
      cursor = lastSeq;
      await writeState(db, 'pushCursor', String(cursor));
      await pruneJournal(db, cursor);
      total += changes.length;
      if (entries.length < PUSH_BATCH) break;
    }
    return total;
  }

  /** Today's (and yesterday's, for late sales) P&L as the till computes it. */
  private async pushDailyReports(token: string): Promise<void> {
    const db = getPrisma();
    const changes: { entity: string; id: string; data: unknown }[] = [];
    for (const back of [1, 0]) {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - back);
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      end.setMilliseconds(-1);
      const report = await this.local('GET', `/api/reports/analytics?from=${encodeURIComponent(start.toISOString())}&to=${encodeURIComponent(end.toISOString())}`);
      const drawer = await (db as any).cashDrawer.findFirst({ where: { date: { gte: start, lte: end } }, orderBy: { date: 'desc' } });
      changes.push({
        entity: 'daily_report',
        id: localDay(start),
        data: { date: localDay(start), report, drawer: drawer ? toJson(drawer) : null, computedAt: new Date().toISOString() },
      });
    }
    await this.cloud('POST', '/sync/push', token, { changes });
    this.lastReportAt = Date.now();
  }

  // ── admin commands ────────────────────────────────────────────────────

  private async local(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetch(`${this.localApiUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-omnipos-user': Buffer.from(encodeURIComponent(JSON.stringify(REMOTE_USER)), 'utf8').toString('base64'),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new HttpError(res.status, json?.code, json?.error || `Local backend error ${res.status}`);
    return json;
  }

  private async applyCommands(token: string): Promise<number> {
    const { commands } = await this.cloud<{ commands: any[] }>('GET', '/sync/commands?limit=50', token);
    if (!commands?.length) return 0;
    const results: { id: string; status: 'applied' | 'failed'; error?: string; result?: unknown }[] = [];
    for (const cmd of commands) {
      try {
        const result = await this.applyCommand(cmd);
        results.push({ id: cmd.id, status: 'applied', result });
        this.commandAttempts.delete(cmd.id);
      } catch (err) {
        const e = err as HttpError;
        const attempts = (this.commandAttempts.get(cmd.id) || 0) + 1;
        this.commandAttempts.set(cmd.id, attempts);
        // A refusal by the till's rules (4xx) is final; anything else is retried a few times
        if ((e instanceof HttpError && e.status >= 400 && e.status < 500) || attempts >= MAX_COMMAND_ATTEMPTS) {
          results.push({ id: cmd.id, status: 'failed', error: e?.message || String(err) });
          this.commandAttempts.delete(cmd.id);
        }
      }
    }
    if (results.length) await this.cloud('POST', '/sync/commands/ack', token, { results });
    const applied = results.filter((r) => r.status === 'applied').length;
    this.state.commandsApplied += applied;
    return applied;
  }

  private async applyCommand(cmd: { id: string; type: string; payload: any; createdBy?: string }): Promise<unknown> {
    const p = cmd.payload || {};
    const by = cmd.createdBy || REMOTE_USER.name;
    const db = getPrisma();
    switch (cmd.type) {
      case 'product.update': {
        const existing = await db.product.findUnique({ where: { id: String(p.productId) } });
        if (!existing) throw new HttpError(404, 'not_found', 'Item not found on the till.');
        const { openingStock: _stock, id: _id, ...patch } = p.patch || {};
        const stale = p.baseUpdatedAt ? new Date(existing.updatedAt).getTime() > new Date(p.baseUpdatedAt).getTime() : false;
        const out = await this.local('PUT', `/api/products/${encodeURIComponent(existing.id)}`, patch);
        return { productId: out.id, updatedAt: out.updatedAt, stale };
      }
      case 'product.create': {
        // POST with an id that already exists updates it (stock untouched), so a retry is safe
        const out = await this.local('POST', '/api/products', p.product);
        return { productId: out.id };
      }
      case 'category.upsert': {
        const out = await this.local('POST', '/api/categories', p.category);
        return { categoryId: out.id };
      }
      case 'stock.movement': {
        const product = await db.product.findUnique({ where: { id: String(p.productId) } });
        if (!product) throw new HttpError(404, 'not_found', 'Item not found on the till.');
        // Deterministic id: the till's ledger returns the existing entry on a repeat, so stock
        // changes once even if the ack was lost
        const out = await this.local('POST', '/api/stock-movements', {
          id: `cmd_${cmd.id}`,
          module: product.module,
          productId: product.id,
          productName: product.name,
          type: p.type === 'out' ? 'out' : 'in',
          quantity: Number(p.quantity),
          unitCost: p.unitCost ?? undefined,
          unitPrice: p.unitPrice ?? undefined,
          reason: p.reason || (p.type === 'out' ? 'Adjustment (remote)' : 'Stock In (remote)'),
          note: p.note || `From ${by}`,
          vendorName: p.vendorName,
          vendorId: p.vendorId,
          referenceInvoice: p.referenceInvoice,
          batchNumber: p.batchNumber,
          expiryDate: p.expiryDate,
          createdBy: by,
        });
        const after = await db.product.findUnique({ where: { id: product.id }, select: { openingStock: true } });
        return { movementId: out.id, stockAfter: after?.openingStock ?? null };
      }
      case 'user.upsert': {
        // Staff account from the owner: applied (and logged) by the till, which also refuses
        // a duplicate username or disabling the last active admin
        const out = await this.local('POST', '/api/staff-users/apply', { user: p.user });
        return { userId: out.id, username: out.username, passwordChanged: !!out.passwordChanged };
      }
      default:
        throw new HttpError(400, 'unknown_command', `This app version cannot apply "${cmd.type}".`);
    }
  }
}

export const cloudSync = new CloudSyncClient();
