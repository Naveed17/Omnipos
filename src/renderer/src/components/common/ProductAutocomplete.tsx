import React, { useState, useRef, useEffect } from 'react';
import { makeStyles, tokens, mergeClasses } from '@fluentui/react-components';
import { Food24Filled, BuildingRetail24Regular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { posApi } from '@/lib/api';
import { Product } from '@shared/types';
import { decodeProductVariants } from '@/lib/variants';
import { CustomInput } from '@/components/ui';
import { useNavigate } from 'react-router-dom';

export interface ProductAutocompleteProps {
  id?: string;
  value?: string;
  onChange: (value: string, product?: Product) => void;
  onSelectProduct?: (product: Product) => void;
  clearOnSelect?: boolean;
  filterModule?: 'fastfood' | 'minimart' | 'all';
  filterCategory?: string;
  filterCategories?: string[];
  products?: Product[];
  placeholder?: string;
  required?: boolean;
  label?: string;
  error?: string;
  disabled?: boolean;
  labelBg?: string;
  className?: string;
  autoFocus?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  fullWidthDropdown?: boolean;
}

const useStyles = makeStyles({
  container: {
    position: 'relative',
    width: '100%',
  },
  countBadge: {
    fontSize: '10.5px',
    color: tokens.colorNeutralForeground3,
    whiteSpace: 'nowrap',
    marginRight: '6px',
  },
  dropdown: {
    position: 'absolute',
    top: '100%',
    left: 0,
    right: 0,
    width: '100%',
    boxSizing: 'border-box',
    zIndex: 2500,
    marginTop: '4px',
    backgroundColor: tokens.colorNeutralBackground1,
    borderTopWidth: '1px',
    borderBottomWidth: '1px',
    borderLeftWidth: '1px',
    borderRightWidth: '1px',
    borderTopStyle: 'solid',
    borderBottomStyle: 'solid',
    borderLeftStyle: 'solid',
    borderRightStyle: 'solid',
    borderTopColor: tokens.colorNeutralStroke1,
    borderBottomColor: tokens.colorNeutralStroke1,
    borderLeftColor: tokens.colorNeutralStroke1,
    borderRightColor: tokens.colorNeutralStroke1,
    borderRadius: '8px',
    boxShadow: tokens.shadow16,
    maxHeight: '280px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    padding: '6px',
  },
  dropdownTableNarrow: {
    minWidth: '450px',
    maxWidth: '560px',
    width: 'max(100%, 450px)',
    right: 'auto',
  },
  dropdownHeader: {
    padding: '6px 10px',
    fontSize: '11px',
    fontWeight: 600,
    color: tokens.colorNeutralForeground3,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
  },
  noItems: {
    padding: '12px 10px',
    textAlign: 'center',
    fontSize: '12px',
    color: tokens.colorNeutralForeground3,
  },
  itemRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '10px',
    padding: '8px 10px',
    borderRadius: '8px',
    borderLeftWidth: '3px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'transparent',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.colorNeutralStroke3,
    cursor: 'pointer',
    boxSizing: 'border-box',
    transitionProperty: 'background-color, border-color',
    transitionDuration: '0.12s',
    transitionTimingFunction: 'ease',
    ':hover': {
      backgroundColor: tokens.colorNeutralBackground3,
    },
  },
  itemRowActive: {
    backgroundColor: tokens.colorNeutralBackground3,
    borderLeftColor: tokens.colorBrandStroke1,
  },
  thumb: {
    width: '36px',
    height: '36px',
    marginTop: '2px',
    borderRadius: '8px',
    overflow: 'hidden',
    backgroundColor: tokens.colorNeutralBackground2,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    borderTopWidth: '1px',
    borderBottomWidth: '1px',
    borderLeftWidth: '1px',
    borderRightWidth: '1px',
    borderTopStyle: 'solid',
    borderBottomStyle: 'solid',
    borderLeftStyle: 'solid',
    borderRightStyle: 'solid',
    borderTopColor: tokens.colorNeutralStroke2,
    borderBottomColor: tokens.colorNeutralStroke2,
    borderLeftColor: tokens.colorNeutralStroke2,
    borderRightColor: tokens.colorNeutralStroke2,
  },
  thumbImg: {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
  },
  thumbIconBrand: {
    width: '16px',
    height: '16px',
    color: tokens.colorBrandForeground1,
  },
  thumbIconNeutral: {
    width: '16px',
    height: '16px',
    color: tokens.colorNeutralForeground2,
  },
  itemInfo: {
    flex: 1,
    minWidth: 0,
  },
  itemName: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.colorNeutralForeground1,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  itemMeta: {
    fontSize: '11px',
    color: tokens.colorNeutralForeground3,
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    marginTop: '2px',
    flexWrap: 'wrap',
  },
  skuBadge: {
    fontFamily: 'monospace',
    backgroundColor: tokens.colorNeutralBackground3,
    padding: '1px 5px',
    borderRadius: '4px',
    fontSize: '10.5px',
  },
  variantBadge: {
    fontSize: '10.5px',
    fontWeight: 600,
  },
  priceText: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.colorBrandForeground1,
  },
  emptyCategoryWrap: {
    textAlign: 'center',
    padding: '8px 4px',
  },
  emptyCategoryTitle: {
    fontWeight: 600,
    color: tokens.colorNeutralForeground1,
    marginBottom: '4px',
  },
  emptyCategorySubtitle: {
    fontSize: '11px',
    color: tokens.colorNeutralForeground3,
    marginBottom: '10px',
  },
  addProductBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '6px 14px',
    fontSize: '11.5px',
    fontWeight: 600,
    color: '#ffffff',
    backgroundColor: '#E51937',
    borderTopStyle: 'none',
    borderBottomStyle: 'none',
    borderLeftStyle: 'none',
    borderRightStyle: 'none',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  variantPillList: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    marginTop: '7px',
    paddingTop: '6px',
    borderTopWidth: '1px',
    borderTopStyle: 'dashed',
    borderTopColor: tokens.colorNeutralStroke2,
    flexWrap: 'wrap',
  },
  variantSelectPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '3px 8px',
    fontSize: '11px',
    fontWeight: 600,
    borderRadius: '6px',
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground1,
    borderTopWidth: '1px', borderBottomWidth: '1px',
    borderLeftWidth: '1px', borderRightWidth: '1px',
    borderTopStyle: 'solid', borderBottomStyle: 'solid',
    borderLeftStyle: 'solid', borderRightStyle: 'solid',
    borderTopColor: tokens.colorNeutralStroke2, borderBottomColor: tokens.colorNeutralStroke2,
    borderLeftColor: tokens.colorNeutralStroke2, borderRightColor: tokens.colorNeutralStroke2,
    cursor: 'pointer',
    transitionProperty: 'all',
    transitionDuration: '0.12s',
    transitionTimingFunction: 'ease',
    ':hover': {
      backgroundColor: 'rgba(229, 25, 55, 0.12)',
      borderTopColor: '#E51937', borderBottomColor: '#E51937',
      borderLeftColor: '#E51937', borderRightColor: '#E51937',
      color: '#E51937',
    },
  },
  variantBadgeCount: {
    fontSize: '10.5px',
    fontWeight: 600,
    backgroundColor: 'rgba(229, 25, 55, 0.1)',
    color: '#E51937',
    padding: '1px 6px',
    borderRadius: '4px',
  },
});

