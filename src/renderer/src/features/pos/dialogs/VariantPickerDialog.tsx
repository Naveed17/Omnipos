import React from 'react';
import { PosCounterState } from '@/features/pos/usePosCounter';
import { Dismiss20Regular } from '@fluentui/react-icons';
import { ProductVariant } from '@shared/types';
import { DIALOG_RADIUS, DIALOG_SHADOW, DIALOG_SMOKE, useEscapeToClose } from '@/features/pos/posDialog';
import { playErrorBeep } from '@/lib/soundFx';

/**
 * Size / option picker. Mouse: a click adds one. Keyboard: arrows choose, Enter asks for the
 * quantity, Enter again adds; Esc goes back from the quantity, then closes.
 */
export function VariantPickerDialog({ pos }: { pos: PosCounterState }) {
  const {
    isDark,
    F,
    variantPickerProduct,
    setVariantPickerProduct,
    addToCart,
    inCartMap,
  } = pos;

  const variants = variantPickerProduct?.variants ?? [];
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [qtyVariant, setQtyVariant] = React.useState<ProductVariant | null>(null);
  const [qtyValue, setQtyValue] = React.useState('1');
  const buttonRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const priceOf = (v: ProductVariant) =>
    v.price !== undefined && v.price > 0 ? v.price : (variantPickerProduct?.price ?? 0) + (v.priceDelta || 0);
  const isOutOf = (v: ProductVariant) =>
    v.stock !== undefined && v.stock !== null
      ? v.stock <= 0
      : !!variantPickerProduct &&
        variantPickerProduct.openingStock !== null &&
        variantPickerProduct.openingStock !== undefined &&
        variantPickerProduct.openingStock <= 0;

  // Opening: start on the first option that is in stock and put focus on it.
  React.useEffect(() => {
    if (!variantPickerProduct) return;
    const first = variants.findIndex((v) => !isOutOf(v));
    setActiveIdx(first < 0 ? 0 : first);
    setQtyVariant(null);
    setQtyValue('1');
  }, [variantPickerProduct]);

  React.useEffect(() => {
    if (variantPickerProduct && !qtyVariant) buttonRefs.current[activeIdx]?.focus();
  }, [variantPickerProduct, qtyVariant, activeIdx]);

  useEscapeToClose(!!variantPickerProduct, () => {
    if (qtyVariant) setQtyVariant(null);
    else setVariantPickerProduct(null);
  });

  if (!variantPickerProduct) return null;

  const close = () => setVariantPickerProduct(null);

  /** Moves to the next option in stock; Up / Down jump a whole row of the grid. */
  const move = (key: string) => {
    const els = buttonRefs.current;
    const top = els[0]?.offsetTop;
    const cols = Math.max(1, els.filter((el) => el && el.offsetTop === top).length);
    const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : key === 'ArrowDown' ? cols : -cols;
    let i = activeIdx;
    for (;;) {
      const next = i + step;
      if (next < 0 || next >= variants.length) return;
      i = next;
      if (!isOutOf(variants[i])) break;
    }
    setActiveIdx(i);
  };

  const addVariant = (v: ProductVariant, qty: number) => {
    const isFood = variantPickerProduct.module === 'fastfood';
    const max = v.stock !== undefined && v.stock !== null ? v.stock : variantPickerProduct.openingStock;
    const inCart = inCartMap[`${variantPickerProduct.id}__${v.label}`] || 0;
    if (!(qty > 0) || (!isFood && max !== undefined && max !== null && inCart + qty > max)) {
      playErrorBeep();
      return;
    }
    addToCart(variantPickerProduct, qty, v.label, priceOf(v));
    close();
  };

  const focusRing = isDark ? 'rgba(255,77,100,0.55)' : 'rgba(229,25,55,0.45)';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: DIALOG_SMOKE,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1100,
      }}
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Choose an option of ${variantPickerProduct.name}`}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '420px',
          maxWidth: '92vw',
          backgroundColor: F.bgCard,
          borderRadius: DIALOG_RADIUS,
          border: `1px solid ${F.border}`,
          boxShadow: DIALOG_SHADOW,
          padding: '24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '18px', color: F.textPrimary }}>
              {variantPickerProduct.name}
            </div>
            <div style={{ fontSize: '12px', color: F.textSecondary, marginTop: '2px' }}>
              {qtyVariant
                ? `${qtyVariant.label} • Enter the quantity, then press Enter`
                : `${variantPickerProduct.category} • Select size or option to add to order`}
            </div>
          </div>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close"
            onClick={close}
            style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: F.textMuted, padding: '4px' }}
          >
            <Dismiss20Regular />
          </button>
        </div>

        {qtyVariant ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: '15px', fontWeight: 600, color: F.textPrimary }}>{qtyVariant.label}</div>
              <div style={{ fontSize: '13px', fontWeight: 600, color: isDark ? '#FF4D64' : F.accentRed }}>
                PKR {priceOf(qtyVariant).toLocaleString()}
              </div>
            </div>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 600, color: F.textSecondary }}>
              Qty
              <input
                autoFocus
                type="number"
                min={1}
                step="any"
                value={qtyValue}
                aria-label={`Quantity of ${qtyVariant.label}`}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setQtyValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addVariant(qtyVariant, Number(qtyValue));
                  }
                }}
                style={{
                  width: '88px',
                  height: '40px',
                  padding: '0 8px',
                  boxSizing: 'border-box',
                  borderRadius: '6px',
                  border: `1px solid ${F.border}`,
                  borderBottom: `2px solid ${F.accentRed}`,
                  outline: `2px solid ${focusRing}`,
                  outlineOffset: '1px',
                  backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : '#FFFFFF',
                  color: F.textPrimary,
                  fontFamily: F.font,
                  fontSize: '17px',
                  fontWeight: 700,
                  textAlign: 'center',
                }}
              />
            </label>
          </div>
        ) : (
          <div
            role="listbox"
            data-own-style
            aria-label="Options"
            onKeyDown={(e) => {
              if (e.key.startsWith('Arrow')) {
                e.preventDefault();
                move(e.key);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const v = variants[activeIdx];
                if (v && !isOutOf(v)) {
                  setQtyValue('1');
                  setQtyVariant(v);
                }
              }
            }}
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: '10px' }}
          >
            {variants.map((v, i) => {
              const finalPrice = priceOf(v);
              const isVarOut = isOutOf(v);
              const active = i === activeIdx;
              return (
                <button
                  key={v.id}
                  ref={(el) => {
                    buttonRefs.current[i] = el;
                  }}
                  type="button"
                  role="option"
                  data-own-style
                  aria-selected={active}
                  disabled={isVarOut}
                  tabIndex={active ? 0 : -1}
                  onFocus={() => setActiveIdx(i)}
                  onClick={() => {
                    if (isVarOut) return;
                    addToCart(variantPickerProduct, 1, v.label, finalPrice);
                    close();
                  }}
                  style={{
                    padding: '12px 10px',
                    borderRadius: '8px',
                    border: `1.5px solid ${active ? F.accentRed : F.border}`,
                    backgroundColor: active ? (isDark ? 'rgba(229, 25, 55, 0.15)' : '#FFF5F5') : F.bgSubtle,
                    outline: active ? `2px solid ${focusRing}` : 'none',
                    outlineOffset: '2px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '4px',
                    cursor: isVarOut ? 'not-allowed' : 'pointer',
                    opacity: isVarOut ? 0.4 : 1,
                    transition: 'all 0.12s ease',
                  }}
                  onMouseEnter={() => {
                    if (!isVarOut) setActiveIdx(i);
                  }}
                >
                  <span style={{ fontSize: '15px', fontWeight: 600, color: F.textPrimary }}>
                    {v.label}
                  </span>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: isDark ? '#FF4D64' : F.accentRed }}>
                    PKR {finalPrice.toLocaleString()}
                  </span>
                  {(v.stock !== undefined || variantPickerProduct.openingStock !== undefined) && (
                    <span style={{ fontSize: '10px', color: isVarOut ? '#EF4444' : F.textMuted, fontWeight: 600 }}>
                      {isVarOut ? 'Out of stock' : `${v.stock ?? variantPickerProduct.openingStock} left`}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <div style={{ fontSize: '11px', color: F.textMuted }}>
          {qtyVariant ? 'Enter adds to order · Esc goes back' : 'Arrows choose · Enter sets quantity · Esc closes'}
        </div>
      </div>
    </div>
  );
}
