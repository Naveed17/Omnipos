import React, { useState } from 'react';
import {
  Button,
  Caption1,
  makeStyles,
  tokens,
  shorthands,
} from '@fluentui/react-components';
import { Add20Regular, Checkmark16Filled, Dismiss12Regular } from '@fluentui/react-icons';
import type { CategoryProfile } from '@shared/types';
import { CATEGORY_PROFILES } from '@/lib/categoryProfiles';

const useStyles = makeStyles({
  wrapper: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    padding: '12px',
    borderRadius: '8px',
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border('1px', 'solid', tokens.colorNeutralStroke2),
  },
  block: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  labelRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  label: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.colorNeutralForeground1,
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: '11px',
  },
  chipsWrap: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
  },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '4px 10px',
    borderRadius: '6px',
    fontSize: '11.5px',
    fontWeight: 600,
    cursor: 'pointer',
    ...shorthands.border('1px', 'solid', tokens.colorNeutralStroke1),
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground2,
  },
  chipActive: {
    ...shorthands.border('1px', 'solid', '#E51937'),
    backgroundColor: 'rgba(229, 25, 55, 0.1)',
    color: '#E51937',
  },
  addRow: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    marginTop: '2px',
  },
  input: {
    flexGrow: 1,
    padding: '5px 8px',
    borderRadius: '6px',
    ...shorthands.border('1px', 'solid', tokens.colorNeutralStroke1),
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    fontSize: '12px',
    outline: 'none',
  },
});

const COMMON_UNITS = ['PCS', 'BOX', 'PACK', 'STRIP', 'TABLET', 'CAPSULE', 'BOTTLE', 'SYRUP', 'ML', 'VIAL', 'TUBE', 'KG', 'GRAM', 'LITER', 'DOZEN', 'SET'];

/**
 * Suggests sensible default units and variants for a category name & profile.
 */
export function getDefaultCategoryUnitsAndSizes(
  categoryName: string,
  profile: CategoryProfile,
): { units: string[]; sizes: string[] } {
  const n = (categoryName || '').toLowerCase();
  const pConfig = CATEGORY_PROFILES[profile] || CATEGORY_PROFILES.standard;

  if (profile === 'pharmacy') {
    if (/tablet|capsule|pill|caplet/i.test(n)) {
      return {
        units: ['STRIP', 'BOX', 'TABLET', 'CAPSULE', 'PACK'],
        sizes: ['Strip (10 Tablets)', 'Box (100 Tablets)'],
      };
    }
    if (/syrup|drop|suspension|liquid|tonic/i.test(n)) {
      return {
        units: ['BOTTLE', 'SYRUP', 'ML', 'PACK'],
        sizes: ['60ml', '120ml'],
      };
    }
    if (/inject|drip|iv|ampoule|vial/i.test(n)) {
      return { units: ['VIAL', 'AMPOULE', 'BOX', 'PCS'], sizes: [] };
    }
    if (/ointment|cream|gel|lotion/i.test(n)) {
      return { units: ['TUBE', 'BOX', 'PCS'], sizes: [] };
    }
    if (/bandage|diaper|surgical|cotton|gauze/i.test(n)) {
      return { units: ['PACK', 'ROLL', 'BOX', 'PCS'], sizes: [] };
    }
    return { units: ['PCS', 'BOX', 'PACK'], sizes: [] };
  }

  return {
    units: pConfig.suggestedUnits?.length ? [...pConfig.suggestedUnits] : ['PCS', 'BOX', 'PACK'],
    sizes: pConfig.suggestedSizes?.length ? [...pConfig.suggestedSizes] : [],
  };
}

export interface CategoryUnitsVariantsPickerProps {
  selectedUnits: string[];
  onChangeUnits: (units: string[]) => void;
  selectedSizes: string[];
  onChangeSizes: (sizes: string[]) => void;
  profileSuggestedUnits?: string[];
  profileSuggestedSizes?: string[];
}

