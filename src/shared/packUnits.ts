/**
 * Multi-level packaging units (e.g. 1 Carton = 10 Box, 1 Box = 10 Strip, 1 Strip = 10 Tablet).
 *
 * Stock is always kept in the product's base unit (Tablet). Each pack level stores how many
 * base units it holds (`qtyInBase`), so converting any level is one multiplication.
 *
 * Older products have a single conversion (`primaryUnit` + `conversionRate`). They are read as
 * one pack level whose key is 'primary', exactly as before, so their sales, returns and
 * reports keep working. Products that have `packUnits` use the key `pack:<UNIT>` per level.
 * When pack levels are saved, `primaryUnit` / `conversionRate` are kept in step with the
 * largest level so code that only knows the single conversion still sees a valid one.
 */

export interface PackUnit {
  /** Unit name, e.g. "BOX" */
  unit: string;
  /** Base units in one of this unit, e.g. 100 Tablets in a Box */
  qtyInBase: number;
  /** Optional selling price for one of this unit; empty = base price × qtyInBase */
  price?: number;
}

/** A pack level as the app uses it: `key` is what goes into a line's `selectedUnit`. */
export interface PackLevel {
  key: string;
  unit: string;
  factor: number;
  price?: number;
}

/** selectedUnit of a line sold / received in the base unit. */
export const BASE_UNIT_KEY = 'secondary';
/** selectedUnit of a line in the legacy single wholesale unit. */
export const LEGACY_PACK_KEY = 'primary';

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function packKey(unit: string): string {
  return `pack:${unit.trim().toUpperCase()}`;
}

/** Pack levels from the stored JSON (string or array), cleaned and sorted smallest first. */
export function parsePackUnits(raw: unknown): PackUnit[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return [];
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: PackUnit[] = [];
  for (const item of list) {
    const unit = String((item as any)?.unit ?? '').trim().toUpperCase();
    const qtyInBase = round3(Number((item as any)?.qtyInBase));
    if (!unit || !Number.isFinite(qtyInBase) || qtyInBase <= 1 || seen.has(unit)) continue;
    seen.add(unit);
    const price = Number((item as any)?.price);
    out.push({ unit, qtyInBase, ...(Number.isFinite(price) && price > 0 ? { price } : {}) });
  }
  return out.sort((a, b) => a.qtyInBase - b.qtyInBase);
}

type PackSource = {
  packUnits?: unknown;
  primaryUnit?: string | null;
  conversionRate?: number | null;
};

/**
 * The product's pack levels above the base unit, largest first. Falls back to the legacy
 * single conversion (key 'primary'); empty when the product has neither.
 */
export function getPackLevels(p?: PackSource | null): PackLevel[] {
  if (!p) return [];
  const packs = parsePackUnits(p.packUnits);
  if (packs.length) {
    return packs
      .map((u) => ({ key: packKey(u.unit), unit: u.unit, factor: u.qtyInBase, ...(u.price ? { price: u.price } : {}) }))
      .reverse();
  }
  const rate = Number(p.conversionRate || 0);
  if (p.primaryUnit && rate > 1) return [{ key: LEGACY_PACK_KEY, unit: p.primaryUnit, factor: rate }];
  return [];
}

/** Base units in one of the line's unit (`selectedUnit`): 1 for the base unit or unknown units. */
export function unitFactorFor(selectedUnit: unknown, p?: PackSource | null): number {
  if (!selectedUnit || selectedUnit === BASE_UNIT_KEY || !p) return 1;
  if (selectedUnit === LEGACY_PACK_KEY) {
    const rate = Number(p.conversionRate || 0);
    if (rate > 1) return rate;
    const largest = getPackLevels(p)[0];
    return largest ? largest.factor : 1;
  }
  if (typeof selectedUnit === 'string' && selectedUnit.startsWith('pack:')) {
    const wanted = selectedUnit.toUpperCase();
    const level = getPackLevels(p).find((l) => l.key.toUpperCase() === wanted);
    return level ? level.factor : 1;
  }
  return 1;
}

/** Legacy single-conversion fields that match a set of pack levels (largest level). */
export function legacyConversionOf(packs: PackUnit[]): { primaryUnit: string; conversionRate: number } | null {
  if (!packs.length) return null;
  const largest = packs.reduce((a, b) => (b.qtyInBase > a.qtyInBase ? b : a));
  return { primaryUnit: largest.unit, conversionRate: largest.qtyInBase };
}

/**
 * Stock in base units shown as packs, e.g. 2350 → "2 Carton 3 Box 5 Strip" (with leftover
 * base units at the end). Returns "<qty> <base>" when there are no pack levels.
 */
export function formatPackBreakdown(baseQty: number, levels: PackLevel[], baseUnit: string): string {
  const qty = Number(baseQty) || 0;
  if (!levels.length || qty <= 0) return `${round3(qty)} ${baseUnit}`;
  let rest = qty;
  const parts: string[] = [];
  for (const l of [...levels].sort((a, b) => b.factor - a.factor)) {
    const n = Math.floor(round3(rest / l.factor));
    if (n > 0) {
      parts.push(`${n} ${l.unit}`);
      rest = round3(rest - n * l.factor);
    }
  }
  if (rest > 0 || !parts.length) parts.push(`${rest} ${baseUnit}`);
  return parts.join(' ');
}
