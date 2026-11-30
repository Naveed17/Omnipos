import { Express, Request, Response } from 'express';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { requestUser } from './routes';

/**
 * Stock In / Stock Out PIN lock.
 *
 * The admin turns the lock on in Admin Settings and sets a 4-8 digit PIN. The app then asks for
 * the PIN before it shows Stock In, Stock Out or Receive delivery (GRN). Only a salted scrypt
 * hash of the PIN is stored (AppSetting "security.stockLock"); the PIN is checked here, so the
 * renderer never sees the hash. The generic /api/settings/:key routes refuse "security.*" keys.
 *
 * Unlocking is per app window and in memory only (see StockLockContext in the renderer).
 */

export const STOCK_LOCK_SETTING = 'security.stockLock';
const DEFAULT_TIMEOUT = 15;
const PIN_RE = /^\d{4,8}$/;

/** Wrong PINs in a row before the check pauses, and how long it pauses. */
const MAX_ATTEMPTS = 5;
const PAUSE_MS = 30_000;

interface StoredLock {
  enabled: boolean;
  timeoutMinutes: number;
  pinHash?: string;
  pinSalt?: string;
  updatedAt?: string;
  updatedBy?: string | null;
}

export interface PublicLock {
  enabled: boolean;
  timeoutMinutes: number;
  hasPin: boolean;
}

function scryptHex(pin: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(pin, salt, 32, (err, key) => (err ? reject(err) : resolve(key.toString('hex'))));
  });
}

function normalizeTimeout(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 240 ? n : DEFAULT_TIMEOUT;
}

async function readLock(db: any): Promise<StoredLock> {
  try {
    const row = await db.appSetting.findUnique({ where: { key: STOCK_LOCK_SETTING } });
    const v = row ? JSON.parse(row.value) : null;
    return {
      enabled: !!v?.enabled,
      timeoutMinutes: normalizeTimeout(v?.timeoutMinutes),
      pinHash: typeof v?.pinHash === 'string' ? v.pinHash : undefined,
      pinSalt: typeof v?.pinSalt === 'string' ? v.pinSalt : undefined,
      updatedAt: v?.updatedAt,
      updatedBy: v?.updatedBy ?? null,
    };
  } catch {
    return { enabled: false, timeoutMinutes: DEFAULT_TIMEOUT };
  }
}

function toPublic(lock: StoredLock): PublicLock {
  const hasPin = !!(lock.pinHash && lock.pinSalt);
  return { enabled: lock.enabled && hasPin, timeoutMinutes: lock.timeoutMinutes, hasPin };
}

/** Keys the generic /api/settings/:key routes must not read or write. */
export function isPrivateSettingKey(key: string): boolean {
  return key.startsWith('security.');
}

let failedAttempts = 0;
let pausedUntil = 0;

export function registerStockLockRoutes(app: Express, db: any): void {
  app.get('/api/stock-lock', async (_req: Request, res: Response) => {
    try {
      res.json(toPublic(await readLock(db)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * Save the lock settings: { enabled, timeoutMinutes, pin? }. A new PIN replaces the old one
   * without asking for it (the admin may have forgotten it). Admin Settings access only: the
   * request must carry a signed-in admin, or a user with the "Store & Admin Settings" permission.
   */
  app.post('/api/stock-lock', async (req: Request, res: Response) => {
    try {
      const user = requestUser(req);
      if (!user || !(user.role === 'admin' || user.permissions.includes('admin'))) {
        res.status(403).json({ error: 'Only an admin can change the Stock In / Stock Out lock.', code: 'FORBIDDEN' });
        return;
      }
      const body = req.body || {};
      const current = await readLock(db);
      const next: StoredLock = {
        ...current,
        enabled: !!body.enabled,
        timeoutMinutes: normalizeTimeout(body.timeoutMinutes ?? current.timeoutMinutes),
        updatedAt: new Date().toISOString(),
        updatedBy: user.name || null,
      };
      if (body.pin !== undefined && body.pin !== null && body.pin !== '') {
        const pin = String(body.pin);
        if (!PIN_RE.test(pin)) {
          res.status(400).json({ error: 'The PIN must be 4 to 8 digits.' });
          return;
        }
        next.pinSalt = randomBytes(16).toString('hex');
        next.pinHash = await scryptHex(pin, next.pinSalt);
      }
      if (next.enabled && !(next.pinHash && next.pinSalt)) {
        res.status(400).json({ error: 'Set a PIN before turning the lock on.' });
        return;
      }
      await db.appSetting.upsert({
        where: { key: STOCK_LOCK_SETTING },
        create: { key: STOCK_LOCK_SETTING, value: JSON.stringify(next) },
        update: { value: JSON.stringify(next) },
      });
      failedAttempts = 0;
      pausedUntil = 0;
      res.json(toPublic(next));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  /** Check a PIN: { pin } → 200 { ok: true } or 403 with an error. */
  app.post('/api/stock-lock/verify', async (req: Request, res: Response) => {
    try {
      const now = Date.now();
      if (pausedUntil > now) {
        const seconds = Math.ceil((pausedUntil - now) / 1000);
        res.status(429).json({ error: `Too many wrong PINs. Try again in ${seconds} seconds.`, retryAfter: seconds });
        return;
      }
      const lock = await readLock(db);
      if (!lock.pinHash || !lock.pinSalt) {
        res.json({ ok: true });
        return;
      }
      const pin = String(req.body?.pin ?? '');
      const given = Buffer.from(await scryptHex(pin, lock.pinSalt), 'hex');
      const stored = Buffer.from(lock.pinHash, 'hex');
      if (PIN_RE.test(pin) && given.length === stored.length && timingSafeEqual(given, stored)) {
        failedAttempts = 0;
        res.json({ ok: true });
        return;
      }
      failedAttempts += 1;
      if (failedAttempts >= MAX_ATTEMPTS) {
        failedAttempts = 0;
        pausedUntil = now + PAUSE_MS;
        res.status(429).json({ error: `Wrong PIN. Too many tries, so wait ${PAUSE_MS / 1000} seconds.`, retryAfter: PAUSE_MS / 1000 });
        return;
      }
      const left = MAX_ATTEMPTS - failedAttempts;
      res.status(403).json({ error: `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left before a short wait.`, code: 'WRONG_PIN' });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