export function CategoryUnitsVariantsPicker({
  selectedUnits,
  onChangeUnits,
  selectedSizes,
  onChangeSizes,
  profileSuggestedUnits = [],
  profileSuggestedSizes = [],
}: CategoryUnitsVariantsPickerProps): React.JSX.Element {
  const styles = useStyles();
  const [customUnit, setCustomUnit] = useState('');
  const [customSize, setCustomSize] = useState('');

  const unitPool = Array.from(
    new Set([...profileSuggestedUnits, ...selectedUnits, ...COMMON_UNITS].map((u) => u.toUpperCase())),
  );

  const sizePool = Array.from(new Set([...profileSuggestedSizes, ...selectedSizes]));

  const toggleUnit = (u: string) => {
    const exists = selectedUnits.some((x) => x.toUpperCase() === u.toUpperCase());
    if (exists) {
      if (selectedUnits.length <= 1) return; // keep at least 1 unit
      onChangeUnits(selectedUnits.filter((x) => x.toUpperCase() !== u.toUpperCase()));
    } else {
      onChangeUnits([...selectedUnits, u.toUpperCase()]);
    }
  };

  const handleAddCustomUnit = () => {
    const clean = customUnit.trim().toUpperCase();
    if (!clean) return;
    if (!selectedUnits.some((x) => x.toUpperCase() === clean)) {
      onChangeUnits([...selectedUnits, clean]);
    }
    setCustomUnit('');
  };

  const toggleSize = (s: string) => {
    const exists = selectedSizes.some((x) => x.toLowerCase() === s.toLowerCase());
    if (exists) {
      onChangeSizes(selectedSizes.filter((x) => x.toLowerCase() !== s.toLowerCase()));
    } else {
      onChangeSizes([...selectedSizes, s]);
    }
  };

  const handleAddCustomSize = () => {
    const clean = customSize.trim();
    if (!clean) return;
    if (!selectedSizes.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      onChangeSizes([...selectedSizes, clean]);
    }
    setCustomSize('');
  };

  return (
    <div className={styles.wrapper}>
      {/* Units */}
      <div className={styles.block}>
        <div className={styles.labelRow}>
          <span className={styles.label}>Allowed Units ({selectedUnits.length} selected)</span>
        </div>
        <Caption1 className={styles.hint}>
          Is category ke products mein sirf yahi units show hongi.
        </Caption1>
        <div className={styles.chipsWrap}>
          {unitPool.map((u) => {
            const active = selectedUnits.some((x) => x.toUpperCase() === u);
            return (
              <button
                key={u}
                type="button"
                onClick={() => toggleUnit(u)}
                className={`${styles.chip} ${active ? styles.chipActive : ''}`}
              >
                {active && <Checkmark16Filled style={{ width: 12, height: 12 }} />}
                <span>{u}</span>
              </button>
            );
          })}
        </div>
        <div className={styles.addRow}>
          <input
            type="text"
            value={customUnit}
            onChange={(e) => setCustomUnit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustomUnit();
              }
            }}
            placeholder="Add custom unit (e.g. SACHET, FEET)..."
            className={styles.input}
          />
          <Button size="small" appearance="secondary" icon={<Add20Regular />} onClick={handleAddCustomUnit}>
            Add Unit
          </Button>
        </div>
      </div>

      {/* Variants / Sizes */}
      <div className={styles.block}>
        <div className={styles.labelRow}>
          <span className={styles.label}>Variants / Pack Sizes (Optional — {selectedSizes.length} selected)</span>
          {selectedSizes.length > 0 && (
            <Button size="small" appearance="subtle" onClick={() => onChangeSizes([])}>
              Clear All
            </Button>
          )}
        </div>
        <Caption1 className={styles.hint}>
          Agar is category mein variants nahi hain (sirf Fixed Price hai) to khali chhor dein.
        </Caption1>
        {sizePool.length > 0 && (
          <div className={styles.chipsWrap}>
            {sizePool.map((s) => {
              const active = selectedSizes.some((x) => x.toLowerCase() === s.toLowerCase());
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => toggleSize(s)}
                  className={`${styles.chip} ${active ? styles.chipActive : ''}`}
                >
                  {active && <Checkmark16Filled style={{ width: 12, height: 12 }} />}
                  <span>{s}</span>
                  {active && <Dismiss12Regular style={{ width: 10, height: 10, opacity: 0.7 }} />}
                </button>
              );
            })}
          </div>
        )}
        <div className={styles.addRow}>
          <input
            type="text"
            value={customSize}
            onChange={(e) => setCustomSize(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustomSize();
              }
            }}
            placeholder="Add variant / size (e.g. 60ml, 120ml, Strip, Box)..."
            className={styles.input}
          />
          <Button size="small" appearance="secondary" icon={<Add20Regular />} onClick={handleAddCustomSize}>
            Add Variant
          </Button>
        </div>
      </div>
    </div>
  );
}
