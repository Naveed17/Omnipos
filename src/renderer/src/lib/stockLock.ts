import { getTenantHeaders, resolveApiUrl } from './api';

/** Stock In / Stock Out PIN lock settings as the backend shares them (never the PIN or its hash). */
export interface StockLockConfig {
  /** Lock is on and a PIN is set. */
  enabled: boolean;
  /** Minutes without use before Stock In / Stock Out lock again. */
  timeoutMinutes: number;
  hasPin: boolean;
}

export const STOCK_LOCK_TIMEOUTS = [1, 5, 10, 15, 30, 60];

/** Fired on window after the admin saves the lock settings, so the app re-reads them. */
export const STOCK_LOCK_CHANGED_EVENT = 'omnipos:stock-lock-changed';

async function call(path: string, init?: RequestInit): Promise<Response> {
  const base = await resolveApiUrl();
  const headers = await getTenantHeaders();
  return fetch(`${base}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...headers, ...(init?.headers || {}) },
  });
}

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (data?.error) return String(data.error);
  } catch {
    /* not JSON */
  }
  return fallback;
}

/** Current settings. A backend without the lock (404) counts as "off". */
export async function fetchStockLock(): Promise<StockLockConfig> {
  const res = await call('/api/stock-lock');
  if (res.status === 404) return { enabled: false, timeoutMinutes: 15, hasPin: false };
  if (!res.ok) throw new Error(await errorText(res, 'Could not read the stock lock settings.'));
  const data = await res.json();
  return {
    enabled: !!data?.enabled,
    timeoutMinutes: Number(data?.timeoutMinutes) || 15,
    hasPin: !!data?.hasPin,
  };
}

/** Save the settings (admin only). Leave pin empty to keep the current PIN. */
export async function saveStockLock(input: { enabled: boolean; timeoutMinutes: number; pin?: string }): Promise<StockLockConfig> {
  const res = await call('/api/stock-lock', { method: 'POST', body: JSON.stringify(input) });
  if (!res.ok) throw new Error(await errorText(res, 'Could not save the stock lock settings.'));
  const data = await res.json();
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(STOCK_LOCK_CHANGED_EVENT));
  return { enabled: !!data?.enabled, timeoutMinutes: Number(data?.timeoutMinutes) || 15, hasPin: !!data?.hasPin };
}

/** Check a PIN on the backend. */
export async function verifyStockPin(pin: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await call('/api/stock-lock/verify', { method: 'POST', body: JSON.stringify({ pin }) });
    if (res.ok) return { ok: true };
    return { ok: false, error: await errorText(res, 'Wrong PIN.') };
  } catch {
    return { ok: false, error: 'Could not check the PIN. Is the app backend running?' };
  }
}
