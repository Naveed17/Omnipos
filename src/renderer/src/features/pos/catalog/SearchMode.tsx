import React from 'react';
import { Product } from '@shared/types';
import { PosCounterState } from '@/features/pos/usePosCounter';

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
    ? [['↑ ↓', 'qty ±1'], ['Enter', 'add to order'], ['Esc', 'back to results']]
    : [[pos.viewMode === 'tiles' ? '↑ ↓ ← →' : '↑ ↓', 'choose'], ['Enter', 'quantity / options'], ['Esc', 'leave search']];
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
 * Search mode on top of the normal catalog (tile cards or item list): rings the highlighted
 * card, keeps it in view, and puts the quantity box on it after Enter.
 * `rootRef` is the catalog pane; the cards carry data-search-id / data-search-active.
 */
export function SearchHighlight({ pos, rootRef }: { pos: PosCounterState; rootRef: React.RefObject<HTMLDivElement | null> }) {
  const { F, isDark, isSearchMode, searchActiveId, searchQtyProduct } = pos;
  const [anchor, setAnchor] = React.useState<{ top: number; right: number; width: number; height: number } | null>(null);

  const findCard = React.useCallback(
    (id: string) => rootRef.current?.querySelector<HTMLElement>(`[data-search-id="${CSS.escape(id)}"]`) ?? null,
    [rootRef],
  );

  // Keep the highlighted card in view as Up / Down move through the results.
  React.useEffect(() => {
    if (searchActiveId) findCard(searchActiveId)?.scrollIntoView({ block: 'nearest' });
  }, [searchActiveId, findCard]);

  // Place the quantity box on the card (follows scrolling and resizing while it is open).
  const qtyId = searchQtyProduct?.id ?? null;
  React.useLayoutEffect(() => {
    if (!qtyId) {
      setAnchor(null);
      return;
    }
    const place = () => {
      const card = findCard(qtyId);
      const root = rootRef.current;
      if (!card || !root) return setAnchor(null);
      // Tiles and list rows show the box in place of their own + / Add button; only other cards
      // (the fast food cards) get it laid over them
      if (card.querySelector('[data-qty-inline]')) return setAnchor(null);
      const c = card.getBoundingClientRect();
      const r = root.getBoundingClientRect();
      // Over the card's own add button, clear of the name and price: a list row covers its
      // Add / Select Unit button exactly; a tile gets the bottom-right corner (its "+").
      // A tile on the board is one big button (with a wide tile as wide as a row): only a small
      // button counts, never the card itself, or the box would cover the whole card.
      const small = Array.from(card.querySelectorAll<HTMLElement>('button'))
        .map((b) => b.getBoundingClientRect())
        .filter((b) => b.width > 0 && b.height > 0 && b.width < c.width * 0.5 && b.height < c.height * 0.6)
        // not the ⋮ tile options at the top, shown while the mouse is over the tile
        .filter((b) => b.top + b.height / 2 > c.top + c.height * 0.35);
      const btn = c.width > c.height * 3 && small.length ? small[small.length - 1] : null;
      if (btn) {
        setAnchor({ top: btn.top - r.top, right: btn.right - r.left, width: btn.width, height: btn.height });
      } else {
        setAnchor({ top: c.bottom - r.top - 44, right: c.right - r.left - 12, width: 0, height: 32 });
      }
    };
    place();
    const root = rootRef.current;
    root?.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      root?.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [qtyId, findCard, rootRef]);

  if (!isSearchMode) return null;

  return (
    <>
      {/* Selected card: light red fill and a red bar on the left (like an item in the order), laid over the card */}
      <style>{`[data-search-active]{position:relative}[data-search-active]::after{content:"";position:absolute;inset:0;z-index:2;pointer-events:none;border-radius:inherit;background:${isDark ? 'rgba(255,77,100,0.14)' : 'rgba(229,25,55,0.07)'};box-shadow:inset 4px 0 0 ${F.accentRed}}`}</style>
      {anchor && searchQtyProduct && (
        <div
          style={{
            position: 'absolute',
            top: Math.max(0, anchor.top),
            left: anchor.right,
            minWidth: anchor.width, // covers the add / unit button it sits on
            justifyContent: 'space-between',
            transform: 'translateX(-100%)',
            zIndex: 20,
            display: 'flex',
            alignItems: 'center',
            height: Math.max(32, anchor.height),
            padding: '0 3px 0 8px',
            borderRadius: '6px',
            backgroundColor: F.bgCard,
            border: `1px solid ${F.border}`,
            boxShadow: isDark ? '0 4px 12px rgba(0,0,0,0.45)' : '0 4px 12px rgba(15,23,42,0.12)',
            boxSizing: 'border-box',
          }}
        >
          <QtyInput key={searchQtyProduct.id} pos={pos} product={searchQtyProduct} />
        </div>
      )}
    </>
  );
}

/** Inline quantity box: starts at 1 and selected, so typing replaces it; Enter adds, Esc goes back. */
export function QtyInput({ pos, product }: { pos: PosCounterState; product: Product }) {
  const { F, isDark, addSearchResult, setSearchQtyProduct, searchInputRef } = pos;
  const step = (delta: number) => setValue((v) => String(Math.max(1, (Number(v) || 0) + delta)));
  const [value, setValue] = React.useState('1');
  const back = () => {
    setSearchQtyProduct(null);
    searchInputRef.current?.focus();
  };
  return (
    <label
      onClick={(e) => e.stopPropagation()}
      style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0, fontSize: '11px', fontWeight: 600, color: F.textSecondary }}
    >
      Qty
      <input
        autoFocus
        data-own-keys
        data-own-focus
        type="text"
        inputMode="decimal"
        value={value}
        aria-label={`Quantity of ${product.name}`}
        onFocus={(e) => e.currentTarget.select()}
        // Digits and one decimal point only (weights like 0.5); no number spinner.
        onChange={(e) => {
          const v = e.target.value.replace(/[^0-9.]/g, '');
          if ((v.match(/./g) || []).length <= 1) setValue(v);
        }}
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
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            step(e.key === 'ArrowUp' ? 1 : -1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            back();
          }
        }}
        style={{
          width: '40px',
          height: '24px',
          padding: '0 6px',
          boxSizing: 'border-box',
          borderRadius: '4px',
          border: 'none',
          borderBottom: `2px solid ${F.accentRed}`,
          outline: 'none',
          backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : '#F5F5F5',
          color: F.textPrimary,
          fontFamily: F.font,
          fontSize: '14px',
          fontWeight: 700,
          textAlign: 'center',
          fontVariantNumeric: 'tabular-nums',
        }}
      />
    </label>
  );
}
