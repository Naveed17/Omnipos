import React from 'react';
import { Product } from '@shared/types';
import { PosCounterState } from '@/features/pos/usePosCounter';
import { Search20Regular } from '@fluentui/react-icons';

/** Most rows the list draws; the search box narrows it further. */
const MAX_ROWS = 200;

const Key = ({ children, F }: { children: React.ReactNode; F: PosCounterState['F'] }) => (
  <kbd
    style={{
      fontFamily: F.font,
      fontSize: '11px',
      fontWeight: 600,
      padding: '1px 6px',
      borderRadius: '4px',
      border: `1px solid ${F.border}`,
      borderBottomWidth: '2px',
      backgroundColor: F.bgCard,
      color: F.textPrimary,
    }}
  >
    {children}
  </kbd>
);

/** Shortcut strip shown at the top of the catalog while search mode is on. */
export function SearchModeHint({ pos }: { pos: PosCounterState }) {
  const { F, searchQtyProduct, searchResults, searchTerm } = pos;
  const step = searchQtyProduct
    ? [['Enter', 'add to order'], ['Esc', 'back to results']]
    : [['↑ ↓', 'choose'], ['Enter', 'quantity / options'], ['Esc', 'leave search']];
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '14px',
        padding: '8px 16px',
        fontSize: '12px',
        color: F.textSecondary,
        backgroundColor: F.bgSubtle,
        borderBottom: `1px solid ${F.borderSubtle}`,
        flexShrink: 0,
        flexWrap: 'wrap',
      }}
    >
      <span style={{ fontWeight: 600, color: F.accentRed }}>Search mode</span>
      <span>
        {searchTerm.trim()
          ? `${searchResults.length} item${searchResults.length === 1 ? '' : 's'} found`
          : 'Type to find an item'}
      </span>
      <span style={{ flex: 1 }} />
      {step.map(([k, label]) => (
        <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <Key F={F}>{k}</Key>
          {label}
        </span>
      ))}
    </div>
  );
}

/**
 * Keyboard search results (search mode). The search box keeps focus and drives the list:
 * Up / Down move, Enter asks for the quantity (or opens the variant / unit / weight dialog).
 */
