import { BrowserWindow } from 'electron';
import type { Express, Request, Response } from 'express';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { getPrisma } from '../database/client';

/**
 * Staff accounts in SQLite ("StaffUser"), so the cloud sync can send them to the owner's admin
 * devices and apply the owner's changes. The app keeps working from its localStorage copy
 * (userStorage); the two are merged by updatedAt (last change wins per user):
 *   PUT  /api/staff-users        the app mirrors its users here (passwords stored as hashes only)
 *   GET  /api/staff-users        the app reads changes made here (by the admin PC / phone)
 *   POST /api/staff-users/apply  one change from the owner's admin device (via cloud sync)
 */

const ITERATIONS = 120_000;

/** Same PBKDF2 format as the license server and the app (features/auth/passwordHash.ts). */
export function hashStaffPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(String(password), salt, ITERATIONS, 32, 'sha256');
  return `pbkdf2$sha256$${ITERATIONS}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

const HASH_RE = /^pbkdf2\$sha256\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/;
const ROLES = ['admin', 'cashier'];
const ALL_ADMIN_PERMISSIONS = ['pos_fastfood', 'pos_omnimart', 'kitchen', 'catalog', 'inventory', 'stock_adjust', 'khata', 'refunds', 'expenses', 'reports', 'admin'];

const time = (v: unknown): number => {
  const t = v ? new Date(v as string).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

function present(row: any) {
  let permissions: string[] = [];
  try {
    permissions = JSON.parse(row.permissions || '[]');
  } catch {
    /* ignore */
  }
  return { ...row, permissions };
}

function notifyApp(): void {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('staff:changed');
}

/** Upsert one user from the app's copy; the newer copy (updatedAt) wins. */
export async function upsertFromApp(db: any, u: any): Promise<boolean> {
  const id = String(u?.id || '').trim();
  if (!id || !u.username) return false;
  const row = await db.staffUser.findUnique({ where: { id } });
  const incomingAt = time(u.updatedAt) || Date.now();
  // Password: only a newer one replaces the stored hash; the plain text is never stored
  const incomingPwAt = time(u.passwordUpdatedAt) || (row ? 0 : time(u.createdAt) || incomingAt);
  let passwordHash: string | undefined;
  let passwordUpdatedAt: Date | undefined;
  if (incomingPwAt > time(row?.passwordUpdatedAt)) {
    if (typeof u.passwordHash === 'string' && HASH_RE.test(u.passwordHash) && !u.password) passwordHash = u.passwordHash;
    else if (typeof u.password === 'string' && u.password.trim()) passwordHash = hashStaffPassword(u.password.trim());
    if (passwordHash) passwordUpdatedAt = new Date(incomingPwAt);
  }
  if (row && incomingAt <= time(row.updatedAt) && !passwordHash) return false;
  const profile =
    !row || incomingAt > time(row.updatedAt)
      ? {
          username: String(u.username).trim().toLowerCase(),
          name: String(u.name || u.username).trim(),
          role: ROLES.includes(u.role) ? u.role : 'cashier',
          permissions: JSON.stringify(Array.isArray(u.permissions) ? u.permissions : []),
          isActive: u.isActive !== false,
          phone: u.phone ? String(u.phone) : null,
          updatedAt: new Date(incomingAt),
          deletedAt: null,
        }
      : {};
  const pw = passwordHash ? { passwordHash, passwordUpdatedAt } : {};
  if (row) {
    await db.staffUser.update({ where: { id }, data: { ...profile, ...pw } });
  } else {
    await db.staffUser.create({ data: { id, createdAt: new Date(time(u.createdAt) || Date.now()), ...profile, ...pw } as any });
  }
  return true;
}

/** Apply one change from the owner's admin device. Returns the stored user (no hash). */
export async function applyRemoteStaffUser(db: any, u: any): Promise<any> {
  const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
  if (!u || typeof u !== 'object') throw fail(400, 'No user in the change.');
  const id = u.id ? String(u.id) : `user_remote_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  const existing = await db.staffUser.findUnique({ where: { id } });
  if (u.deleted === true) {
    // Removed on the owner's PC. Already gone is fine (a repeated command).
    if (!existing || existing.deletedAt) return { id, deleted: true };
    if (existing.role === 'admin' && existing.isActive) {
      const admins = await db.staffUser.count({ where: { role: 'admin', isActive: true, deletedAt: null, NOT: { id } } });
      if (admins === 0) throw fail(409, 'This is the only active admin account; it cannot be removed.');
    }
    const now = new Date();
    await db.staffUser.update({ where: { id }, data: { deletedAt: now, updatedAt: now, isActive: false } });
    return { id, username: existing.username, deleted: true };
  }
  const hasHash = typeof u.passwordHash === 'string' && HASH_RE.test(u.passwordHash);
  // An id with no account here: removed on the cashier PC, unless it is a new account made on
  // the owner's PC (it comes with its own id and a password)
  if (u.id && (existing?.deletedAt || (!existing && !hasHash))) throw fail(404, 'This staff account no longer exists on the cashier PC.');
  if (!existing && !hasHash) throw fail(400, 'A new account needs a password.');

  const username = u.username !== undefined ? String(u.username).trim().toLowerCase() : existing?.username;
  if (!username) throw fail(400, 'Username is required.');
  const clash = await db.staffUser.findFirst({ where: { username, deletedAt: null, NOT: { id } } });
  if (clash) throw fail(409, `Username "${username}" is already used by ${clash.name}.`);

  const role = u.role !== undefined ? (ROLES.includes(u.role) ? u.role : 'cashier') : existing?.role || 'cashier';
  const isActive = u.isActive !== undefined ? u.isActive !== false : existing ? existing.isActive : true;
  // The shop must keep at least one active admin
  if (existing?.role === 'admin' && existing.isActive && (role !== 'admin' || !isActive)) {
    const admins = await db.staffUser.count({ where: { role: 'admin', isActive: true, deletedAt: null, NOT: { id } } });
    if (admins === 0) throw fail(409, 'This is the only active admin account; it cannot be disabled or made a cashier.');
  }
  const permissions = role === 'admin' ? ALL_ADMIN_PERMISSIONS : Array.isArray(u.permissions) ? u.permissions : existing ? JSON.parse(existing.permissions || '[]') : [];
  const now = new Date();
  const data: any = {
    username,
    name: String(u.name ?? existing?.name ?? username).trim(),
    role,
    permissions: JSON.stringify(permissions),
    isActive,
    phone: u.phone !== undefined ? (u.phone ? String(u.phone) : null) : existing?.phone ?? null,
    updatedAt: now,
    deletedAt: null,
    ...(typeof u.passwordHash === 'string' && HASH_RE.test(u.passwordHash) ? { passwordHash: u.passwordHash, passwordUpdatedAt: now } : {}),
  };
  const row = existing
    ? await db.staffUser.update({ where: { id }, data })
    : await db.staffUser.create({ data: { id, createdAt: now, ...data } });
  const { passwordHash: _h, ...safe } = present(row);
  return { ...safe, passwordChanged: !!data.passwordHash };
}

