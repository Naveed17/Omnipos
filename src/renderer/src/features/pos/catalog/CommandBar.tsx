import React from 'react';
import { PosCounterState } from '@/features/pos/usePosCounter';
import {
  ArrowEnter20Regular,
  BarcodeScanner20Regular,
  Dismiss16Regular,
  Food20Regular,
  GridKanban20Regular,
  List20Regular,
  Search20Regular,
  ShoppingBag20Regular,
  Sparkle20Regular,
  Table20Regular,
  Receipt20Regular,
  AddCircle20Regular,
} from '@fluentui/react-icons';
import { playErrorBeep } from '@/lib/soundFx';

/** In a card grid: the card in the next row down (dir 1) or up (-1) nearest in x, or the same index if none. */
function gridNeighbour(cards: HTMLElement[], index: number, dir: 1 | -1): number {
  const rects = cards.map((el) => el.getBoundingClientRect());
  const cur = rects[index];
  const rowTops = rects.map((r) => r.top).filter((t) => (dir === 1 ? t > cur.top + 2 : t < cur.top - 2));
  if (!rowTops.length) return index;
  const rowTop = dir === 1 ? Math.min(...rowTops) : Math.max(...rowTops);
  const mid = cur.left + cur.width / 2;
  let best = index;
  let bestDist = Infinity;
  rects.forEach((r, i) => {
    if (Math.abs(r.top - rowTop) > 2) return;
    const dist = Math.abs(r.left + r.width / 2 - mid);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  });
  return best;
}

/**
 * Windows 11 command bar for the POS catalog (one 48px row).
 * Replaces the old "Terminal Mode" bar, the header search and the large scanner card.
 * Scanner and search keep their own inputs and their original behaviour:
 *  - scanner: Enter / scanner gun submits handleBarcodeScan (supports "3*barcode"), F2 or / focuses it
 *  - search: filters the catalog live; Enter adds the exact match
 */
