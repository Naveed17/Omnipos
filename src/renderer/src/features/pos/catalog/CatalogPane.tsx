import React from 'react';
import { PosCounterState } from '@/features/pos/usePosCounter';
import { CommandBar } from '@/features/pos/catalog/CommandBar';
import { CategoryPivot } from '@/features/pos/catalog/CategoryPivot';
import { ScanFeedback } from '@/features/pos/catalog/ScanFeedback';
import { MealBuilderCard } from '@/features/pos/catalog/MealBuilderCard';
import { ProductCatalog } from '@/features/pos/catalog/ProductCatalog';
import { TileBoard } from '@/features/pos/catalog/TileBoard';
import { SearchHighlight, SearchModeHint } from '@/features/pos/catalog/SearchMode';

const FEATURED_KEY = 'omnipos_pos_show_featured';

function readShowFeatured(): boolean {
  try {
    return localStorage.getItem(FEATURED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function CatalogPane({ pos }: { pos: PosCounterState }) {
  // The fast-food "featured item" card is optional now (hidden by default) so products get the height.
  const [showFeatured, setShowFeatured] = React.useState<boolean>(readShowFeatured);
  const toggleFeatured = () =>
    setShowFeatured((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(FEATURED_KEY, String(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });

  // Search mode (F6 or typing in search) uses the normal catalog: tile cards or the item list.
  const rootRef = React.useRef<HTMLDivElement>(null);

  return (
    <div
      ref={rootRef}
      style={{
        position: 'relative',
        flex: 1,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        zIndex: pos.isSearchMode ? 1 : undefined,
        // Search mode: both top corners rounded like the window's content area (top-left), so the
        // lifted pane matches on both sides; square again when search mode ends
        borderTopLeftRadius: pos.isSearchMode ? '8px' : undefined,
        borderTopRightRadius: pos.isSearchMode ? '8px' : undefined,
        // Search mode: a soft lift instead of a border — a drop shadow over the blurred order pane
        // and a faint inner glow, so the pane stands out without a hard edge.
        boxShadow: pos.isSearchMode
          ? pos.isDark
            ? '0 12px 40px rgba(0,0,0,0.55), 0 2px 10px rgba(0,0,0,0.35), inset 0 0 0 1px rgba(255,255,255,0.06), inset 0 0 32px rgba(255,77,100,0.06)'
            : '0 12px 40px rgba(15,23,42,0.16), 0 2px 10px rgba(15,23,42,0.08), inset 0 0 0 1px rgba(15,23,42,0.04), inset 0 0 32px rgba(229,25,55,0.05)'
          : 'none',
        transition: 'box-shadow 0.25s cubic-bezier(0, 0, 0, 1)',
      }}
    >
      {/* Scanner, search, mode and view switches in one row */}
      <CommandBar pos={pos} showFeatured={showFeatured} onToggleFeatured={toggleFeatured} />

      {pos.isSearchMode && <SearchModeHint pos={pos} />}

      {/* Category pivot (the tile board has its own category tiles instead) */}
      {pos.viewMode !== 'tiles' && <CategoryPivot pos={pos} />}

      {/* Scanner result (floating, takes no space) */}
      <ScanFeedback pos={pos} />

      {/* Scrollable content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
        {/* ── Featured item / meal builder (fast food, optional; hidden while searching) ── */}
        {showFeatured && !pos.isSearchMode && <MealBuilderCard pos={pos} />}

        {/* ── Catalog: touch tile board, product cards, or the mart's dense table ── */}
        {pos.viewMode === 'tiles' ? <TileBoard pos={pos} /> : <ProductCatalog pos={pos} highlightSelected={showFeatured} />}
      </div>

      {/* Search mode: ring on the highlighted card, quantity box on it after Enter */}
      <SearchHighlight pos={pos} rootRef={rootRef} />
    </div>
  );
}