/**
 * Owner's PC: its staff list is a copy of the cashier PC's. Work out what the owner changed in
 * the list the app sends (new, edited, new password, removed) as changes for the cashier PC.
 */
export async function ownerStaffChanges(db: any, body: any): Promise<any[]> {
  const users = Array.isArray(body?.users) ? body.users : [];
  const deletedIds: string[] = Array.isArray(body?.deletedIds) ? body.deletedIds.map(String) : [];
  const rows = await db.staffUser.findMany();
  // Until the cashier PC's list has arrived, this PC's own old users are not sent anywhere
  if (!rows.length) return [];
  const byId = new Map<string, any>(rows.map((r: any) => [r.id, r]));
  const out: any[] = [];
  for (const u of users) {
    const id = String(u?.id || '');
    if (!id || !u.username) continue;
    const row = byId.get(id);
    if (row?.deletedAt) continue;
    const pwAt = time(u.passwordUpdatedAt);
    const newPassword = !row || pwAt > time(row.passwordUpdatedAt);
    let passwordHash: string | undefined;
    if (newPassword) {
      if (typeof u.passwordHash === 'string' && HASH_RE.test(u.passwordHash) && !u.password) passwordHash = u.passwordHash;
      else if (typeof u.password === 'string' && u.password.trim()) passwordHash = hashStaffPassword(u.password.trim());
    }
    if (row && time(u.updatedAt) <= time(row.updatedAt) && !(passwordHash && passwordHash !== row.passwordHash)) continue;
    if (!row && !passwordHash) continue;
    out.push({
      id,
      username: String(u.username).trim().toLowerCase(),
      name: String(u.name || u.username).trim(),
      role: ROLES.includes(u.role) ? u.role : 'cashier',
      permissions: Array.isArray(u.permissions) ? u.permissions : [],
      isActive: u.isActive !== false,
      ...(u.phone ? { phone: String(u.phone) } : {}),
      ...(passwordHash && passwordHash !== row?.passwordHash ? { passwordHash } : {}),
    });
  }
  for (const id of deletedIds) {
    const row = byId.get(id);
    if (row && !row.deletedAt) out.push({ id, deleted: true });
  }
  return out;
}

export function registerStaffUserRoutes(app: Express): void {
  app.get('/api/staff-users', async (_req: Request, res: Response) => {
    try {
      const rows = await (getPrisma() as any).staffUser.findMany({ orderBy: { createdAt: 'asc' } });
      res.json(rows.map(present));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/staff-users', async (req: Request, res: Response) => {
    try {
      const db = getPrisma() as any;
      const users = Array.isArray(req.body?.users) ? req.body.users : [];
      const deletedIds: string[] = Array.isArray(req.body?.deletedIds) ? req.body.deletedIds.map(String) : [];
      let changed = 0;
      for (const u of users) if (await upsertFromApp(db, u)) changed++;
      // A user name belongs to one account: an older copy left behind (the admin made again
      // when the license was activated again) is removed, so the owner's PC does not show it twice
      for (const u of users) {
        const username = String(u?.username || '').trim().toLowerCase();
        if (!u?.id || !username) continue;
        const r = await db.staffUser.updateMany({
          where: { username, deletedAt: null, NOT: { id: String(u.id) } },
          data: { deletedAt: new Date(), updatedAt: new Date(), isActive: false },
        });
        changed += r.count;
      }
      for (const id of deletedIds) {
        const r = await db.staffUser.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date(), updatedAt: new Date(), isActive: false } });
        changed += r.count;
      }
      res.json({ ok: true, changed });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/staff-users/apply', async (req: Request, res: Response) => {
    try {
      const user = await applyRemoteStaffUser(getPrisma(), req.body?.user);
      notifyApp();
      res.json(user);
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err.message });
    }
  });
}