export function CommandBar({
  pos,
  showFeatured,
  onToggleFeatured,
}: {
  pos: PosCounterState;
  showFeatured: boolean;
  onToggleFeatured: () => void;
}) {
  const {
    module,
    navigate,
    isDark,
    F,
    hasFastFood,
    hasOmnimart,
    searchTerm,
    setSearchTerm,
    viewMode,
    setViewMode,
    isSearchMode,
    setIsSearchMode,
    exitSearchMode,
    searchInputRef,
    searchResults,
    searchActiveIndex,
    setSearchActiveIndex,
    setSearchQtyProduct,
    openSearchResult,
    barcodeInput,
    setBarcodeInput,
    scannerInputRef,
    handleBarcodeScan,
  } = pos;

  const subtleHover = isDark ? 'rgba(255,255,255,0.061)' : 'rgba(0,0,0,0.037)';
  const subtleSelected = isDark ? 'rgba(255,255,255,0.084)' : 'rgba(0,0,0,0.055)';

  const textBox: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    height: '32px',
    padding: '0 10px',
    boxSizing: 'border-box',
    backgroundColor: isDark ? 'rgba(255,255,255,0.045)' : '#FFFFFF',
    border: `1px solid ${F.border}`,
    borderBottomColor: isDark ? 'rgba(255,255,255,0.54)' : 'rgba(0,0,0,0.45)',
    borderRadius: '4px',
  };
  const inputStyle: React.CSSProperties = {
    flex: 1,
    minWidth: 0,
    border: 'none',
    background: 'transparent',
    outline: 'none',
    fontFamily: F.font,
    fontSize: '14px',
    color: F.textPrimary,
  };

  const segmentButton = ({
    active,
    onClick,
    title,
    children,
  }: {
    active: boolean;
    onClick: () => void;
    title?: string;
    children: React.ReactNode;
  }) => (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        height: '28px',
        padding: '0 10px',
        borderRadius: '4px',
        border: 'none',
        backgroundColor: active ? F.bgCard : 'transparent',
        boxShadow: active ? (isDark ? '0 0 0 1px rgba(255,255,255,0.08)' : '0 0 0 1px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.06)') : 'none',
        color: F.textPrimary,
        fontWeight: active ? 600 : 400,
        fontSize: '13px',
        fontFamily: F.font,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </button>
  );

  const segmentTrack: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
    padding: '2px',
    borderRadius: '6px',
    backgroundColor: F.bgSubtle,
    flexShrink: 0,
  };

  const iconButton = (active: boolean): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    height: '32px',
    padding: '0 10px',
    borderRadius: '4px',
    border: 'none',
    backgroundColor: active ? subtleSelected : 'transparent',
    color: F.textPrimary,
    fontSize: '13px',
    fontFamily: F.font,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flexShrink: 0,
  });

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        height: '48px',
        padding: '0 16px',
        boxSizing: 'border-box',
        backgroundColor: F.bgCard,
        borderBottom: `1px solid ${F.borderSubtle}`,
        flexShrink: 0,
      }}
    >
      {/* Terminal mode (only when both POS modules are licensed) */}
      {hasFastFood && hasOmnimart && (
        <div style={segmentTrack} role="group" aria-label="Terminal mode">
          {segmentButton({
            active: module === 'fastfood', onClick: () => navigate('/pos/fastfood'), title: "Fast food restaurant (KOT, tables)", children: <>
              <Food20Regular style={{ width: 16, height: 16 }} />
              <span>Fast Food</span></>
          })}
          {segmentButton({
            active: module === 'minimart', onClick: () => navigate('/pos/omnimart'), title: "Retail mini mart (barcode scanner)", children: <>
              <ShoppingBag20Regular style={{ width: 16, height: 16 }} />
              <span>Mart</span></>
          })}
        </div>
      )}

      {/* Barcode / SKU scanner */}
      <form onSubmit={handleBarcodeScan} style={{ ...textBox, flex: '1 1 260px', minWidth: '200px', maxWidth: '460px', borderBottomColor: barcodeInput ? F.accentRed : textBox.borderBottomColor, borderBottomWidth: barcodeInput ? '2px' : '1px' }}>
        <BarcodeScanner20Regular style={{ color: F.textSecondary, width: 16, height: 16, flexShrink: 0 }} />
        <input
          ref={scannerInputRef}
          data-own-focus
          value={barcodeInput}
          onChange={(e) => setBarcodeInput(e.target.value)}
          onFocus={() => { if (isSearchMode) setIsSearchMode(false); }}
          placeholder="Scan barcode or SKU (F2) · 3*code adds 3"
          aria-label="Scan barcode or SKU"
          style={{ ...inputStyle, fontWeight: 600 }}
        />
        {barcodeInput && (
          <Dismiss16Regular
            style={{ cursor: 'pointer', color: F.textSecondary, width: 14, height: 14, flexShrink: 0 }}
            onClick={() => setBarcodeInput('')}
          />
        )}
        <button
          type="submit"
          title="Add scanned item (Enter)"
          aria-label="Add scanned item"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '24px', height: '24px', marginRight: '-4px', borderRadius: '4px', border: 'none', backgroundColor: 'transparent', color: F.textSecondary, cursor: 'pointer', flexShrink: 0 }}
        >
          <ArrowEnter20Regular style={{ width: 16, height: 16 }} />
        </button>
      </form>

      {/* Catalog search: typing (or F6) turns on search mode, the results list takes the keys */}
      {/* Same look as the scan box; it grows into the free space up to the buttons.
          Every border key is set in both states: dropping one makes the browser fall back
          to its default (thick, dark) border. */}
      <div
        style={{
          display: textBox.display,
          alignItems: textBox.alignItems,
          gap: textBox.gap,
          height: textBox.height,
          padding: textBox.padding,
          boxSizing: textBox.boxSizing,
          backgroundColor: textBox.backgroundColor,
          borderRadius: textBox.borderRadius,
          flex: '1 1 280px',
          minWidth: '180px',
          maxWidth: '560px',
          borderStyle: 'solid',
          borderWidth: '1px',
          borderColor: isSearchMode ? F.accentRed : F.border,
          borderBottomColor: isSearchMode || searchTerm ? F.accentRed : textBox.borderBottomColor,
          borderBottomWidth: isSearchMode || searchTerm ? '2px' : '1px',
          boxShadow: isSearchMode ? `0 0 0 3px ${isDark ? 'rgba(255,77,100,0.25)' : 'rgba(229,25,55,0.15)'}` : 'none',
        }}
      >
        <Search20Regular style={{ color: isSearchMode ? F.accentRed : F.textSecondary, width: 16, height: 16, flexShrink: 0 }} />
        <input
          ref={searchInputRef}
          // Arrows / Enter pick search results here; the box draws its own focus.
          data-own-keys
          data-own-focus
          value={searchTerm}
          onChange={(e) => {
            setSearchTerm(e.target.value);
            if (!isSearchMode && e.target.value.trim()) setIsSearchMode(true);
          }}
          onKeyDown={(e) => {
            const count = searchResults.length;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'PageDown' || e.key === 'PageUp' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              if (!count) return;
              const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-search-id]')).slice(0, count);
              const isGrid = cards.length > 1 && cards[0].offsetTop === cards[1].offsetTop;
              // Left / Right only walk the cards in a grid; in a list they keep moving the caret.
              if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !isGrid) return;
              e.preventDefault();
              if (!isSearchMode) setIsSearchMode(true);
              const current = Math.min(searchActiveIndex, count - 1);
              let next = current;
              if (e.key === 'ArrowRight') next = current + 1;
              else if (e.key === 'ArrowLeft') next = current - 1;
              else if (e.key === 'PageDown') next = current + 8;
              else if (e.key === 'PageUp') next = current - 8;
              else if (!isGrid || cards.length !== count) next = current + (e.key === 'ArrowDown' ? 1 : -1);
              else next = gridNeighbour(cards, current, e.key === 'ArrowDown' ? 1 : -1);
              setSearchActiveIndex(Math.min(count - 1, Math.max(0, next)));
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              // The unit dialog this may open listens for Enter on window; this Enter must not confirm it.
              e.stopPropagation();
              const target = searchResults[Math.min(searchActiveIndex, count - 1)];
              if (!target) {
                if (searchTerm.trim()) playErrorBeep();
                return;
              }
              if (!isSearchMode) setIsSearchMode(true);
              if (openSearchResult(target) === 'qty') setSearchQtyProduct(target);
              return;
            }
            if (e.key === 'Escape' && (isSearchMode || searchTerm)) {
              e.preventDefault();
              e.stopPropagation();
              exitSearchMode();
            }
          }}
          placeholder={isSearchMode ? 'Type item name, salt, SKU…' : 'Search items (F6)'}
          aria-label="Search items"
          style={inputStyle}
        />
        {searchTerm && (
          <Dismiss16Regular
            style={{ cursor: 'pointer', color: F.textSecondary, width: 14, height: 14, flexShrink: 0 }}
            onClick={() => setSearchTerm('')}
          />
        )}
      </div>

      <div style={{ flex: 1 }} />

      {/* Quick Add Product & Stock In Button (F3) */}
      <button
        type="button"
        onClick={() => pos.openQuickAdd()}
        title="Quick Add Product & Stock In (F3)"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          height: '32px',
          padding: '0 10px',
          borderRadius: '4px',
          border: `1px solid ${isDark ? 'rgba(16, 185, 129, 0.4)' : '#A7F3D0'}`,
          backgroundColor: isDark ? 'rgba(16, 185, 129, 0.12)' : '#ECFDF5',
          color: isDark ? '#34D399' : '#065F46',
          fontSize: '12px',
          fontFamily: F.font,
          fontWeight: 700,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = isDark ? 'rgba(16, 185, 129, 0.22)' : '#D1FAE5')}
        onMouseLeave={(e) =>
          (e.currentTarget.style.backgroundColor = isDark ? 'rgba(16, 185, 129, 0.12)' : '#ECFDF5')
        }
      >
        <AddCircle20Regular style={{ width: 16, height: 16, color: isDark ? '#34D399' : '#059669' }} />
        <span>Add quick item</span>
        <span
          style={{
            fontSize: '10px',
            padding: '1px 5px',
            borderRadius: '3px',
            backgroundColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.06)',
            color: 'inherit',
          }}
        >
          F3
        </span>
      </button>

      {/* Bills / Invoices History Shortcut */}
      <button
        type="button"
        onClick={() => pos.setShowRecentBillsModal(true)}
        title="Bills History (Ctrl+B)"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          height: '32px',
          padding: '0 10px',
          borderRadius: '4px',
          border: `1px solid ${F.border}`,
          backgroundColor: isDark ? 'rgba(255, 255, 255, 0.045)' : '#FFFFFF',
          color: F.textPrimary,
          fontSize: '12px',
          fontFamily: F.font,
          fontWeight: 600,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = subtleHover)}
        onMouseLeave={(e) =>
          (e.currentTarget.style.backgroundColor = isDark ? 'rgba(255, 255, 255, 0.045)' : '#FFFFFF')
        }
      >
        <Receipt20Regular style={{ width: 16, height: 16, color: F.accentRed }} />
        <span>Bills</span>
      </button>

      {/* Catalog view: touch tiles / item list */}
      <div style={segmentTrack} role="group" aria-label="Catalog view">
        {segmentButton({
          active: viewMode === 'tiles',
          onClick: () => setViewMode('tiles'),
          title: 'Touch tiles',
          children: <GridKanban20Regular style={{ width: 16, height: 16 }} />
        })}
        {segmentButton({
          active: viewMode === 'table',
          onClick: () => setViewMode('table'),
          title: 'Item list',
          children: <List20Regular style={{ width: 16, height: 16 }} />
        })}
      </div>

      {/* Featured item / meal builder card (fast food), hidden by default to save space */}
      {module === 'fastfood' && (
        <button
          type="button"
          onClick={onToggleFeatured}
          aria-pressed={showFeatured}
          title={showFeatured ? 'Hide featured item card' : 'Show featured item card'}
          style={iconButton(showFeatured)}
          onMouseEnter={(e) => { if (!showFeatured) e.currentTarget.style.backgroundColor = subtleHover; }}
          onMouseLeave={(e) => { if (!showFeatured) e.currentTarget.style.backgroundColor = 'transparent'; }}
        >
          <Sparkle20Regular style={{ width: 16, height: 16 }} />
          <span>Featured</span>
        </button>
      )}

      {/* Kitchen display shortcut (fast food) */}
      {module === 'fastfood' && (
        <button
          type="button"
          onClick={() => navigate('/kitchen')}
          title="Open the kitchen display (KDS)"
          style={iconButton(false)}
          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = subtleHover)}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: F.accentGreen, flexShrink: 0 }} />
          <span>Kitchen</span>
        </button>
      )}
    </div>
  );
}
