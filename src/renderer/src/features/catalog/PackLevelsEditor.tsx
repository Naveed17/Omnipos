import React from 'react';
import { makeStyles, tokens, Button, Caption1 } from '@fluentui/react-components';
import { Add20Regular, Delete20Regular } from '@fluentui/react-icons';
import { CustomInput } from '@/components/ui';
import type { Product } from '@shared/types';
import { getPackLevels, parsePackUnits, type PackUnit } from '@shared/packUnits';
import { getPackExamples, packCountPlaceholder, packLevelPlaceholder, type PackExamples } from './packExamples';

/**
 * One row of the product form's pack-level editor: "1 <unit> = <contains> <next smaller unit>".
 * Rows are kept smallest first; the first row's smaller unit is the base (retail) unit.
 */
export interface PackRow {
  id: string;
  unit: string;
  contains: number | undefined;
  price: number | undefined;
}

let rowSeq = 0;
const newRowId = () => `pack_${Date.now().toString(36)}_${rowSeq++}`;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Editor rows for a product (its pack levels, or its single wholesale unit). */
export function packRowsFromProduct(p?: Partial<Product> | null): PackRow[] {
  const levels = getPackLevels(p as any).slice().reverse(); // smallest first
  let prev = 1;
  return levels.map((l) => {
    const row: PackRow = { id: newRowId(), unit: l.unit, contains: round3(l.factor / prev), price: l.price };
    prev = l.factor;
    return row;
  });
}

/** Base units held by each row (same order as the rows). */
export function rowBaseQuantities(rows: PackRow[]): number[] {
  let acc = 1;
  return rows.map((r) => {
    acc = round3(acc * (Number(r.contains) || 0));
    return acc;
  });
}

/** First problem with the rows, or null when they can be saved. */
export function validatePackRows(rows: PackRow[], baseUnit: string): string | null {
  const seen = new Set<string>([baseUnit.trim().toUpperCase()]);
  let smaller = baseUnit || 'base unit';
  for (const r of rows) {
    const unit = r.unit.trim().toUpperCase();
    if (!unit) return 'Give every pack level a unit name (e.g. PACK, BOX, CARTON).';
    if (seen.has(unit)) return `"${unit}" is used twice in the pack levels. Each unit needs its own name.`;
    if (!(Number(r.contains) > 1)) return `Enter how many ${smaller} are in one ${unit} (more than 1).`;
    if (r.price !== undefined && !(Number(r.price) >= 0)) return `The price of one ${unit} cannot be negative.`;
    seen.add(unit);
    smaller = unit;
  }
  return null;
}

/**
 * Product fields to save for the rows. One level without its own price is kept in the single
 * wholesale-unit fields only, exactly like products made before pack levels; anything more is
 * saved as packUnits (the backend fills the wholesale fields from the largest level).
 */
export function packFieldsToSave(rows: PackRow[]): Pick<Product, 'primaryUnit' | 'conversionRate' | 'packUnits'> {
  const qty = rowBaseQuantities(rows);
  const packs: PackUnit[] = parsePackUnits(
    rows.map((r, i) => ({ unit: r.unit, qtyInBase: qty[i], price: r.price })),
  );
  if (!packs.length) {
    return { primaryUnit: null, conversionRate: null, packUnits: null } as any;
  }
  const largest = packs[packs.length - 1];
  if (packs.length === 1 && !packs[0].price) {
    return { primaryUnit: rows[0].unit.trim(), conversionRate: largest.qtyInBase, packUnits: null } as any;
  }
  return { primaryUnit: largest.unit, conversionRate: largest.qtyInBase, packUnits: packs };
}

const useStyles = makeStyles({
  list: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '12px' },
  row: {
    display: 'grid',
    gridTemplateColumns: 'auto minmax(110px, 1fr) auto minmax(90px, 120px) minmax(70px, auto) minmax(110px, 150px) auto',
    alignItems: 'center',
    gap: '8px',
    padding: '8px 10px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  word: { fontSize: tokens.fontSizeBase300, color: tokens.colorNeutralForeground2, whiteSpace: 'nowrap' },
  smaller: { fontSize: tokens.fontSizeBase300, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground1, whiteSpace: 'nowrap' },
  total: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginTop: '2px' },
  footer: { display: 'flex', alignItems: 'center', gap: '12px', marginTop: '10px', flexWrap: 'wrap' },
  chain: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2 },
});

