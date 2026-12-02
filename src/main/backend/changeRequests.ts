import { BrowserWindow } from 'electron';
import type { Express, NextFunction, Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { getPrisma } from '../database/client';
import { describeChange } from './activityLog';
import { requestUser } from './routes';
import { ownerStaffChanges } from './staffUsers';

/**
 * Two PCs, one shop:
 *  - Cashier PC (with an owner's PC connected): stock, product and settings changes do not
 *    happen at once; they wait as a ChangeRequest until the owner approves them. Sales, returns,
 *    khata, expenses and the drawer never wait.
 *  - Owner's PC (a copy of the till): its changes are sent to the till and applied there, so
 *    the till stays the only place the shop's data changes. It does not bill.
 * The till applies an approved change (or an owner's change) by replaying the original request
 * on its own local API, so every rule (stock ledger, FEFO, averages, permissions, activity log)
 * runs exactly as for a change made at the counter.
 */

export type PcMode = 'standalone' | 'cashier' | 'cashier-approval' | 'owner';

/** Set by the cloud sync client (avoids an import cycle). */
let modeOf: () => PcMode = () => 'standalone';
let sendOwnerChange: (change: { method: string; path: string; body: unknown; by: string; summary: string }) => Promise<void> = async () => {
  throw new Error('Online sync is not running.');
};
let sendDecision: (requestId: string, decision: 'approve' | 'reject', reason: string | null, by: string) => Promise<void> = async () => {
  throw new Error('Online sync is not running.');
};
let sendStaffChange: (user: unknown) => Promise<void> = async () => {
  throw new Error('Online sync is not running.');
};

export function connectChangeRequests(hooks: {
  mode: () => PcMode;
  sendOwnerChange: typeof sendOwnerChange;
  sendDecision: typeof sendDecision;
  sendStaffChange: typeof sendStaffChange;
}): void {
  modeOf = hooks.mode;
  sendOwnerChange = hooks.sendOwnerChange;
  sendDecision = hooks.sendDecision;
  sendStaffChange = hooks.sendStaffChange;
}

/**
 * Header that lets an approved change (or an owner's change) through the gate. The value is
 * random per run and known only to this process, so nothing else on the PC or the LAN can use it.
 */
export const APPROVED_HEADER = 'x-omnipos-approved';
export const APPROVED_TOKEN = randomBytes(18).toString('base64url');

const route = (method: string, re: RegExp) => ({ method, re });

/** Changes on the cashier PC that need the owner's approval. */
const APPROVAL_SCOPE = [
  // Stock in / out / count / corrections, deliveries (GRN)
  route('POST', /^\/api\/stock-movements$/),
  route('POST', /^\/api\/stock-movements\/[^/]+\/reverse$/),
  route('PUT', /^\/api\/stock-movements\/[^/]+$/),
  route('DELETE', /^\/api\/stock-movements\/[^/]+$/),
  route('POST', /^\/api\/purchase-bills$/),
  route('POST', /^\/api\/purchase-bills\/receive$/),
  // Items, prices, categories, alert limits
  route('POST', /^\/api\/products$/),
  route('PUT', /^\/api\/products\/[^/]+$/),
  route('DELETE', /^\/api\/products\/[^/]+$/),
  route('POST', /^\/api\/products\/bulk-import$/),
  route('POST', /^\/api\/products\/alert-limits$/),
  route('POST', /^\/api\/categories$/),
  route('DELETE', /^\/api\/categories\/[^/]+$/),
  route('POST', /^\/api\/categories\/move-items$/),
  // Store settings (private security.* settings are not shared and stay local)
  route('POST', /^\/api\/settings\/(?!security\.)[^/]+$/),
];

/** Counter work the owner's PC does not do (it does not bill). */
const OWNER_REFUSED = [/^\/api\/orders/, /^\/api\/kitchen\//, /^\/api\/cash-drawer/, /^\/api\/database\/wipe/, /^\/api\/sync\//];
/** Local to the owner's PC itself: its own activity notes, PIN lock, alert read marks, approvals. */
const OWNER_LOCAL = [/^\/api\/activity-log$/, /^\/api\/stock-lock/, /^\/api\/stock-alerts\//, /^\/api\/change-requests/];

const inScope = (method: string, path: string) => APPROVAL_SCOPE.some((r) => r.method === method && r.re.test(path));

function notifyApp(): void {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('approvals:changed');
}

const newId = () => `chg_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;

/** Express middleware: decides whether a change happens now, waits for approval, or goes to the till. */
export function changeGateMiddleware() {
  return async (req: Request, res: Response, next: NextFunction) => {
    const method = req.method.toUpperCase();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method) || !req.path.startsWith('/api/')) return next();
    if (req.header(APPROVED_HEADER) === APPROVED_TOKEN) return next();
    const mode = modeOf();

    if (mode === 'owner') {
      if (OWNER_LOCAL.some((re) => re.test(req.path))) return next();
      // Staff list: the owner's edits (new user, password, role, removal) go to the till; the
      // list here is then brought back from the till's copy
      if (req.path === '/api/staff-users' && method === 'PUT') {
        try {
          const changes = await ownerStaffChanges(getPrisma(), req.body);
          for (const user of changes) await sendStaffChange(user);
          return res.json({ ok: true, changed: 0, sent: changes.length });
        } catch (err: any) {
          return res.status(503).json({ error: `Staff change not sent: ${err?.message || 'the online account cannot be reached'}.`, code: 'OWNER_OFFLINE' });
        }
      }
      if (OWNER_REFUSED.some((re) => re.test(req.path))) {
        return res.status(423).json({ error: "This is the owner's PC: billing happens on the cashier PC.", code: 'OWNER_PC_NO_BILLING' });
      }
      try {
        const { summary } = await describeChange(req);
        const by = requestUser(req)?.name || 'Owner';
        await sendOwnerChange({ method, path: req.path, body: req.body ?? {}, by, summary });
        return res.status(409).json({
          error: `Sent to the cashier PC: ${summary}. It is applied there within a minute and then shows here.`,
          code: 'SENT_TO_TILL',
        });
      } catch (err: any) {
        return res.status(503).json({
          error: `Not sent: ${err?.message || 'the online account cannot be reached'}. Try again when this PC is online.`,
          code: 'OWNER_OFFLINE',
        });
      }
    }

    // The admin (the owner) signed in on the cashier PC needs nobody's approval
    if (mode === 'cashier-approval' && inScope(method, req.path) && requestUser(req)?.role !== 'admin') {
      try {
        const reqRow = await holdForApproval(req);
        notifyApp();
        return res.status(409).json({
          error: `Sent to the owner for approval: ${reqRow.summary}. It is applied when the owner approves it.`,
          code: 'PENDING_APPROVAL',
          requestId: reqRow.id,
        });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Could not keep the change for approval.' });
      }
    }
    next();
  };
}

/** Keep a change for the owner. The same change asked twice while waiting is one request. */
async function holdForApproval(req: Request): Promise<{ id: string; summary: string }> {
  const db = getPrisma() as any;
  const method = req.method.toUpperCase();
  const body = JSON.stringify(req.body ?? {});
  const fingerprint = createHash('sha256').update(`${method} ${req.path} ${body}`).digest('hex');
  const pending = await db.changeRequest.findMany({ where: { status: 'pending', method, path: req.path } });
  const same = pending.find((p: any) => createHash('sha256').update(`${p.method} ${p.path} ${p.body}`).digest('hex') === fingerprint);
  if (same) return same;
  const d = await describeChange(req);
  const user = requestUser(req);
  return db.changeRequest.create({
    data: {
      id: newId(),
      method,
      path: req.path,
      body,
      userHeader: req.header('x-omnipos-user') || null,
      userName: user?.name || null,
      summary: d.summary.slice(0, 1000),
      entity: d.entity,
      amount: d.amount ?? null,
      status: 'pending',
      updatedAt: new Date(),
    },
  });
}

/** The till applies a decision (called by the cloud sync client). */
export async function decideOnTill(
  requestId: string,
  decision: 'approve' | 'reject',
  reason: string | null,
  by: string,
  replay: (method: string, path: string, body: unknown, userHeader: string | null) => Promise<any>
): Promise<{ status: string; error?: string }> {
  const db = getPrisma() as any;
  const row = await db.changeRequest.findUnique({ where: { id: requestId } });
  if (!row) return { status: 'missing' };
  if (row.status !== 'pending') return { status: row.status };
  const decidedAt = new Date();
  if (decision === 'reject') {
    await db.changeRequest.update({ where: { id: requestId }, data: { status: 'rejected', reason, decidedBy: by, decidedAt, updatedAt: decidedAt } });
    notifyApp();
    return { status: 'rejected' };
  }
  try {
    const result = await replay(row.method, row.path, JSON.parse(row.body || '{}'), row.userHeader);
    await db.changeRequest.update({
      where: { id: requestId },
      data: { status: 'applied', decidedBy: by, decidedAt, updatedAt: decidedAt, result: JSON.stringify(result ?? null).slice(0, 20000) },
    });
    notifyApp();
    return { status: 'applied' };
  } catch (err: any) {
    // Refused by the till's own rules (e.g. not enough stock by now): final, with the reason
    if (err?.status >= 400 && err.status < 500) {
      await db.changeRequest.update({ where: { id: requestId }, data: { status: 'failed', reason: String(err.message).slice(0, 500), decidedBy: by, decidedAt, updatedAt: decidedAt } });
      notifyApp();
      return { status: 'failed', error: err.message };
    }
    throw err;
  }
}

export function registerChangeRequestRoutes(app: Express): void {
  app.get('/api/change-requests', async (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const rows = await (getPrisma() as any).changeRequest.findMany({
        where: status ? { status } : {},
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      res.json({
        mode: modeOf(),
        requests: rows.map((r: any) => ({
          id: r.id,
          summary: r.summary,
          entity: r.entity,
          amount: r.amount,
          userName: r.userName,
          status: r.status,
          reason: r.reason,
          decidedBy: r.decidedBy,
          decidedAt: r.decidedAt,
          createdAt: r.createdAt,
        })),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  /** Owner's PC: approve or reject a change waiting on the till. */
  app.post('/api/change-requests/:id/decide', async (req: Request, res: Response) => {
    if (modeOf() !== 'owner') return res.status(403).json({ error: "Changes are approved on the owner's PC." });
    const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'reject' ? 'reject' : null;
    if (!decision) return res.status(400).json({ error: 'decision must be approve or reject.' });
    try {
      const by = requestUser(req)?.name || 'Owner';
      await sendDecision(String(req.params.id), decision, typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : null, by);
      res.json({ ok: true, message: decision === 'approve' ? 'Approved: the cashier PC applies it within a minute.' : 'Rejected.' });
    } catch (err: any) {
      res.status(503).json({ error: `Not sent: ${err?.message || 'the online account cannot be reached'}.` });
    }
  });
}
