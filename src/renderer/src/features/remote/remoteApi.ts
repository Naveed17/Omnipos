/**
 * Owner's admin PC: calls to the online admin API through the main process
 * (window.posApi.cloudAdmin.request), which holds the device token.
 */

export class RemoteError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message);
  }
}

function api() {
  const c = typeof window !== 'undefined' ? window.posApi?.cloudAdmin : undefined;
  if (!c) throw new RemoteError('The admin console runs only in the Omnipos desktop app.', 0, 'no_desktop');
  return c;
}

export const isRemoteAvailable = (): boolean => typeof window !== 'undefined' && !!window.posApi?.cloudAdmin;

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const out = await api().request<T>(method, path, body);
  if (!out.ok) throw new RemoteError(out.error || `Request failed (${out.status})`, out.status, out.code);
  return out.data as T;
}

export const remoteGet = <T>(path: string) => request<T>('GET', path);
export const remotePost = <T>(path: string, body?: unknown) => request<T>('POST', path, body);

/** True when the server no longer accepts this PC (removed by another admin device, license off). */
export function isAccessLost(err: unknown): boolean {
  const e = err as RemoteError;
  return e instanceof RemoteError && (e.status === 401 || ['device_revoked', 'invalid_token', 'license_disabled', 'license_expired'].includes(String(e.code)));
}

export function newCommandId(): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `adm_${Date.now().toString(36)}_${rand}`;
}

export const todayLocal = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export const shiftDay = (day: string, delta: number): string => {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
};

/* ── Shapes returned by the admin API (see omnipos-server src/cloud) ───── */

export interface RemoteDevice {
  id: string;
  role: 'cashier-desktop' | 'admin-desktop' | 'admin-mobile';
  name: string;
  status: 'active' | 'pending' | 'revoked';
  platform: string | null;
  appVersion: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  lastPushAt: string | null;
  fingerprint: string;
}

export interface ProfitReport {
  totalGrossSales: number;
  totalDiscounts: number;
  netSales: number;
  totalRefunds: number;
  estimatedCOGS: number;
  grossProfit: number;
  totalExpenses: number;
  netProfit: number;
  totalOrdersCount: number;
  totalRefundsCount: number;
  totalUnitsSold: number;
  isRealCostUsed: boolean;
  paymentBreakdown: Record<string, number>;
  topSellingItems: { key: string; name: string; quantity: number; revenue: number; profit: number }[];
  expensesByCategory: { category: string; amount: number }[];
}

export interface DailySummary {
  date: string;
  report: ProfitReport | null;
  drawer: { openingFloat?: number; cashSales?: number; cashIn?: number; cashOut?: number; closingCash?: number | null; status?: string } | null;
  reportUpdatedAt: string | null;
  till: { name: string; lastPushAt: string | null } | null;
  stockAlerts: { productId: string; productName: string; level: 'low' | 'out'; stockAtAlert: number; limitAtAlert: number | null }[];
  pendingCommands: number;
}

export interface RangeSummary {
  days: { date: string; netSales: number; netProfit: number; orders: number }[];
  total: Partial<ProfitReport>;
}

/** Product row as the till pushed it (Prisma Product). Stock is openingStock (base unit). */
export interface RemoteProduct {
  id: string;
  name: string;
  category: string;
  module: string;
  price: number;
  costPrice: number | null;
  openingStock: number | null;
  minThreshold: number | null;
  unit: string | null;
  barcode: string | null;
  skuCode: string | null;
  isAvailable: boolean;
  updatedAt: string;
}

export interface RemoteCommand {
  id: string;
  type: 'product.update' | 'product.create' | 'category.upsert' | 'stock.movement' | 'user.upsert';
  payload: any;
  status: 'pending' | 'applied' | 'failed';
  createdBy: string | null;
  createdAt: string;
  appliedAt: string | null;
  result: any;
  error: string | null;
}

export interface RemoteActivityEntry {
  id: string;
  data: { at: string; userName?: string; action: string; entity: string; summary: string; amount?: number | null; status?: string };
}