interface Props {
  rows: PackRow[];
  onChange: (rows: PackRow[]) => void;
  baseUnit: string;
  /** Base (retail) unit price, used to show the default price of each level */
  basePrice?: number;
  /** Example unit names / counts for the store's business type (generic when omitted) */
  examples?: PackExamples;
}

/** Pack levels above the base unit, e.g. 1 BOX = 10 PCS, 1 CARTON = 20 BOX. */
export function PackLevelsEditor({ rows, onChange, baseUnit, basePrice, examples = getPackExamples() }: Props) {
  const styles = useStyles();
  const base = (baseUnit || 'PCS').toUpperCase();
  const qty = rowBaseQuantities(rows);

  const update = (id: string, patch: Partial<PackRow>) =>
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  // Removing a middle level keeps the larger levels the same size (1 Carton keeps the same number of base units)
  const remove = (index: number) => {
    const next = rows.filter((_, i) => i !== index);
    const above = rows[index + 1];
    if (above && index < rows.length - 1) {
      const merged = round3((Number(rows[index].contains) || 1) * (Number(above.contains) || 1));
      next[index] = { ...above, contains: merged };
    }
    onChange(next);
  };

  const add = () =>
    onChange([...rows, { id: newRowId(), unit: '', contains: undefined, price: undefined }]);

  return (
    <div>
      {rows.length > 0 && (
        <div className={styles.list}>
          {rows.map((r, i) => {
            const smaller = i === 0 ? base : rows[i - 1].unit.trim().toUpperCase() || 'previous level';
            const defaultPrice = basePrice && qty[i] > 0 ? Math.round(basePrice * qty[i] * 100) / 100 : undefined;
            return (
              <div key={r.id} className={styles.row}>
                <span className={styles.word}>1</span>
                <CustomInput
                  aria-label={`Pack level ${i + 1} unit`}
                  placeholder={packLevelPlaceholder(examples, i)}
                  value={r.unit}
                  onChange={(e) => update(r.id, { unit: e.target.value.toUpperCase() })}
                />
                <span className={styles.word}>=</span>
                <CustomInput
                  aria-label={`${smaller} in one ${r.unit || 'pack'}`}
                  type="number"
                  min={1}
                  placeholder={packCountPlaceholder(examples, i)}
                  value={r.contains !== undefined ? String(r.contains) : ''}
                  onChange={(e) => update(r.id, { contains: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
                <div>
                  <div className={styles.smaller}>{smaller}</div>
                  {i > 0 && qty[i] > 0 && <div className={styles.total}>= {qty[i]} {base}</div>}
                </div>
                <CustomInput
                  aria-label={`Price of one ${r.unit || 'pack'}`}
                  type="number"
                  min={0}
                  placeholder={defaultPrice !== undefined ? `Rs. ${defaultPrice}` : 'Price (auto)'}
                  value={r.price !== undefined ? String(r.price) : ''}
                  onChange={(e) => update(r.id, { price: e.target.value === '' ? undefined : Number(e.target.value) })}
                  title="Selling price of one pack. Leave empty to use the base unit price × units in the pack."
                />
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<Delete20Regular />}
                  onClick={() => remove(i)}
                  title={`Remove ${r.unit || 'this level'}`}
                  aria-label={`Remove ${r.unit || 'this level'}`}
                />
              </div>
            );
          })}
        </div>
      )}
      <div className={styles.footer}>
        <Button size="small" appearance="secondary" icon={<Add20Regular />} onClick={add}>
          {rows.length ? 'Add larger pack' : 'Add pack level'}
        </Button>
        {rows.length > 0 && (
          <Caption1 className={styles.chain}>
            {[...rows].reverse().map((r) => r.unit || '?').join(' → ')} → {base}
            {qty.length > 0 && qty[qty.length - 1] > 0 && ` · 1 ${rows[rows.length - 1].unit || 'pack'} = ${qty[qty.length - 1]} ${base}`}
          </Caption1>
        )}
      </div>
    </div>
  );
}
