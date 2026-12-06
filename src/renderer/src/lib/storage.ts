/**
 * Storage abstraction layer.
 *
 * Everything in the app reads/writes through this file, not localStorage
 * directly. Today it's backed by localStorage; when this project is
 * wrapped in Tauri, only this file needs to change (e.g. to Tauri's fs
 * or SQL plugin) — components and pages stay untouched.
 */

const isBrowser = typeof window !== "undefined";

/**
 * Sample contact details the settings page used to start with. Saved with the store's own name,
 * they printed a made-up phone and address on invoices, so they are read as "not set".
 */
const SAMPLE_STORE_VALUES: Record<string, string[]> = {
  phone: ['+92 300 1234567'],
  address: ['Shop #12, Commercial Area, Main Boulevard', 'Main Commercial Area'],
  paymentQrNumber: ['0300 1234567'],
};

function withoutSampleStoreValues<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  const out: any = { ...(value as any) };
  for (const [field, samples] of Object.entries(SAMPLE_STORE_VALUES)) {
    if (typeof out[field] === "string" && samples.includes(out[field].trim())) out[field] = "";
  }
  return out;
}

function readRaw<T>(key: string, fallback: T): T {
  if (!isBrowser) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return key === "pos.storeSettings" ? withoutSampleStoreValues(fallback) : fallback;
    const parsed = JSON.parse(raw) as T;
    return key === "pos.storeSettings" ? withoutSampleStoreValues(parsed) : parsed;
  } catch {
    return fallback;
  }
}

function writeRaw<T>(key: string, value: T): void {
  if (!isBrowser) return;
  window.localStorage.setItem(key, JSON.stringify(value));
}

export const storage = {
  getList<T>(key: string): T[] {
    return readRaw<T[]>(key, []);
  },
  setList<T>(key: string, value: T[]): void {
    writeRaw(key, value);
  },
  getItem<T>(key: string, fallback: T): T {
    return readRaw<T>(key, fallback);
  },
  setItem<T>(key: string, value: T): void {
    writeRaw(key, value);
  },
};

// Storage keys — collected here so they're easy to audit and never collide.
export const KEYS = {
  products: "pos.products",
  categories: "pos.categories",
  orders: "pos.orders",
  stockMovements: "pos.stockMovements",
  quotations: "pos.quotations",
  storeSettings: "pos.storeSettings",
} as const;