export function SearchResults({ pos }: { pos: PosCounterState }) {
  const {
    F,
    isDark,
    searchResults,
    searchActiveIndex,
    setSearchActiveIndex,
    searchQtyProduct,
    setSearchQtyProduct,
    openSearchResult,
    addSearchResult,
    inCartMap,
    getUnitConversion,
    isWeighableOrLiquid,
    searchInputRef,
  } = pos;

  const listRef = React.useRef<HTMLDivElement>(null);
  const rows = searchResults.slice(0, MAX_ROWS);

  // Keep the highlighted row in view.
  React.useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${searchActiveIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [searchActiveIndex, searchQtyProduct]);

  if (rows.length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px', padding: '48px 16px', color: F.textSecondary }}>
        <Search20Regular style={{ width: 28, height: 28, color: F.textMuted }} />
        <div style={{ fontSize: '15px', fontWeight: 600, color: F.textPrimary }}>No items match</div>
        <div style={{ fontSize: '13px' }}>Check the spelling, or press F3 to add a quick item.</div>
      </div>
    );
  }

  const activeBg = isDark ? 'rgba(255,77,100,0.14)' : '#FFF1F3';
  const accentText = isDark ? '#FF4D64' : F.accentRed;

  const choose = (index: number, product: Product) => {
    setSearchActiveIndex(index);
    if (openSearchResult(product) === 'qty') setSearchQtyProduct(product);
    else searchInputRef.current?.focus();
  };

  return (
    <div
      id="pos-search-results"
      ref={listRef}
      role="listbox"
      data-own-style
      aria-label="Search results"
      style={{
        display: 'flex',
        flexDirection: 'column',
        borderRadius: F.radiusMd,
        border: `1px solid ${F.border}`,
        backgroundColor: F.bgCard,
        overflow: 'hidden',
        flexShrink: 0, // grow with the rows; the catalog area around it scrolls
      }}
    >
      {rows.map((product, index) => {
        const active = index === searchActiveIndex;
        const askingQty = searchQtyProduct?.id === product.id && active;
        const isFood = product.module === 'fastfood';
        const stock = product.openingStock;
        const hasStock = stock !== null && stock !== undefined && !(isFood && (stock as number) <= 0);
        const variantCount = product.variants?.length ?? 0;
        const isOut = !isFood && hasStock && (stock as number) <= 0 && variantCount === 0;
        const isWeighed = isWeighableOrLiquid(product.unit) || product.pricingType === 'perkg' || product.pricingType === 'amountse';
        const conv = getUnitConversion(product);
        const kind = isWeighed
          ? `Per ${product.unit || 'kg'}`
          : conv
          ? `${conv.units.length - 1} pack size${conv.units.length > 2 ? 's' : ''}`
          : variantCount > 0
          ? `${variantCount} options`
          : '';
        const inCart = inCartMap[product.id] || 0;
        const price = conv ? conv.retailPrice : product.price;
        const sub = [product.genericName, product.category, product.skuCode || product.barcode].filter(Boolean).join(' · ');

        return (
          <div
            key={product.id}
            id={`pos-search-result-${index}`}
            data-index={index}
            role="option"
            data-own-style
            aria-selected={active}
            aria-disabled={isOut || undefined}
            onMouseDown={(e) => e.preventDefault() /* keep focus in the search box */}
            onClick={() => choose(index, product)}
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
              minHeight: '52px',
              padding: '8px 16px 8px 18px',
              borderTop: index === 0 ? 'none' : `1px solid ${F.borderSubtle}`,
              backgroundColor: active ? activeBg : 'transparent',
              opacity: isOut ? 0.5 : 1,
              cursor: isOut ? 'not-allowed' : 'pointer',
            }}
          >
            {active && (
              <span style={{ position: 'absolute', left: 0, top: '8px', bottom: '8px', width: '3px', borderRadius: '0 3px 3px 0', backgroundColor: F.accentRed }} />
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '14px', fontWeight: 600, color: F.textPrimary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {product.name}
                {inCart > 0 && (
                  <span style={{ marginLeft: '8px', fontSize: '11px', fontWeight: 600, color: accentText }}>{inCart} in order</span>
                )}
              </div>
              {sub && (
                <div style={{ fontSize: '12px', color: F.textSecondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</div>
              )}
            </div>
            {kind && (
              <span style={{ fontSize: '11px', fontWeight: 600, padding: '2px 8px', borderRadius: '10px', backgroundColor: F.bgSubtle, color: F.textSecondary, flexShrink: 0 }}>
                {kind}
              </span>
            )}
            <span style={{ fontSize: '12px', color: isOut ? '#C42B1C' : F.textSecondary, minWidth: '70px', textAlign: 'right', flexShrink: 0 }}>
              {isOut ? 'Sold out' : hasStock ? `${stock} left` : ''}
            </span>
            <span style={{ fontSize: '14px', fontWeight: 700, color: accentText, minWidth: '90px', textAlign: 'right', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
              PKR {price.toLocaleString()}
            </span>
            {askingQty && <QtyInput pos={pos} product={product} />}
          </div>
        );
      })}
      {searchResults.length > MAX_ROWS && (
        <div style={{ padding: '10px 16px', fontSize: '12px', color: F.textSecondary, borderTop: `1px solid ${F.borderSubtle}` }}>
          Showing {MAX_ROWS} of {searchResults.length}. Type more to narrow it down.
        </div>
      )}
    </div>
  );
}

/** Inline quantity box: starts at 1 and selected, so typing replaces it; Enter adds, Esc goes back. */
function QtyInput({ pos, product }: { pos: PosCounterState; product: Product }) {
  const { F, isDark, addSearchResult, setSearchQtyProduct, searchInputRef } = pos;
  const [value, setValue] = React.useState('1');
  const back = () => {
    setSearchQtyProduct(null);
    searchInputRef.current?.focus();
  };
  return (
    <label
      onClick={(e) => e.stopPropagation()}
      style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexShrink: 0, fontSize: '12px', fontWeight: 600, color: F.textSecondary }}
    >
      Qty
      <input
        autoFocus
        type="number"
        min={1}
        step="any"
        inputMode="decimal"
        value={value}
        aria-label={`Quantity of ${product.name}`}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setValue(e.target.value)}
        onBlur={(e) => {
          // Clicking elsewhere in the list drops the quantity step (keyboard focus never leaves on its own).
          if (!e.relatedTarget) return;
          setSearchQtyProduct(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            addSearchResult(product, Number(value));
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            back();
          }
        }}
        style={{
          width: '72px',
          height: '32px',
          padding: '0 8px',
          boxSizing: 'border-box',
          borderRadius: '4px',
          border: `1px solid ${F.border}`,
          borderBottom: `2px solid ${F.accentRed}`,
          outline: `2px solid ${isDark ? 'rgba(255,77,100,0.45)' : 'rgba(229,25,55,0.35)'}`,
          outlineOffset: '1px',
          backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : '#FFFFFF',
          color: F.textPrimary,
          fontFamily: F.font,
          fontSize: '15px',
          fontWeight: 700,
          textAlign: 'center',
        }}
      />
    </label>
  );
}
