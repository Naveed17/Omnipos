import { app, ipcMain, safeStorage } from 'electron';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { getDeviceName, getHardwareId, getLicenseApiBase } from '../license/license.ipc';

/**
 * Owner's admin PC ("admin-desktop" cloud device). This PC does not sell: it connects to the
 * online account with the license key + license admin login and then works only through the
 * cloud admin API (reports, remote inventory, devices). The device token stays in the main
 * process (encrypted with safeStorage); the renderer reaches the API through cloudAdmin:request,
 * which only allows the admin API paths.
 */

const ROLE = 'admin-desktop';
const REQUEST_TIMEOUT_MS = 30_000;
const ALLOWED_PATH = /^\/(admin\/[A-Za-z0-9/_\-.%]+|devices\/me)(\?[^#]*)?$/;

interface AdminConfig {
  licenseKey: string;
  licenseName?: string;
  deviceId?: string;
  deviceName?: string;
  status?: 'active' | 'pending';
  token: string;
  /** PIN that unlocks the console on this PC (PBKDF2, see hashPin) */
  pinHash?: string;
  pinFails?: number;
  pinLockedUntil?: number;
}

/* ── PIN lock ───────────────────────────────────────────────────────────
 * The console opens locked; the main process refuses admin API calls until the PIN is entered
 * (so hiding the lock screen is not enough). Wrong PINs: 5 free tries, then a growing wait.
 * A forgotten PIN means disconnecting and connecting again with the license admin login.
 */
const PIN_RE = /^\d{4,8}$/;
const FREE_TRIES = 5;
const MAX_WAIT_MS = 15 * 60_000;
let unlocked = false;

function hashPin(pin: string): string {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(pin, salt, 120_000, 32, 'sha256');
  return `pbkdf2$sha256$120000$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function checkPin(pin: string, stored: string): boolean {
  const [, , iter, saltB64, hashB64] = stored.split('$');
  const expected = Buffer.from(hashB64 || '', 'base64');
  if (!expected.length) return false;
  const actual = pbkdf2Sync(pin, Buffer.from(saltB64 || '', 'base64'), Number(iter), expected.length, 'sha256');
  return timingSafeEqual(actual, expected);
}

export interface PinResult {
  ok: boolean;
  error?: string;
  retryAfterMs?: number;
}

/** Wrong-PIN bookkeeping: returns the wait before the next try. */
function failPin(cfg: AdminConfig): PinResult {
  const fails = (cfg.pinFails || 0) + 1;
  const wait = fails >= FREE_TRIES ? Math.min(MAX_WAIT_MS, 30_000 * 2 ** (fails - FREE_TRIES)) : 0;
  writeConfig({ ...cfg, pinFails: fails, pinLockedUntil: wait ? Date.now() + wait : undefined });
  return {
    ok: false,
    error: wait ? `Wrong PIN. Try again in ${Math.ceil(wait / 1000)} seconds.` : `Wrong PIN. ${FREE_TRIES - fails} tries left before a wait.`,
    retryAfterMs: wait || undefined,
  };
}

function waitLeft(cfg: AdminConfig): PinResult | null {
  const left = (cfg.pinLockedUntil || 0) - Date.now();
  return left > 0 ? { ok: false, error: `Too many wrong PINs. Try again in ${Math.ceil(left / 1000)} seconds.`, retryAfterMs: left } : null;
}

export function cloudAdminUnlock(pin: string): PinResult {
  const cfg = readConfig();
  if (!cfg?.pinHash) return { ok: false, error: 'No PIN is set on this PC yet.' };
  const wait = waitLeft(cfg);
  if (wait) return wait;
  if (!checkPin(String(pin || ''), cfg.pinHash)) return failPin(cfg);
  writeConfig({ ...cfg, pinFails: 0, pinLockedUntil: undefined });
  unlocked = true;
  return { ok: true };
}

export function cloudAdminLock(): void {
  unlocked = false;
}

/**
 * Set or change the PIN. Changing needs the current PIN. Setting the first PIN needs either a
 * session unlocked by a fresh connect, or the license admin login again (older connections).
 */
export async function cloudAdminSetPin(input: { pin: string; currentPin?: string; adminUsername?: string; adminPassword?: string }): Promise<PinResult> {
  const cfg = readConfig();
  if (!cfg) return { ok: false, error: 'This PC is not connected.' };
  const pin = String(input?.pin || '');
  if (!PIN_RE.test(pin)) return { ok: false, error: 'Use 4 to 8 digits.' };
  if (cfg.pinHash) {
    const wait = waitLeft(cfg);
    if (wait) return wait;
    if (!checkPin(String(input.currentPin || ''), cfg.pinHash)) return failPin(cfg);
  } else if (!unlocked) {
    const again = await cloudAdminConnect({ licenseKey: cfg.licenseKey, username: String(input.adminUsername || ''), password: String(input.adminPassword || '') });
    if (!again.ok) return { ok: false, error: again.error || 'Admin login failed.' };
  }
  const fresh = readConfig()!;
  writeConfig({ ...fresh, pinHash: hashPin(pin), pinFails: 0, pinLockedUntil: undefined });
  unlocked = true;
  return { ok: true };
}

export interface CloudAdminStatus {
  connected: boolean;
  /** A PIN is set on this PC */
  hasPin: boolean;
  /** The console is unlocked in this session */
  unlocked: boolean;
  deviceId: string | null;
  status: 'active' | 'pending' | null;
  licenseKey: string | null;
  licenseName: string | null;
  deviceName: string | null;
}

export interface CloudAdminResult<T = any> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  code?: string;
}

const configPath = () => join(app.getPath('userData'), 'cloud-admin.json');

function readConfig(): AdminConfig | null {
  try {
    if (!existsSync(configPath())) return null;
    const cfg = JSON.parse(readFileSync(configPath(), 'utf-8')) as AdminConfig;
    return cfg?.token && cfg.licenseKey ? cfg : null;
  } catch {
    return null;
  }
}

function writeConfig(cfg: AdminConfig): void {
  writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf-8');
}

function seal(token: string): string {
  try {
    if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(token).toString('base64');
  } catch {
    /* fall through */
  }
  return token;
}

function unseal(stored: string): string | null {
  if (!stored.startsWith('enc:')) return stored;
  try {
    return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
  } catch {
    return null;
  }
}

function maskKey(key: string): string {
  return key.length > 9 ? `${key.slice(0, 9)}…${key.slice(-4)}` : key;
}

async function call<T>(method: 'GET' | 'POST', path: string, token: string | null, body?: unknown): Promise<CloudAdminResult<T>> {
  try {
    const res = await fetch(`${getLicenseApiBase()}/v1${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json?.ok === false) {
      const inner = json?.message && typeof json.message === 'object' ? json.message : json;
      return { ok: false, status: res.status, code: inner?.code, error: inner?.error || inner?.message || `Server error ${res.status}` };
    }
    return { ok: true, status: res.status, data: json as T };
  } catch (err) {
    return { ok: false, status: 0, code: 'offline', error: 'Cannot reach the Omnipos server. Check the internet connection.' };
  }
}

export function cloudAdminStatus(): CloudAdminStatus {
  const cfg = readConfig();
  return {
    connected: !!cfg,
    hasPin: !!cfg?.pinHash,
    unlocked: !!cfg && unlocked,
    deviceId: cfg?.deviceId ?? null,
    status: cfg?.status ?? null,
    licenseKey: cfg ? maskKey(cfg.licenseKey) : null,
    licenseName: cfg?.licenseName ?? null,
    deviceName: cfg?.deviceName ?? null,
  };
}

/** Register this PC as the license's admin-desktop device. */
export async function cloudAdminConnect(input: { licenseKey: string; username: string; password: string }): Promise<CloudAdminResult<CloudAdminStatus>> {
  const licenseKey = String(input?.licenseKey || '').trim().toUpperCase();
  if (!licenseKey || !input?.username || !input?.password) {
    return { ok: false, status: 400, error: 'Enter the license key, admin username and password.' };
  }
  const out = await call<any>('POST', '/devices/register', null, {
    licenseKey,
    role: ROLE,
    fingerprint: getHardwareId(),
    name: getDeviceName(),
    platform: process.platform,
    appVersion: app.getVersion(),
    adminUsername: input.username,
    adminPassword: input.password,
  });
  if (!out.ok) return { ok: false, status: out.status, code: out.code, error: out.error };
  const prev = readConfig();
  writeConfig({
    ...(prev && prev.licenseKey === licenseKey ? { pinHash: prev.pinHash } : {}),
    licenseKey,
    licenseName: out.data?.license?.name,
    deviceId: out.data?.device?.id,
    deviceName: out.data?.device?.name,
    status: out.data?.device?.status === 'active' ? 'active' : 'pending',
    token: seal(String(out.data.token)),
  });
  // The admin login was just entered: this session is unlocked
  unlocked = true;
  return { ok: true, status: 200, data: cloudAdminStatus() };
}

export function cloudAdminDisconnect(): CloudAdminStatus {
  unlocked = false;
  try {
    if (existsSync(configPath())) unlinkSync(configPath());
  } catch {
    /* ignore */
  }
  return cloudAdminStatus();
}

/** Admin API call on behalf of the renderer (admin paths only). */
export async function cloudAdminRequest(method: string, path: string, body?: unknown): Promise<CloudAdminResult> {
  const cfg = readConfig();
  if (!cfg) return { ok: false, status: 401, code: 'not_connected', error: 'This PC is not connected as the admin PC.' };
  if (!unlocked) return { ok: false, status: 423, code: 'locked', error: 'The admin console is locked. Enter the PIN.' };
  const m = method === 'POST' ? 'POST' : method === 'GET' ? 'GET' : null;
  if (!m || typeof path !== 'string' || !ALLOWED_PATH.test(path) || path.includes('..')) {
    return { ok: false, status: 400, code: 'bad_path', error: 'Not an admin API path.' };
  }
  const token = unseal(cfg.token);
  if (!token) return { ok: false, status: 401, code: 'token_unreadable', error: 'Saved sign-in cannot be read on this PC. Connect again.' };
  const out = await call<any>(m, path, token, body);
  // Approval may have happened since connecting: remember the device's current state
  if (path === '/devices/me' && out.ok && out.data?.device?.status && out.data.device.status !== cfg.status) {
    writeConfig({ ...cfg, status: out.data.device.status === 'active' ? 'active' : 'pending' });
  }
  return out;
}

export function registerCloudAdminIpc(): void {
  ipcMain.handle('cloudAdmin:status', () => cloudAdminStatus());
  ipcMain.handle('cloudAdmin:connect', (_e, input) => cloudAdminConnect(input));
  ipcMain.handle('cloudAdmin:disconnect', () => cloudAdminDisconnect());
  ipcMain.handle('cloudAdmin:unlock', (_e, pin: string) => cloudAdminUnlock(pin));
  ipcMain.handle('cloudAdmin:lock', () => cloudAdminLock());
  ipcMain.handle('cloudAdmin:setPin', (_e, input) => cloudAdminSetPin(input));
  ipcMain.handle('cloudAdmin:request', (_e, method: string, path: string, body?: unknown) => cloudAdminRequest(method, path, body));
}
