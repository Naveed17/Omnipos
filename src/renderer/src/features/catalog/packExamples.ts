import type { CategoryProfile } from '@shared/types';

/**
 * Example pack chains shown in the product form's "Pack Sizes / Unit Conversion" section,
 * so a pharmacy sees Carton → Box → Strip → Tablet while an electronics shop sees
 * Carton → Box → PCS. Only placeholders and hints: nothing here is saved.
 */
export interface PackExamples {
  /** Base (retail) unit example, e.g. TABLET */
  base: string;
  /** Pack levels above the base, smallest first, e.g. [STRIP, BOX, CARTON] */
  levels: string[];
  /** Typical count of the next smaller unit in each level, same order as `levels` */
  counts: number[];
}

const GENERIC: PackExamples = { base: 'PCS', levels: ['PACK', 'BOX', 'CARTON'], counts: [6, 10, 12] };

const BY_PROFILE: Partial<Record<CategoryProfile, PackExamples>> = {
  pharmacy: { base: 'TABLET', levels: ['STRIP', 'BOX', 'CARTON'], counts: [10, 10, 10] },
  electronics: { base: 'PCS', levels: ['BOX', 'CARTON'], counts: [10, 20] },
  cctv: { base: 'PCS', levels: ['BOX', 'CARTON'], counts: [4, 10] },
  electric: { base: 'PCS', levels: ['PACK', 'BOX', 'CARTON'], counts: [10, 10, 10] },
  hardware: { base: 'PCS', levels: ['PACK', 'BOX', 'CARTON'], counts: [10, 10, 10] },
  grocery: { base: 'PCS', levels: ['PACK', 'CARTON'], counts: [12, 6] },
  bakery: { base: 'PCS', levels: ['PACK', 'TRAY'], counts: [6, 4] },
  food: { base: 'PCS', levels: ['PACK', 'CARTON'], counts: [12, 6] },
  cosmetics: { base: 'PCS', levels: ['DOZEN', 'CARTON'], counts: [12, 12] },
  apparel: { base: 'PCS', levels: ['DOZEN', 'CARTON'], counts: [12, 10] },
  footwear: { base: 'PAIR', levels: ['DOZEN', 'CARTON'], counts: [12, 6] },
};

export function getPackExamples(profile?: CategoryProfile | null): PackExamples {
  return (profile && BY_PROFILE[profile]) || GENERIC;
}

const title = (u: string) => (u === 'PCS' ? 'Piece' : u.charAt(0) + u.slice(1).toLowerCase());

/** Largest-first chain for the section badge, e.g. "Carton ➔ Box ➔ Strip ➔ Tablet". */
export function packChainLabel(ex: PackExamples): string {
  return [...ex.levels].reverse().concat(ex.base).map(title).join(' ➔ ');
}

/** Placeholder for the unit name of pack row `index` (0 = smallest). */
export function packLevelPlaceholder(ex: PackExamples, index: number): string {
  return `e.g. ${ex.levels[Math.min(index, ex.levels.length - 1)]}`;
}

/** Placeholder for how many smaller units are in pack row `index`. */
export function packCountPlaceholder(ex: PackExamples, index: number): string {
  return `e.g. ${ex.counts[Math.min(index, ex.counts.length - 1)]}`;
}