export function ProductAutocomplete({
  id = 'product-autocomplete',
  value: controlledValue,
  onChange,
  onSelectProduct,
  clearOnSelect = false,
  filterModule = 'all',
  filterCategory,
  filterCategories,
  products: propProducts,
  placeholder = 'Search by product name, SKU or barcode...',
  required = false,
  label,
  error,
  disabled = false,
  labelBg,
  className,
  autoFocus = false,
  inputRef,
  onKeyDown,
  fullWidthDropdown = true,
}: ProductAutocompleteProps): React.JSX.Element {
  const styles = useStyles();
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [internalValue, setInternalValue] = useState(controlledValue ?? '');
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Synchronize internal value when controlled value changes externally
  useEffect(() => {
    if (controlledValue !== undefined) {
      setInternalValue(controlledValue);
    }
  }, [controlledValue]);

  // Reset keyboard navigation index when display text or open status changes
  useEffect(() => {
    setSelectedIndex(-1);
  }, [internalValue, isOpen]);

  const displayValue = controlledValue !== undefined ? controlledValue : internalValue;

  // Fetch products Cache-First (<5ms) when no explicit products prop is passed
  const { data: allProductsRaw = [] } = useQuery<Product[]>({
    queryKey: ['products'],
    queryFn: () => posApi.fetchProducts(),
    staleTime: 1000 * 60 * 5,
    enabled: !propProducts,
  });

  const allProducts = (propProducts ?? allProductsRaw).map(decodeProductVariants);

  const isCategoryFiltered = !!filterCategory;
  const isMultipleCategoryFiltered = !!filterCategories && filterCategories.length > 0;
  const isAnyCategoryFiltered = isCategoryFiltered || isMultipleCategoryFiltered;

  // Filter products by Module and Category if specified
  const filteredByModule = allProducts.filter((p) => {
    if (isCategoryFiltered) {
      if ((p.category || '').toLowerCase() !== filterCategory!.toLowerCase()) {
        return false;
      }
    } else if (isMultipleCategoryFiltered) {
      const pCat = (p.category || '').toLowerCase();
      if (!filterCategories!.some((c) => c.toLowerCase() === pCat)) {
        return false;
      }
    }
    if (filterModule === 'all') return true;
    if (filterModule === 'fastfood') {
      return (
        p.module === 'fastfood' ||
        p.itemRole === 'raw_ingredient' ||
        p.itemRole === 'food_menu' ||
        ['Burger', 'Pizza', 'Sides', 'Beverages', 'Fast Food', 'Snacks', 'Food', 'Kitchen', 'Raw Materials'].includes(p.category)
      );
    }
    if (filterModule === 'minimart') {
      return p.module === 'minimart' || p.itemRole === 'retail_product';
    }
    return true;
  });

  // When explicit products prop is passed, it is already pre-filtered by the caller.
  // Otherwise, use filteredByModule without incorrect fallback to allProducts of other modules.
  const availableProducts = propProducts
    ? propProducts
    : (filterModule !== 'all' || isAnyCategoryFiltered ? filteredByModule : allProducts);

  // Filter suggestions by search query (name, SKU barcode, category, variant barcode, tokens)
  const query = (displayValue || '').toLowerCase().trim();
  const queryTokens = query.split(/[\s,()/-]+/).filter(Boolean);

  const suggestions = availableProducts.filter((p) => {
    if (!query || queryTokens.length === 0) return true;

    // Direct match on base fields
    const baseFieldsMatch =
      p.name.toLowerCase().includes(query) ||
      (p.genericName && p.genericName.toLowerCase().includes(query)) ||
      (p.skuCode && p.skuCode.toLowerCase().includes(query)) ||
      (p.barcode && p.barcode.toLowerCase().includes(query)) ||
      (p.category && p.category.toLowerCase().includes(query)) ||
      (p.id && p.id.toLowerCase().includes(query));

    if (baseFieldsMatch) return true;

    // Token-based matching on base product details
    const pBaseText = `${p.name} ${p.genericName || ''} ${p.skuCode || ''} ${p.barcode || ''} ${p.category || ''}`.toLowerCase();
    if (queryTokens.every((t) => pBaseText.includes(t))) return true;

    // Token-based or direct matching on product variants
    if (p.variants && p.variants.length > 0) {
      return p.variants.some((v) => {
        const vText = `${p.name} ${v.label} ${v.skuCode || ''} ${(v as any).barcode || ''}`.toLowerCase();
        return (
          vText.includes(query) ||
          queryTokens.every((t) => vText.includes(t)) ||
          (v.skuCode && v.skuCode.toLowerCase().includes(query)) ||
          (v.label && v.label.toLowerCase().includes(query))
        );
      });
    }

    return false;
  });

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelect = (prod: Product, variant?: any) => {
    let finalProd = prod;
    let finalName = prod.name;
    if (variant) {
      finalName = `${prod.name} (${variant.label})`;
      const vPrice = variant.price !== undefined ? variant.price : (prod.price + (variant.priceDelta || 0));
      const vCost = variant.costDelta !== undefined ? ((prod.costPrice || 0) + variant.costDelta) : (prod.costPrice || 0);
      finalProd = {
        ...prod,
        name: finalName,
        price: vPrice,
        costPrice: vCost,
        skuCode: variant.skuCode || prod.skuCode,
        openingStock: variant.stock !== undefined ? variant.stock : prod.openingStock,
        selectedVariant: variant,
      } as any;
    }

    if (clearOnSelect) {
      setInternalValue('');
      onChange?.('', finalProd);
    } else {
      setInternalValue(finalName);
      onChange?.(finalName, finalProd);
    }
    if (onSelectProduct) {
      onSelectProduct(finalProd);
    }
    setIsOpen(false);
    setSelectedIndex(-1);
  };

  const visibleSuggestions = suggestions.slice(0, 20);

  return (
    <div ref={containerRef} className={mergeClasses(styles.container, className)}>
      <CustomInput
        ref={inputRef}
        autoFocus={autoFocus}
        id={id}
        label={label}
        labelBg={labelBg}
        required={required}
        value={displayValue}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => setIsOpen(true)}
        // Leaving the field by keyboard (Enter / Tab / arrows) closes the list too
        onBlur={(e) => {
          if (!containerRef.current?.contains(e.relatedTarget as Node | null)) {
            setIsOpen(false);
            setSelectedIndex(-1);
          }
        }}
        onChange={(e) => {
          const val = e.target.value;
          setInternalValue(val);
          onChange?.(val);
          setIsOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            // Open with nothing to pick: let Down move on to the next field
            if (isOpen && visibleSuggestions.length === 0) return;
            e.preventDefault();
            if (!isOpen) {
              setIsOpen(true);
              setSelectedIndex(0);
              return;
            }
            if (visibleSuggestions.length === 0) return;
            const nextIdx = selectedIndex < visibleSuggestions.length - 1 ? selectedIndex + 1 : 0;
            setSelectedIndex(nextIdx);
            itemRefs.current[nextIdx]?.scrollIntoView({ block: 'nearest' });
            return;
          }

          if (e.key === 'ArrowUp') {
            if (isOpen && visibleSuggestions.length === 0) return;
            e.preventDefault();
            if (!isOpen) {
              setIsOpen(true);
              setSelectedIndex(visibleSuggestions.length - 1);
              return;
            }
            if (visibleSuggestions.length === 0) return;
            const prevIdx = selectedIndex > 0 ? selectedIndex - 1 : visibleSuggestions.length - 1;
            setSelectedIndex(prevIdx);
            itemRefs.current[prevIdx]?.scrollIntoView({ block: 'nearest' });
            return;
          }

          if (e.key === 'Enter') {
            const rawTerm = (displayValue || '').trim().toLowerCase();
            if (isOpen && visibleSuggestions.length > 0) {
              e.preventDefault();
              const target =
                selectedIndex >= 0 && selectedIndex < visibleSuggestions.length
                  ? visibleSuggestions[selectedIndex]
                  : visibleSuggestions[0];
              const matchedV =
                rawTerm && target.variants
                  ? target.variants.find(
                      (v) =>
                        (v.skuCode && v.skuCode.toLowerCase() === rawTerm) ||
                        (v.label && v.label.toLowerCase() === rawTerm)
                    )
                  : undefined;
              handleSelect(target, matchedV);
              return;
            } else if (rawTerm) {
              // Direct barcode / SKU fallback lookup across all products
              const match = allProducts.find(
                (p) =>
                  (p.barcode && p.barcode.toLowerCase() === rawTerm) ||
                  (p.skuCode && p.skuCode.toLowerCase() === rawTerm) ||
                  (p.id && p.id.toLowerCase() === rawTerm) ||
                  `sku-${p.id.slice(-6)}`.toLowerCase() === rawTerm ||
                  (p.variants &&
                    p.variants.some(
                      (v) =>
                        (v.skuCode && v.skuCode.toLowerCase() === rawTerm) ||
                        ((v as any).barcode && (v as any).barcode.toLowerCase() === rawTerm)
                    )) ||
                  p.name.toLowerCase() === rawTerm ||
                  p.name.toLowerCase().includes(rawTerm)
              );
              if (match) {
                e.preventDefault();
                handleSelect(match);
                return;
              }
            }
          } else if (e.key === 'Escape') {
            setIsOpen(false);
            setSelectedIndex(-1);
          }
          onKeyDown?.(e);
        }}
        error={error}
        rightElement={
          availableProducts.length > 0 ? (
            <span className={styles.countBadge}>
              {availableProducts.length} items
            </span>
          ) : undefined
        }
      />

      {/* Floating Autocomplete Dropdown */}
      {isOpen && !disabled && (
        <div
          className={mergeClasses(
            styles.dropdown,
            !fullWidthDropdown && styles.dropdownTableNarrow
          )}
        >
          <div className={styles.dropdownHeader}>
            Catalog Quick Select ({suggestions.length} items)
          </div>

          {suggestions.length === 0 ? (
            <div className={styles.noItems}>
              {isCategoryFiltered ? (
                <div className={styles.emptyCategoryWrap}>
                  <div className={styles.emptyCategoryTitle}>
                    No products found in &quot;{filterCategory}&quot;
                  </div>
                  <div className={styles.emptyCategorySubtitle}>
                    Is category mein abhi tak koi item create nahi kiya gaya.
                  </div>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      navigate(
                        `/catalog/new?category=${encodeURIComponent(filterCategory!)}&module=${filterModule || 'minimart'}&returnUrl=/inventory/stock-in`
                      );
                    }}
                    className={styles.addProductBtn}
                  >
                    + Add New Product in &quot;{filterCategory}&quot;
                  </button>
                </div>
              ) : (
                propProducts && availableProducts.length === 0 && !displayValue
                  ? 'Please select a supplier / vendor above first.'
                  : `No items match "${displayValue}". Custom name will be used.`
              )}
            </div>
          ) : (
            visibleSuggestions.map((prod, idx) => {
              let matchedVariant: any = null;
              if (query && prod.variants && prod.variants.length > 0) {
                matchedVariant =
                  prod.variants.find((v) => {
                    const vText = `${prod.name} ${v.label} ${v.skuCode || ''} ${(v as any).barcode || ''}`.toLowerCase();
                    return queryTokens.every((t) => vText.includes(t)) && queryTokens.some((t) => t === v.label.toLowerCase());
                  }) ||
                  prod.variants.find((v) => {
                    const vLower = v.label.toLowerCase();
                    return queryTokens.some((t) => t === vLower || (t.length >= 2 && vLower.includes(t)));
                  }) ||
                  prod.variants.find((v) => {
                    return (v.skuCode && v.skuCode.toLowerCase() === query) ||
                      ((v as any).barcode && (v as any).barcode.toLowerCase() === query);
                  }) ||
                  null;
              }

              return (
                <div
                  key={prod.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(prod, matchedVariant || undefined);
                  }}
                  className={mergeClasses(
                    styles.itemRow,
                    selectedIndex === idx && styles.itemRowActive
                  )}
                >
                  {/* Thumbnail Preview */}
                  <div className={styles.thumb}>
                    {prod.imageUrl ? (
                      <img src={prod.imageUrl} alt={prod.name} className={styles.thumbImg} />
                    ) : prod.module === 'fastfood' ? (
                      <Food24Filled className={styles.thumbIconBrand} />
                    ) : (
                      <BuildingRetail24Regular className={styles.thumbIconNeutral} />
                    )}
                  </div>

                  {/* Name, Meta, Price & Variants */}
                  <div className={styles.itemInfo}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <span className={styles.itemName}>{prod.name}</span>
                          {prod.genericName && (
                            <span style={{ fontSize: '11px', color: '#0284c7', background: '#f0f9ff', border: '1px solid #bae6fd', padding: '1px 6px', borderRadius: '4px', fontWeight: 500 }}>
                              {prod.genericName}
                            </span>
                          )}
                          {prod.variants && prod.variants.length > 0 && (
                            <span className={styles.variantBadgeCount}>
                              {prod.variants.length} Sizes
                            </span>
                          )}
                        </div>
                        <div className={styles.itemMeta}>
                          <span>{prod.category || 'Product'}</span>
                          {prod.skuCode && (
                            <span className={styles.skuBadge}>
                              SKU: {prod.skuCode}
                            </span>
                          )}
                          {matchedVariant && (
                            <span className={styles.variantBadge} style={{ color: '#E51937', fontWeight: 600 }}>
                              Matched: {matchedVariant.label}
                            </span>
                          )}
                          {prod.openingStock !== undefined && (
                            <span>• {prod.openingStock} in stock</span>
                          )}
                        </div>
                      </div>

                      {/* Price */}
                      <div className={styles.priceText}>
                        PKR {(matchedVariant && matchedVariant.price !== undefined ? matchedVariant.price : prod.price).toLocaleString()}
                      </div>
                    </div>

                    {/* Quick-select pill buttons for each variant size! */}
                    {prod.variants && prod.variants.length > 0 && (
                      <div className={styles.variantPillList}>
                        {prod.variants.map((v) => {
                          const vPrice = v.price !== undefined ? v.price : (prod.price + (v.priceDelta || 0));
                          const isMatchedQuery =
                            (matchedVariant && matchedVariant.id === v.id) ||
                            (query && (
                              v.label.toLowerCase().includes(query) ||
                              queryTokens.some((t) => t === v.label.toLowerCase()) ||
                              (v.skuCode && v.skuCode.toLowerCase().includes(query))
                            ));
                          return (
                            <button
                              key={v.id}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleSelect(prod, v);
                              }}
                              className={styles.variantSelectPill}
                              style={isMatchedQuery ? { borderColor: '#E51937', backgroundColor: 'rgba(229, 25, 55, 0.1)', color: '#E51937', fontWeight: 600 } : undefined}
                              title={`Select ${prod.name} (${v.label}) - PKR ${vPrice.toLocaleString()}`}
                            >
                              <span style={{ fontWeight: 600 }}>{v.label}</span>
                              <span style={{ opacity: 0.85, fontSize: '10px' }}>
                                Rs. {vPrice.toLocaleString()}
                              </span>
                              {v.stock !== undefined && (
                                <span style={{ fontSize: '9.5px', color: (v.stock || 0) <= 0 ? '#DC2626' : '#107C41' }}>
                                  ({v.stock})
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
