import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  makeStyles,
  mergeClasses,
  tokens,
  Subtitle1,
  Subtitle2,
  Body1,
  Caption1,
  Badge,
  Button,
  Select,
  Checkbox,
  Label,
  Dialog,
  DialogSurface,
  DialogTitle,
  DialogBody,
  DialogActions,
  DialogContent,
} from '@fluentui/react-components';
import {
  Add20Regular,
  Search20Regular,
  Delete20Regular,
  Edit20Regular,
  Print20Regular,
  Dismiss20Regular,
  Receipt20Regular,
  Checkmark20Regular,
  Food24Regular,
  ShoppingBag24Regular,
  Box20Regular,
  Folder20Regular,
  Tag20Regular,
  Location20Regular,
  Ruler20Regular,
  Warning20Regular,
  ArrowSync20Regular,
  Flash20Regular,
  Info20Regular,
} from '@fluentui/react-icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { resolveApiUrl, posApi, round3 } from '@/lib/api';
import { StockMovement, Product, Category, ProductVariant, PurchaseBill } from '@shared/types';
import { getPackLevels, formatPackBreakdown } from '@shared/packUnits';
import { uid, formatPKR } from '@/lib/utils';
import { ProductAutocomplete } from '@/components/common/ProductAutocomplete';
import { TablePageSkeleton } from '@/components/skeletons/PageSkeletons';
import { vendorStorage } from './vendorStorage';
import { CustomInput, CustomSelect } from '@/components/ui';
import { useLicense } from '@/features/auth/LicenseModulesContext';
import { detectCategoryProfile, getFilteredProfileOptions } from '@/lib/categoryProfiles';
import { printGrn } from '@/lib/grnPrint';
import { printDocument } from '@/lib/printDocument';
import { KEYS, storage } from '@/lib/storage';
import { CustomDateField } from '@/components/ui/CustomDateField';
import { CustomDateTimeField } from '@/components/ui/CustomDateField';
import { lowStockLimit } from '@/lib/stockStatus';
import { Pager, usePaged } from '@/components/common/Pager';

export const FOOD_GROUPS: Record<string, { label: string; match: RegExp }> = {
  burgers: { label: 'Burgers & Sandwiches', match: /(burger|sandwich|shawarma|roll|wrap|patty)/i },
  pizza: { label: 'Pizzas & Calzones', match: /(pizza|calzone|slice|pasta|lasagna)/i },
  broast: { label: 'Fried Chicken, Broast & Wings', match: /(broast|crispy|fried|wing|nugget|tender|strip)/i },
  bbq: { label: 'BBQ, Tikka, Karahi & Gravies', match: /(bbq|tikka|kebab|karahi|handi|biryani|gravy|curry|kabab)/i },
  beverages: { label: 'Beverages, Drinks & Shakes', match: /(beverage|drink|shake|soda|cola|juice|tea|chai|coffee|water|cold drink)/i },
  deals: { label: 'Deals, Combos & Platters', match: /(deal|combo|family|platter|feast|special)/i },
  raw: { label: 'Raw Materials & Kitchen Supplies', match: /(raw|ingredient|material|chicken|meat|beef|mutton|sauce|bun|bread|cheese|mayo|ketchup|oil|packaging|box|disposable)/i },
  general: { label: 'General Food Menu', match: /.*/i },
};

export function detectFoodGroup(catName: string): string {
  const name = (catName || '').toLowerCase().trim();
  for (const [key, grp] of Object.entries(FOOD_GROUPS)) {
    if (key !== 'general' && grp.match.test(name)) {
      return key;
    }
  }
  return 'general';
}

const stockInSchema = z.object({
  module: z.enum(['fastfood', 'minimart']).default('minimart'),
  selectedProductId: z.string().optional(),
  productName: z.string().min(1, 'Please select or enter an item name'),
  vendorId: z.string().optional(),
  vendorName: z.string().optional(),
  quantity: z.coerce.number().positive('Qty must be more than 0'),
  unitPrice: z.coerce.number().min(0, 'Unit price cannot be negative'),
  discountPercent: z.coerce.number().min(0, 'Discount cannot be negative').max(100, 'Discount cannot exceed 100%').optional(),
  // 'base' (stock unit) or a pack level key from getPackLevels ('primary', 'pack:BOX'…)
  receiveUnit: z.string().optional(),
  batchNumber: z.string().optional(),
  expiryDate: z.string().optional(),
  /** The supplier's own bill / invoice number, for matching their statement */
  supplierInvoiceNo: z.string().optional(),
  invoiceDate: z.string().optional(),
  /** Free units from the supplier (e.g. 10 + 1): stocked at no extra cost */
  bonusQty: z.coerce.number().min(0, 'Bonus cannot be negative').optional(),
  /** Selling price from now on (new MRP on this delivery) */
  newRetailPrice: z.coerce.number().min(0).optional(),
  /** credit = added to the supplier's balance; cash = paid from the drawer now */
  payment: z.enum(['credit', 'cash']).optional(),
});

type StockInFormData = z.infer<typeof stockInSchema>;

const editSchema = z.object({
  id: z.string(),
  productName: z.string().min(1, 'Product name is required'),
  vendorName: z.string().optional(),
  quantity: z.coerce.number().positive('Qty must be more than 0'),
  unitPrice: z.coerce.number().min(0, 'Unit price cannot be negative'),
  discountPercent: z.coerce.number().min(0).max(100).optional(),
  note: z.string().optional(),
  date: z.string().optional(),
});

type EditFormData = z.infer<typeof editSchema>;

/**
 * Net (after-discount) value of a stock-in line. The net total is stored in the
 * note as "Line Total: PKR 1,234"; fall back to qty × unit cost when absent.
 */
function getMovementLineTotal(mov: Pick<StockMovement, 'quantity' | 'unitCost' | 'note' | 'referenceInvoice'>): number {
  const text = `${mov.note || ''} ${mov.referenceInvoice || ''}`;
  const match = text.match(/Line Total:\s*PKR\s*([\d,]+(?:\.\d+)?)/i);
  if (match) {
    const parsed = Number(match[1].replace(/,/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return (Number(mov.quantity) || 0) * (Number(mov.unitCost) || 0);
}

/** Gross (pre-discount) unit price recorded in the note as "Gross: PKR 120/unit". */
function getMovementGrossUnitPrice(mov: Pick<StockMovement, 'unitCost' | 'note' | 'referenceInvoice'>): number {
  const text = `${mov.note || ''} ${mov.referenceInvoice || ''}`;
  const match = text.match(/Gross:\s*PKR\s*([\d,]+(?:\.\d+)?)\s*\/unit/i);
  if (match) {
    const parsed = Number(match[1].replace(/,/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number(mov.unitCost) || 0;
}

/** Remove the auto-generated "Vendor / Discount / Gross / Sizes / Line Total" parts so edits don't pile them up. */
function stripAutoNoteParts(note?: string): string {
  return (note || '')
    .split(' • ')
    .map((part) => part.trim())
    .filter((part) => part && !/^(Vendor|Discount|Gross|Sizes|Line Total):/i.test(part))
    .join(' • ');
}

/** Net (after-discount) unit cost, rounded to paisa. */
const netUnitCost = (lineTotal: number, qty: number) => (qty > 0 ? Math.round((lineTotal / qty) * 100) / 100 : 0);

import { useStockInStyles, useStyles } from './stockIn.styles';
import { useAppToast, useConfirmDialog } from '@/context/AppNotificationContext';
import { useAuth } from '@/features/auth/AuthContext';

export function StockInView(): React.JSX.Element {
  const styles = useStockInStyles();
  const queryClient = useQueryClient();
  const { notifySuccess, notifyError, notifyWarning } = useAppToast();
  const confirmModal = useConfirmDialog();
  // Editing / reversing stock entries needs the "Stock Corrections" permission
  const { hasPermission } = useAuth();
  const canAdjust = hasPermission('stock_adjust');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Right Drawer State
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [editingMovement, setEditingMovement] = useState<StockMovement | null>(null);

  // Print Modal State
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [printingMovement, setPrintingMovement] = useState<StockMovement | null>(null);

  const vendors = vendorStorage.getVendors();
  const location = useLocation();
  const navigate = useNavigate();

  // Fetch Stock Movements: Offline-First Cache (<5ms)
  const { data: movements = [], isLoading } = useQuery<StockMovement[]>({
    queryKey: ['stock-movements'],
    queryFn: () => posApi.fetchStockMovements(),
  });

  // Purchase bills map for linking supplier invoices
  const purchaseBills = React.useMemo(() => vendorStorage.getPurchaseBills(), [movements.length]);
  const purchaseBillsMap = React.useMemo(() => {
    const map = new Map<string, PurchaseBill>();
    purchaseBills.forEach((b) => {
      map.set(b.billNumber.trim().toLowerCase(), b);
      map.set(b.id, b);
    });
    return map;
  }, [purchaseBills]);

  // Helper to reliably resolve vendor / supplier name (never show 'purchase_invoice')
  const getResolvedVendorName = React.useCallback(
    (mov: StockMovement): string => {
      if (mov.vendorName && mov.vendorName.trim() && mov.vendorName !== 'purchase_invoice') {
        return mov.vendorName.trim();
      }
      if (mov.referenceInvoice) {
        const linkedBill = purchaseBillsMap.get(mov.referenceInvoice.trim().toLowerCase());
        if (linkedBill?.vendorName && linkedBill.vendorName.trim() && linkedBill.vendorName !== 'purchase_invoice') {
          return linkedBill.vendorName.trim();
        }
      }
      if (mov.reason && mov.reason.trim() && mov.reason !== 'purchase_invoice') {
        return mov.reason.trim();
      }
      return 'Direct Supplier / Purchase';
    },
    [purchaseBillsMap]
  );

  // Helper to accurately resolve movement date (correcting midnight UTC bug)
  const getResolvedDate = React.useCallback(
    (mov: StockMovement): Date => {
      const d = new Date(mov.date);
      // Check if midnight UTC bug (saved as 00:00:00Z which shows as 05:00 AM in PKT)
      if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) {
        if (mov.referenceInvoice) {
          const linkedBill = purchaseBillsMap.get(mov.referenceInvoice.trim().toLowerCase());
          if (linkedBill?.createdAt) {
            return new Date(linkedBill.createdAt);
          }
        }
      }
      return d;
    },
    [purchaseBillsMap]
  );

  // Auto-healing migration for existing records in Dexie that had 'purchase_invoice' or midnight UTC
  useEffect(() => {
    const healLegacyRecords = async () => {
      const bills = vendorStorage.getPurchaseBills();
      const bMap = new Map(bills.map((b) => [b.billNumber.trim().toLowerCase(), b]));
      let anyChanged = false;

      for (const m of movements) {
        // Only heal legacy purchase inflows. Stock-out, sales-return and POS-sale
        // movements must never have their reason/date rewritten.
        if (m.type !== 'in') continue;
        const isLegacyPurchaseLabel = m.reason === 'purchase_invoice' || m.vendorName === 'purchase_invoice';
        if (!isLegacyPurchaseLabel) continue;

        let needsPatch = false;
        const patch: Partial<StockMovement> = {};
        const linked = m.referenceInvoice ? bMap.get(m.referenceInvoice.trim().toLowerCase()) : null;

        // Fix 'purchase_invoice' vendor label
        if (isLegacyPurchaseLabel) {
          const vName = linked?.vendorName || (m.vendorName && m.vendorName !== 'purchase_invoice' ? m.vendorName : null) || 'General Supplier';
          patch.vendorName = vName;
          patch.reason = vName;
          needsPatch = true;
        }

        // Fix midnight UTC (05:00 AM) date
        const d = new Date(m.date);
        if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) {
          if (linked?.createdAt) {
            patch.date = linked.createdAt;
            needsPatch = true;
          } else {
            const now = new Date();
            const [y, mon, day] = m.date.slice(0, 10).split('-').map(Number);
            if (y && mon && day) {
              patch.date = new Date(y, mon - 1, day, now.getHours(), now.getMinutes(), now.getSeconds()).toISOString();
              needsPatch = true;
            }
          }
        }

        if (needsPatch) {
          anyChanged = true;
          await posApi.updateStockMovement(m.id, patch);
        }
      }

      if (anyChanged) {
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
      }
    };

    if (movements.length > 0) {
      healLegacyRecords();
    }
  }, [movements.length]);

  // Fetch Products for Live Stock Inspection (Exclude made-to-order kitchen food)
  const { data: allProductsRaw = [] } = useQuery<Product[]>({
    queryKey: ['products'],
    queryFn: () => posApi.fetchProducts(),
    staleTime: 60000,
  });

  const { can, businessProfiles = ['standard', 'food'] } = useLicense();
  const hasFastFood = can('fastfood');
  const hasOmnimart = can('omnimart');

  // Active module: dynamically defaults to fastfood if user only enabled food module
  const [activeModule, setActiveModule] = useState<'fastfood' | 'minimart'>(() => {
    if (hasFastFood && !hasOmnimart) return 'fastfood';
    if (!hasFastFood && hasOmnimart) return 'minimart';
    return 'fastfood';
  });

  useEffect(() => {
    if (hasFastFood && !hasOmnimart && activeModule !== 'fastfood') {
      setActiveModule('fastfood');
    } else if (!hasFastFood && hasOmnimart && activeModule !== 'minimart') {
      setActiveModule('minimart');
    }
  }, [hasFastFood, hasOmnimart]);

  const allProducts = React.useMemo(() => {
    return allProductsRaw.filter((p) => {
      if (activeModule === 'fastfood') {
        if (!hasOmnimart) return p.module !== 'minimart';
        return p.module === 'fastfood' || p.itemRole === 'food_menu' || p.itemRole === 'raw_ingredient';
      } else {
        if (!hasFastFood) return p.module !== 'fastfood';
        return p.module === 'minimart' || p.itemRole === 'retail_product';
      }
    });
  }, [allProductsRaw, activeModule, hasFastFood, hasOmnimart]);

  // Fetch Categories for quick category filtering in form & logs table
  const { data: categories = [] } = useQuery<Category[]>({
    queryKey: ['categories'],
    queryFn: () => posApi.fetchCategories(),
  });

  const [selectedMainCategory, setSelectedMainCategory] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [tableMainCategoryFilter, setTableMainCategoryFilter] = useState<string>('all');
  const [tableCategoryFilter, setTableCategoryFilter] = useState<string>('all');

  // Top Card Create Form
  const form = useForm<StockInFormData>({
    resolver: zodResolver(stockInSchema) as any,
    defaultValues: {
      module: hasFastFood && !hasOmnimart ? 'fastfood' : 'minimart',
      selectedProductId: '',
      productName: '',
      vendorId: '',
      vendorName: '',
      quantity: 1,
      unitPrice: 0,
      discountPercent: 0,
      supplierInvoiceNo: '',
      invoiceDate: '',
      bonusQty: 0,
      newRetailPrice: 0,
      payment: 'credit',
    },
  });

  // Keep form's module value synced with activeModule
  useEffect(() => {
    form.setValue('module', activeModule);
  }, [activeModule]);

  const moduleCategories = React.useMemo(() => {
    return categories.filter((c) => {
      if (activeModule === 'fastfood') {
        if (!hasOmnimart) return c.module !== 'minimart';
        return c.module === 'fastfood' || c.profile === 'food';
      } else {
        if (!hasFastFood) return c.module !== 'fastfood';
        return c.module === 'minimart' || c.profile !== 'food';
      }
    });
  }, [categories, activeModule, hasFastFood, hasOmnimart]);

  const mainCategoryOptions = React.useMemo(() => {
    if (activeModule === 'fastfood') {
      const opts = [{ value: 'all', label: `All Food Categories (${moduleCategories.length})` }];
      const presentGroups = new Set<string>();

      moduleCategories.forEach((c) => {
        const grp = detectFoodGroup(c.name);
        presentGroups.add(grp);
      });

      // Show present food groups with counts
      presentGroups.forEach((grpKey) => {
        const grp = FOOD_GROUPS[grpKey];
        if (grp) {
          const count = moduleCategories.filter((c) => detectFoodGroup(c.name) === grpKey).length;
          opts.push({ value: grpKey, label: `${grp.label} (${count})` });
        }
      });

      // Show any other food groups not currently present
      Object.entries(FOOD_GROUPS).forEach(([grpKey, grp]) => {
        if (!presentGroups.has(grpKey) && grpKey !== 'general') {
          opts.push({ value: grpKey, label: grp.label });
        }
      });

      return opts;
    }

    const retailProfileLabels: Record<string, string> = {
      footwear: 'Footwear & Shoes',
      apparel: 'Garments & Clothing',
      grocery: 'Grocery & Supermarket',
      bakery: 'Bakery & Confectionery',
      cosmetics: 'Cosmetics & Beauty',
      pharmacy: 'Pharmacy & Health',
      hardware: 'Sanitary, Hardware & Paint',
      electric: 'Electrical Store & Lighting',
      electronics: 'Electronics & Mobile',
      cctv: 'CCTV & Surveillance',
      stationery: 'Books & Stationery',
      toys: 'Baby & Kids Toys',
      jewellery: 'Jewellery & Watches',
      optics: 'Optics & Eyewear',
      standard: 'General Retail',
    };

    const allowedProfiles = new Set<string>(
      getFilteredProfileOptions('minimart', businessProfiles).map((p) => p.value)
    );

    const presentProfiles = new Set<string>();
    moduleCategories.forEach((c) => {
      const prof = detectCategoryProfile(c.name, c.profile);
      if (prof && prof !== 'food') {
        if (allowedProfiles.size === 0 || allowedProfiles.has(prof)) {
          presentProfiles.add(prof);
        }
      }
    });

    const opts = [{ value: 'all', label: `All Retail Categories (${moduleCategories.length})` }];

    presentProfiles.forEach((profKey) => {
      const label = retailProfileLabels[profKey] || profKey.toUpperCase();
      const count = moduleCategories.filter((c) => detectCategoryProfile(c.name, c.profile) === profKey).length;
      opts.push({ value: profKey, label: `${label} (${count})` });
    });

    Object.entries(retailProfileLabels).forEach(([profKey, label]) => {
      if (
        !presentProfiles.has(profKey) &&
        profKey !== 'standard' &&
        (allowedProfiles.size === 0 || allowedProfiles.has(profKey))
      ) {
        opts.push({ value: profKey, label });
      }
    });

    return opts;
  }, [moduleCategories, activeModule, businessProfiles]);

  // Sub-categories available based on selected main category
  const availableCategories = React.useMemo(() => {
    if (selectedMainCategory === 'all') {
      return moduleCategories;
    }
    if (activeModule === 'fastfood') {
      const matched = moduleCategories.filter((c) => detectFoodGroup(c.name) === selectedMainCategory);
      return matched.length > 0 ? matched : moduleCategories;
    }
    const matched = moduleCategories.filter((c) => {
      const prof = detectCategoryProfile(c.name, c.profile);
      return prof === selectedMainCategory;
    });
    return matched.length > 0 ? matched : moduleCategories;
  }, [moduleCategories, selectedMainCategory, activeModule]);

  // Count products available in selected category or main category
  const categoryProducts = React.useMemo(() => {
    if (selectedCategory !== 'all') {
      return allProducts.filter(
        (p) => (p.category || '').toLowerCase() === selectedCategory.toLowerCase()
      );
    }
    if (selectedMainCategory !== 'all') {
      const allowedCats = availableCategories.map((c) => c.name.toLowerCase());
      return allProducts.filter((p) => allowedCats.includes((p.category || '').toLowerCase()));
    }
    return allProducts;
  }, [allProducts, selectedCategory, selectedMainCategory, availableCategories]);

  // If selected category changes and the currently selected product does not belong to it, clear selection
  useEffect(() => {
    if (selectedCategory !== 'all') {
      const currentProdId = form.getValues('selectedProductId');
      if (currentProdId) {
        const prod = allProducts.find((p) => p.id === currentProdId);
        if (prod && (prod.category || '').toLowerCase() !== selectedCategory.toLowerCase()) {
          form.setValue('selectedProductId', '');
          form.setValue('productName', '');
        }
      }
    }
  }, [selectedCategory, allProducts]);

  // When activeModule changes, reset all category selections
  useEffect(() => {
    setSelectedMainCategory('all');
    setSelectedCategory('all');
    setTableMainCategoryFilter('all');
    setTableCategoryFilter('all');
    form.setValue('selectedProductId', '');
    form.setValue('productName', '');
  }, [activeModule]);

  // Prefill from Navigation State (e.g. from Dashboard or Vendors)
  useEffect(() => {
    const s = location.state as any;
    if (s?.productName) {
      form.setValue('productName', s.productName);
      if (s.productId) form.setValue('selectedProductId', s.productId);
      if (s.costPrice) form.setValue('unitPrice', s.costPrice);
      if (s.quantity && Number(s.quantity) > 0) form.setValue('quantity', Number(s.quantity));
    }
    if (s?.vendorName) {
      form.setValue('vendorName', s.vendorName);
      if (s.vendorId) form.setValue('vendorId', s.vendorId);
    }
  }, [location.state]);

  // A product opened from elsewhere (Restock, stock alerts): also pick its main and sub category,
  // once the product list has loaded
  const prefillCategoryDone = React.useRef<string | null>(null);
  useEffect(() => {
    const s = location.state as any;
    if (!s?.productId || prefillCategoryDone.current === location.key) return;
    const prod = allProducts.find((p) => p.id === s.productId);
    if (!prod) return;
    prefillCategoryDone.current = location.key;
    if (!prod.category) return;
    const cat = moduleCategories.find((c) => c.name.toLowerCase() === prod.category!.toLowerCase());
    if (activeModule === 'fastfood') {
      setSelectedMainCategory(detectFoodGroup(prod.category));
    } else {
      const prof = detectCategoryProfile(prod.category, cat?.profile);
      if (prof && prof !== 'food') setSelectedMainCategory(prof);
    }
    setSelectedCategory(cat?.name || prod.category);
  }, [location.state, location.key, allProducts, moduleCategories, activeModule]);

  // Right Drawer Edit Form
  const editForm = useForm<EditFormData>({
    resolver: zodResolver(editSchema) as any,
    defaultValues: {
      id: '',
      productName: '',
      vendorName: '',
      quantity: 1,
      unitPrice: 0,
      discountPercent: 0,
      note: '',
    },
  });

  const watchedQty = form.watch('quantity') || 0;
  const watchedPrice = form.watch('unitPrice') || 0;
  const watchedDiscountPercent = form.watch('discountPercent') || 0;
  const watchedProductId = form.watch('selectedProductId');
  const watchedProductName = form.watch('productName');

  const selectedProduct = React.useMemo(() => {
    if (watchedProductId) {
      const byId = allProducts.find((p) => p.id === watchedProductId);
      if (byId) return byId;
    }
    if (watchedProductName?.trim()) {
      const q = watchedProductName.trim().toLowerCase();
      return (
        allProducts.find(
          (p) =>
            p.name.toLowerCase() === q ||
            (p.skuCode && p.skuCode.toLowerCase() === q)
        ) || null
      );
    }
    return null;
  }, [watchedProductId, watchedProductName, allProducts]);

  /**
   * Cost per stock unit of the item's latest purchase (supplier receipt, opening stock): the
   * form starts from it, and receiving it makes it the item's cost.
   */
  /** The item's latest supplier delivery (not a return, count or correction) */
  const lastPurchaseOf = React.useCallback(
    (productId: string | undefined | null): StockMovement | null => {
      if (!productId) return null;
      let latest: StockMovement | null = null;
      for (const m of movements) {
        if (m.productId !== productId || m.type !== 'in' || !(Number(m.unitCost) > 0) || m.reversedAt) continue;
        if (/return|reversal|count|adjust|correction/i.test(String(m.reason || ''))) continue;
        if (!latest || new Date(m.date).getTime() > new Date(latest.date).getTime()) latest = m;
      }
      return latest;
    },
    [movements]
  );

  /**
   * Fill the form from the item's last delivery: supplier, unit (carton/box…), cost, discount,
   * batch and expiry. Everything stays editable; an item with no history starts from its own
   * cost and batch.
   */
  const prefillFromLastPurchase = (prod: Product) => {
    const last = lastPurchaseOf(prod.id);
    const note = String(last?.note || '');
    const baseCost = last ? Number(last.unitCost) : Number(prod.costPrice) > 0 ? Number(prod.costPrice) : 0;

    // Unit it was received in last time ("Received: 2 CARTON × 600 = 1200 Piece")
    const hasVariants = !!(prod.variants && prod.variants.length > 0);
    const levels = hasVariants ? [] : getPackLevels(prod);
    const unitMatch = note.match(/Received:\s*[\d.]+\s+(.+?)\s+×\s*([\d.]+)/);
    const level = unitMatch
      ? levels.find((l) => l.unit.toUpperCase() === unitMatch[1].trim().toUpperCase() && l.factor === Number(unitMatch[2])) ||
        levels.find((l) => l.unit.toUpperCase() === unitMatch[1].trim().toUpperCase())
      : undefined;
    const factor = level ? level.factor : 1;
    form.setValue('receiveUnit', level ? level.key : 'base');

    // Supplier discount from last time: show the supplier's gross price with the same %
    const discMatch = note.match(/Discount:\s*([\d.]+)%/);
    const grossMatch = note.match(/Gross:\s*PKR\s*([\d,.]+)/);
    const disc = discMatch ? Number(discMatch[1]) : 0;
    const gross = grossMatch ? Number(grossMatch[1].replace(/,/g, '')) : 0;
    if (disc > 0 && gross > 0) {
      form.setValue('discountPercent', disc);
      form.setValue('unitPrice', gross);
      baseCostRef.current = null;
    } else {
      form.setValue('discountPercent', 0);
      // The supplier's price per unit received: line total ÷ paid units. The stored cost per
      // stock unit is rounded (1000 / 600 = 1.67) and lowered by free bonus units.
      const totalMatch = note.match(/Line Total:\s*PKR\s*([\d,.]+)/);
      const bonusMatch = note.match(/Bonus:\s*\+([\d.]+)/);
      const lineTotal = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : 0;
      const paidUnits = last ? Number(last.quantity) / factor - (bonusMatch ? Number(bonusMatch[1]) : 0) : 0;
      const exact = lineTotal > 0 && paidUnits > 0 ? lineTotal / paidUnits : baseCost * factor;
      const shown = exact > 0 ? Math.round(exact * 100) / 100 : 0;
      form.setValue('unitPrice', shown);
      baseCostRef.current = shown > 0 ? { shown, base: exact / factor } : null;
    }

    form.setValue('batchNumber', last?.batchNumber || prod.batchNumber || '');
    form.setValue('expiryDate', String(last?.expiryDate || prod.expiryDate || '').slice(0, 10));

    // Same supplier as last time, unless one is already chosen for this delivery
    const lastVendor = last?.vendorName && !/^(supplier purchase|purchase_invoice)$/i.test(last.vendorName) ? last.vendorName : '';
    if (lastVendor && !form.getValues('vendorName')) {
      const matched = vendors.find((v) => (last?.vendorId && v.id === last.vendorId) || v.name === lastVendor);
      form.setValue('vendorName', matched ? matched.name : lastVendor);
      form.setValue('vendorId', matched ? matched.id : last?.vendorId || '');
    }

    form.setValue('newRetailPrice', Number(prod.price) > 0 ? Number(prod.price) : 0);
  };

  // Pack levels ↔ base unit for the selected product (e.g. 1 Carton = 10 Box = 100 Strip = 1000 Tablet)
  const conversion = React.useMemo(() => {
    if (!selectedProduct) return null;
    if (selectedProduct.variants && selectedProduct.variants.length > 0) return null;
    const levels = getPackLevels(selectedProduct);
    if (!levels.length) return null;
    return {
      levels,
      base: selectedProduct.secondaryUnit || selectedProduct.unit || 'PCS',
    };
  }, [selectedProduct]);
  const watchedReceiveUnit = form.watch('receiveUnit') || 'base';
  // The pack level the line is received in (null = base unit)
  const receiveLevel = conversion ? conversion.levels.find((l) => l.key === watchedReceiveUnit) || null : null;

  // Unrounded cost per stock unit from the last unit switch (so 1000 → 3.33 → 1000, not 999)
  const baseCostRef = React.useRef<{ shown: number; base: number } | null>(null);
  /**
   * Change the unit the line is received in. The cost per stock unit stays the same, so the
   * cost field is converted (Rs 8 / TABLET → Rs 2400 / CARTON of 300) and the margin does not jump.
   * The user can still overwrite it with the supplier's pack price.
   */
  const changeReceiveUnit = (next: string) => {
    const factorOf = (key: string) => conversion?.levels.find((l) => l.key === key)?.factor || 1;
    const prevFactor = factorOf(form.getValues('receiveUnit') || 'base');
    const nextFactor = factorOf(next);
    form.setValue('receiveUnit', next);
    const shown = Number(form.getValues('unitPrice')) || 0;
    if (shown > 0 && prevFactor !== nextFactor) {
      const last = baseCostRef.current;
      const base = last && last.shown === shown ? last.base : shown / prevFactor;
      const converted = Math.round(base * nextFactor * 100) / 100;
      baseCostRef.current = { shown: converted, base };
      form.setValue('unitPrice', converted);
    }
  };

  // Per-size / variant allocation state for stock receiving
  const [variantStockInQty, setVariantStockInQty] = useState<Record<string, number>>({});

  // Reset/re-initialize variant allocations whenever selected product changes
  useEffect(() => {
    if (selectedProduct && selectedProduct.variants && selectedProduct.variants.length > 0) {
      const initialMap: Record<string, number> = {};
      selectedProduct.variants.forEach((v) => {
        initialMap[v.id] = 0;
      });
      setVariantStockInQty(initialMap);
    } else {
      setVariantStockInQty({});
    }
  }, [selectedProduct?.id]);

  const handleVariantQtyChange = (variantId: string, qty: number) => {
    setVariantStockInQty((prev) => {
      const next = { ...prev, [variantId]: qty };
      const totalUnits = Object.values(next).reduce((sum, q) => sum + (Number(q) || 0), 0);
      if (totalUnits > 0) {
        form.setValue('quantity', totalUnits, { shouldValidate: true });
      }
      return next;
    });
  };

  const handleDistributeEvenly = () => {
    if (!selectedProduct?.variants || selectedProduct.variants.length === 0) return;
    const total = Number(form.getValues('quantity')) || 0;
    const count = selectedProduct.variants.length;
    if (total <= 0) return;

    const basePerVariant = Math.floor(total / count);
    const remainder = total % count;

    const next: Record<string, number> = {};
    selectedProduct.variants.forEach((v, index) => {
      next[v.id] = basePerVariant + (index < remainder ? 1 : 0);
    });
    setVariantStockInQty(next);
  };

  const handleResetVariantQuantities = () => {
    if (!selectedProduct?.variants) return;
    const next: Record<string, number> = {};
    selectedProduct.variants.forEach((v) => {
      next[v.id] = 0;
    });
    setVariantStockInQty(next);
  };

  const subTotal = watchedQty * watchedPrice;
  const watchedBonus = Number(form.watch('bonusQty')) || 0;
  const watchedNewPrice = Number(form.watch('newRetailPrice')) || 0;
  const discountAmount = Math.round((subTotal * watchedDiscountPercent) / 100);
  const lineTotal = Math.max(0, subTotal - discountAmount);

  // Edit Drawer calculated line total
  const editWatchedQty = editForm.watch('quantity') || 0;
  const editWatchedPrice = editForm.watch('unitPrice') || 0;
  const editWatchedDiscount = editForm.watch('discountPercent') || 0;
  const editSubTotal = editWatchedQty * editWatchedPrice;
  const editDiscountAmount = Math.round((editSubTotal * editWatchedDiscount) / 100);
  const editLineTotal = Math.max(0, editSubTotal - editDiscountAmount);

  // Mutation to Save Stock In Invoice
  const saveMutation = useMutation({
    mutationFn: async (data: StockInFormData) => {
      const base = await resolveApiUrl();
      const unitCost = data.unitPrice;
      const sub = data.quantity * unitCost;
      const discAmt = Math.round((sub * (data.discountPercent || 0)) / 100);
      const calcTotal = Math.max(0, sub - discAmt);

      // Prepare updated variants array if product has variants
      let updatedVariants: ProductVariant[] | undefined;
      const hasAnyVariantQty = Object.values(variantStockInQty).some((q) => q > 0);

      if (selectedProduct && selectedProduct.variants && selectedProduct.variants.length > 0) {
        updatedVariants = selectedProduct.variants.map((v) => {
          const added = hasAnyVariantQty ? (Number(variantStockInQty[v.id]) || 0) : 0;
          return {
            ...v,
            stock: Math.max(0, (Number(v.stock) || 0) + added),
          };
        });
      }

      const variantSummary = updatedVariants && hasAnyVariantQty
        ? updatedVariants
            .filter((v) => (variantStockInQty[v.id] || 0) > 0)
            .map((v) => `${v.label} (+${variantStockInQty[v.id]})`)
            .join(', ')
        : null;

      // Wholesale receiving (e.g. Cartons) is stored in the base unit (e.g. Pieces).
      // Bonus units come in with the paid ones and lower the cost of every unit.
      const level = conversion ? conversion.levels.find((l) => l.key === data.receiveUnit) : undefined;
      const unitFactor = level ? level.factor : 1;
      const bonus = Math.max(0, Number(data.bonusQty) || 0);
      const baseQty = round3((data.quantity + bonus) * unitFactor);

      const noteDetails = [
        data.vendorName ? `Vendor: ${data.vendorName}` : null,
        data.discountPercent && data.discountPercent > 0 ? `Discount: ${data.discountPercent}% (-PKR ${discAmt.toLocaleString()})` : null,
        data.discountPercent && data.discountPercent > 0 ? `Gross: PKR ${unitCost.toLocaleString()}/unit` : null,
        bonus > 0 ? `Bonus: +${bonus} free (paid ${data.quantity})` : null,
        level && conversion ? `Received: ${data.quantity + bonus} ${level.unit} × ${level.factor} = ${baseQty} ${conversion.base}` : null,
        variantSummary ? `Sizes: ${variantSummary}` : null,
        `Line Total: PKR ${calcTotal.toLocaleString()}`,
        data.invoiceDate ? `Invoice date: ${data.invoiceDate}` : null,
      ]
        .filter(Boolean)
        .join(' • ');
      const supplier = data.vendorName ? vendorStorage.findVendor({ id: data.vendorId, name: data.vendorName }) : undefined;

      await posApi.saveStockMovement({
        module: data.module || activeModule,
        type: 'in',
        productId: data.selectedProductId || uid('prod_'),
        productName: data.productName,
        quantity: baseQty,
        // Net (after discount) cost per base unit drives weighted average costing and valuation
        unitCost: netUnitCost(calcTotal, baseQty),
        batchNumber: data.batchNumber?.trim() || undefined,
        expiryDate: data.expiryDate || undefined,
        vendorName: data.vendorName || 'Supplier Purchase',
        // The backend posts the payable to this supplier in the same transaction as the stock
        vendorId: supplier?.id,
        reason: data.vendorName || 'Supplier Purchase',
        referenceInvoice: data.supplierInvoiceNo?.trim() || undefined,
        note: noteDetails,
        // New selling price, only when it changed
        newRetailPrice:
          Number(data.newRetailPrice) > 0 && Number(data.newRetailPrice) !== Number(selectedProduct?.price || 0)
            ? Number(data.newRetailPrice)
            : undefined,
        paidCash: data.payment === 'cash' ? calcTotal : undefined,
        // Exact bill amount for the supplier ledger (unit cost is rounded)
        lineTotal: calcTotal,
        variants: updatedVariants,
        // Size split ({ S: 2, M: 3 }) so the backend updates size stock and can reverse it
        variantAllocations:
          selectedProduct?.variants && hasAnyVariantQty
            ? Object.fromEntries(
                selectedProduct.variants
                  .filter((v) => (Number(variantStockInQty[v.id]) || 0) > 0)
                  .map((v) => [v.label, Number(variantStockInQty[v.id])])
              )
            : undefined,
        date: new Date().toISOString(),
      });

      // Refresh suppliers so the new payable / payment shows (posted by the backend)
      if (supplier) void vendorStorage.syncWithServer();
      if (data.payment === 'cash' && calcTotal > 0) {
        // This till's drawer copy (the backend drawer was updated with the receipt)
        posApi.adjustLocalDrawer('cashOut', calcTotal);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['inventory-dashboard'] });
      setVariantStockInQty({});
      form.reset({
        module: form.getValues('module') || 'minimart',
        selectedProductId: '',
        productName: '',
        vendorId: '',
        vendorName: '',
        quantity: 1,
        unitPrice: 0,
        discountPercent: 0,
        receiveUnit: 'base',
        batchNumber: '',
        expiryDate: '',
        supplierInvoiceNo: '',
        invoiceDate: '',
        bonusQty: 0,
        newRetailPrice: 0,
        payment: 'credit',
      });
      notifySuccess('Stock received');
    },
    onError: (err: any) => notifyError(err?.message || 'Failed to save stock in entry'),
  });

  // Mutation to Update via Right Drawer
  const updateMutation = useMutation({
    mutationFn: async (data: EditFormData) => {
      const sub = data.quantity * data.unitPrice;
      const discAmt = Math.round((sub * (data.discountPercent || 0)) / 100);
      const calcTotal = Math.max(0, sub - discAmt);

      const noteDetails = [
        data.vendorName ? `Vendor: ${data.vendorName}` : null,
        data.discountPercent && data.discountPercent > 0 ? `Discount: ${data.discountPercent}% (-PKR ${discAmt.toLocaleString()})` : null,
        data.discountPercent && data.discountPercent > 0 ? `Gross: PKR ${data.unitPrice.toLocaleString()}/unit` : null,
        `Line Total: PKR ${calcTotal.toLocaleString()}`,
        stripAutoNoteParts(data.note) || null,
      ]
        .filter(Boolean)
        .join(' • ');

      const updatedDate = data.date ? new Date(data.date).toISOString() : (editingMovement?.date || new Date().toISOString());

      const prev = editingMovement;
      const postedByBackend = !!prev?.vendorId;
      const nextSupplier = data.vendorName ? vendorStorage.findVendor({ name: data.vendorName }) : undefined;

      await posApi.updateStockMovement(data.id, {
        productName: data.productName,
        quantity: data.quantity,
        unitCost: netUnitCost(calcTotal, data.quantity),
        vendorName: data.vendorName || 'Supplier Purchase',
        reason: data.vendorName || 'Supplier Purchase',
        date: updatedDate,
        note: noteDetails,
        ...(postedByBackend ? { vendorId: nextSupplier?.id ?? null } : {}),
      });
      if (postedByBackend) {
        void vendorStorage.syncWithServer();
        return;
      }

      // Older receipt (payable posted by this screen): adjust the vendor ledger here as before
      const prevVendor = prev ? vendorStorage.findVendor({ name: prev.vendorName || prev.reason }) : undefined;
      const nextVendor = data.vendorName ? vendorStorage.findVendor({ name: data.vendorName }) : undefined;
      const prevTotal = prev ? getMovementLineTotal(prev) : 0;

      if (prevVendor && nextVendor && prevVendor.id === nextVendor.id) {
        const diff = calcTotal - prevTotal;
        if (diff !== 0) {
          vendorStorage.recordTransaction(
            nextVendor.id,
            'ADJUSTMENT',
            diff,
            `Stock In edited: ${data.productName} (${prevTotal.toLocaleString()} → ${calcTotal.toLocaleString()})`
          );
        }
      } else {
        if (prevVendor && prevTotal > 0) {
          vendorStorage.recordTransaction(
            prevVendor.id,
            'ADJUSTMENT',
            -prevTotal,
            `Stock In moved to another vendor: ${prev?.productName || data.productName}`
          );
        }
        if (nextVendor && calcTotal > 0) {
          vendorStorage.recordTransaction(
            nextVendor.id,
            'BILL',
            calcTotal,
            `Stock In: ${data.productName} × ${data.quantity}`,
            'credit'
          );
        }
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['inventory-dashboard'] });
      setIsDrawerOpen(false);
      setEditingMovement(null);
    },
    onError: (err: any) => notifyError(err?.message || 'Failed to update stock in entry'),
  });

  // Mutation to Delete Stock In Entry
  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const target = movements.find((m) => m.id === id);
      await posApi.reverseStockMovement(id);

      // Reverse the purchase on the vendor ledger. The backend does it for receipts it posted.
      if (target?.vendorId) {
        void vendorStorage.syncWithServer();
      } else if (target) {
        const matched = vendorStorage.findVendor({ name: target.vendorName || target.reason });
        const lineCost = getMovementLineTotal(target);
        if (matched && lineCost > 0) {
          vendorStorage.recordTransaction(
            matched.id,
            'ADJUSTMENT',
            -lineCost,
            `Stock In reversed: ${target.productName} × ${target.quantity}`
          );
        }
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['inventory-dashboard'] });
      setSelectedIds([]);
    },
    onError: (err: any) => notifyError(err?.message || 'Failed to reverse stock in entry'),
  });

  // Medicines are tracked batch by batch: FEFO picking, expiry alerts and recalls need both
  const needsBatch = (data: StockInFormData) =>
    (data.module || activeModule) === 'minimart' &&
    (businessProfiles.includes('pharmacy') || detectCategoryProfile(selectedProduct?.category || '') === 'pharmacy');

  const onSave = (data: StockInFormData) => {
    if (!(Number(data.unitPrice) > 0)) {
      notifyWarning('Enter the purchase cost per unit from the supplier bill.');
      return;
    }
    if (needsBatch(data)) {
      if (!data.batchNumber?.trim() || !data.expiryDate) {
        notifyWarning('Batch number and expiry date are required for medicines.');
        return;
      }
    }
    if (data.expiryDate) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (new Date(`${data.expiryDate}T00:00:00`).getTime() < today.getTime()) {
        notifyWarning('This batch has already expired. Expired stock should not be received.');
        return;
      }
    }
    saveMutation.mutate(data);
  };

  const onUpdate = (data: EditFormData) => {
    updateMutation.mutate(data);
  };

  // Open Edit Drawer
  const handleOpenEdit = (mov: StockMovement) => {
    setEditingMovement(mov);
    // Parse discount percent from note if present
    let parsedDiscount = 0;
    if (mov.note) {
      const match = mov.note.match(/Discount:\s*(\d+)%/i);
      if (match && match[1]) parsedDiscount = Number(match[1]);
    }

    const resolvedVendor = getResolvedVendorName(mov);
    const resolvedDateObj = getResolvedDate(mov);
    const pad = (n: number) => String(n).padStart(2, '0');
    const localDateTimeStr = `${resolvedDateObj.getFullYear()}-${pad(resolvedDateObj.getMonth() + 1)}-${pad(resolvedDateObj.getDate())}T${pad(resolvedDateObj.getHours())}:${pad(resolvedDateObj.getMinutes())}`;

    editForm.reset({
      id: mov.id,
      productName: mov.productName,
      vendorName: resolvedVendor === 'Direct Supplier / Purchase' ? '' : resolvedVendor,
      quantity: mov.quantity,
      unitPrice: parsedDiscount > 0 ? getMovementGrossUnitPrice(mov) : mov.unitCost || 0,
      discountPercent: parsedDiscount,
      note: stripAutoNoteParts(mov.note),
      date: localDateTimeStr,
    });
    setIsDrawerOpen(true);
  };

  // Open Print Modal
  const handleOpenPrint = (mov: StockMovement) => {
    const linkedBill = mov.referenceInvoice ? purchaseBillsMap.get(mov.referenceInvoice.trim().toLowerCase()) : undefined;
    if (linkedBill) {
      if (!printGrn(linkedBill)) notifyWarning('Allow pop-ups to print the GRN.');
      return;
    }
    setPrintingMovement(mov);
    setIsPrintModalOpen(true);
  };

  // Current Vendor & Invoice calculations for printing
  const resolvedPrintVendorName = printingMovement ? getResolvedVendorName(printingMovement) : '';
  const currentPrintVendor = printingMovement
    ? vendors.find(
        (v) =>
          v.name.toLowerCase() === resolvedPrintVendorName.toLowerCase() ||
          v.companyName?.toLowerCase() === resolvedPrintVendorName.toLowerCase()
      )
    : undefined;

  const printUnitCost = printingMovement?.unitCost || 0;
  const printQty = printingMovement?.quantity || 0;
  const printGrossTotal = printUnitCost * printQty;
  const printDiscountPercent = printingMovement?.note?.includes('%')
    ? parseFloat(printingMovement.note.match(/(\d+(\.\d+)?)%/)?.[1] || '0')
    : 0;
  const printDiscountAmount = (printGrossTotal * printDiscountPercent) / 100;
  const printNetTotal = printGrossTotal - printDiscountAmount;
  const printVendorBalance = (currentPrintVendor ? vendorStorage.getBalance(currentPrintVendor) : 0) || printNetTotal;
  const printPrevBalance = Math.max(0, printVendorBalance - printNetTotal);
  const resolvedPrintDate = printingMovement ? getResolvedDate(printingMovement) : null;
  const printStore: any = printingMovement ? storage.getItem<any>(KEYS.storeSettings, {}) || {} : {};
  const printDocNo = printingMovement && resolvedPrintDate
    ? `PINV-${resolvedPrintDate.toISOString().slice(0, 10).replace(/-/g, '')}-${printingMovement.id.slice(-6).toUpperCase()}`
    : '';
  const printDate = resolvedPrintDate
    ? resolvedPrintDate.toLocaleDateString('en-PK', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '';
  const printTime = resolvedPrintDate
    ? resolvedPrintDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  const handlePrint = () => {
    if (!printingMovement) return;
    const store = printStore;
    const h = (v: unknown) =>
      String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const storeName = store.storeName || 'My Store';
    const vendorName = currentPrintVendor?.companyName || currentPrintVendor?.name || getResolvedVendorName(printingMovement);
    const expiryStr = printingMovement.expiryDate
      ? new Date(printingMovement.expiryDate).toLocaleDateString('en-PK', { month: 'short', year: 'numeric' })
      : '';

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8" />
        <title>Purchase Receiving Invoice - ${printDocNo}</title>
        <style>
          @page { size: A4 portrait; margin: 12mm 14mm; }
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            color: #111827;
            background: #ffffff;
            padding: 24px;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .inv-header {
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            border-bottom: 2.5px solid #E51937;
            padding-bottom: 14px;
            margin-bottom: 16px;
          }
          .brand-wrap {
            display: flex;
            align-items: center;
            gap: 12px;
          }
          .logo-badge {
            width: 40px;
            height: 40px;
            background: #E51937;
            color: #ffffff;
            border-radius: 8px;
            display: flex;
            align-items: center;
            justify-content: center;
            font-weight: 900;
            font-size: 18px;
            letter-spacing: -0.5px;
          }
          .brand-title {
            font-size: 22px;
            font-weight: 800;
            color: #111827;
            letter-spacing: -0.02em;
            line-height: 1.1;
          }
          .brand-sub {
            font-size: 10.5px;
            color: #64748b;
            text-transform: uppercase;
            letter-spacing: 0.08em;
            font-weight: 600;
            margin-top: 2px;
          }
          .inv-meta {
            text-align: right;
          }
          .inv-meta h2 {
            font-size: 17px;
            font-weight: 800;
            color: #E51937;
            text-transform: uppercase;
            letter-spacing: 0.5px;
          }
          .inv-meta p {
            font-size: 11px;
            color: #475569;
            margin-top: 3px;
          }
          .parties-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 16px;
            margin-bottom: 18px;
          }
          .party-card {
            border: 1px solid #e2e8f0;
            border-radius: 8px;
            padding: 12px 16px;
            background: #f8fafc;
          }
          .party-card .party-role {
            font-size: 10px;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: 0.08em;
            color: #E51937;
            margin-bottom: 6px;
          }
          .party-card .party-name {
            font-size: 14.5px;
            font-weight: 800;
            color: #0f172a;
            margin-bottom: 4px;
          }
          .party-card .party-detail {
            font-size: 11px;
            color: #475569;
            line-height: 1.4;
          }
          .vendor-bal-badge {
            margin-top: 8px;
            display: inline-block;
            background: #fef2f2;
            border: 1px solid #fecaca;
            border-radius: 5px;
            padding: 4px 10px;
            font-size: 11px;
            color: #991b1b;
            font-weight: 700;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-bottom: 16px;
          }
          th {
            background: #f1f5f9;
            border-top: 1px solid #cbd5e1;
            border-bottom: 2px solid #94a3b8;
            padding: 8px 12px;
            font-size: 10.5px;
            font-weight: 700;
            text-transform: uppercase;
            color: #334155;
            letter-spacing: 0.4px;
          }
          td {
            padding: 9px 12px;
            border-bottom: 1px solid #e2e8f0;
            font-size: 11.5px;
            color: #1e293b;
          }
          .calc-row {
            display: flex;
            justify-content: flex-end;
            margin-bottom: 20px;
          }
          .calc-box {
            width: 320px;
            border: 1px solid #e2e8f0;
            border-radius: 8px;
            background: #f8fafc;
            padding: 12px 16px;
          }
          .calc-line {
            display: flex;
            justify-content: space-between;
            font-size: 11.5px;
            color: #475569;
            margin-bottom: 6px;
          }
          .calc-line.total {
            border-top: 1.5px solid #0f172a;
            border-bottom: 1.5px solid #0f172a;
            padding: 6px 0;
            margin: 6px 0;
            font-size: 13px;
            font-weight: 800;
            color: #0f172a;
          }
          .calc-line.vendor-net {
            background: #fef2f2;
            border: 1px solid #fecaca;
            border-radius: 6px;
            padding: 6px 8px;
            margin-top: 8px;
            font-size: 12px;
            font-weight: 800;
            color: #991b1b;
          }
          .footer-sign {
            display: flex;
            justify-content: space-between;
            align-items: flex-end;
            margin-top: 30px;
            padding-top: 14px;
            border-top: 1px dashed #cbd5e1;
            page-break-inside: avoid;
          }
          .sign-block {
            text-align: center;
            width: 170px;
          }
          .sign-line {
            border-top: 1px solid #475569;
            margin-bottom: 4px;
          }
          .sign-title {
            font-size: 10px;
            font-weight: 600;
            color: #475569;
            text-transform: uppercase;
          }
          .disclaimer {
            font-size: 9px;
            color: #94a3b8;
            text-align: center;
            margin-top: 20px;
          }
        </style>
      </head>
      <body>
        <!-- Header -->
        <div class="inv-header">
          <div class="brand-wrap">
            ${store.receiptLogo
              ? `<img src="${store.receiptLogo}" alt="" style="max-height:52px;max-width:120px;object-fit:contain" />`
              : `<div class="logo-badge">${h(storeName.trim().slice(0, 2).toUpperCase())}</div>`}
            <div>
              <div class="brand-title">${h(storeName)}</div>
              ${store.address ? `<div class="brand-sub">${h(store.address)}</div>` : ''}
              ${store.phone ? `<div class="brand-sub">Ph: ${h(store.phone)}</div>` : ''}
              ${store.licenseNo ? `<div class="brand-sub">License No: ${h(store.licenseNo)}</div>` : ''}
            </div>
          </div>
          <div class="inv-meta">
            <h2>PURCHASE RECEIVING INVOICE</h2>
            <p><strong>Doc No:</strong> ${printDocNo}</p>
            <p><strong>Date &amp; Time:</strong> ${printDate} ${printTime}</p>
            ${printingMovement.referenceInvoice ? `<p><strong>Supplier Invoice No:</strong> ${h(printingMovement.referenceInvoice)}</p>` : ''}
          </div>
        </div>

        <!-- Parties Grid -->
        <div class="parties-grid">
          <!-- Vendor / Supplier Details -->
          <div class="party-card">
            <div class="party-role">Supplier / Vendor Details</div>
            <div class="party-name">${h(vendorName)}</div>
            ${currentPrintVendor?.contactPerson ? `<div class="party-detail"><strong>Contact:</strong> ${h(currentPrintVendor.contactPerson)}</div>` : ''}
            ${currentPrintVendor?.phone ? `<div class="party-detail"><strong>Phone:</strong> ${h(currentPrintVendor.phone)}</div>` : ''}
            ${currentPrintVendor?.address ? `<div class="party-detail"><strong>Address:</strong> ${h(currentPrintVendor.address)}</div>` : ''}
            <div class="vendor-bal-badge">
              Vendor Payable Balance: Rs. ${printVendorBalance.toLocaleString()} PKR
            </div>
          </div>

          <!-- Receiving Store / Warehouse Details -->
          <div class="party-card">
            <div class="party-role">Delivered To</div>
            <div class="party-name">${h(storeName)}</div>
            ${store.address ? `<div class="party-detail"><strong>Address:</strong> ${h(store.address)}</div>` : ''}
            ${printingMovement.createdBy ? `<div class="party-detail"><strong>Received By:</strong> ${h(printingMovement.createdBy)}</div>` : ''}
            <div style="margin-top: 8px; font-size: 10.5px; color: #15803d; font-weight: 700;">
              &#10003; Goods Verified &amp; Added to System Stock
            </div>
          </div>
        </div>

        <!-- Itemized Table -->
        <table>
          <thead>
            <tr>
              <th style="width: 35px; text-align: center;">#</th>
              <th style="text-align: left;">Item Description</th>
              <th style="width: 90px; text-align: left;">Batch</th>
              <th style="width: 70px; text-align: left;">Expiry</th>
              <th style="width: 100px; text-align: right;">Unit Rate (PKR)</th>
              <th style="width: 80px; text-align: center;">Quantity</th>
              <th style="width: 80px; text-align: right;">Discount</th>
              <th style="width: 110px; text-align: right;">Line Total (PKR)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style="text-align: center; color: #64748b;">1</td>
              <td>
                <div style="font-weight: 700; color: #0f172a;">${h(printingMovement.productName)}</div>
                ${printingMovement.note ? `<div style="font-size: 10px; color: #64748b; margin-top: 2px;">Note: ${h(printingMovement.note)}</div>` : ''}
              </td>
              <td>${h(printingMovement.batchNumber || '—')}</td>
              <td>${h(expiryStr || '—')}</td>
              <td style="text-align: right; font-weight: 600;">${formatPKR(printUnitCost)}</td>
              <td style="text-align: center; font-weight: 800;">${printQty}</td>
              <td style="text-align: right; color: #64748b;">${printDiscountPercent > 0 ? `${printDiscountPercent}%` : '—'}</td>
              <td style="text-align: right; font-weight: 800; color: #0f172a;">${formatPKR(printNetTotal)}</td>
            </tr>
          </tbody>
        </table>

        <!-- Calculation & Vendor Balance Reconciliation Box -->
        <div class="calc-row">
          <div class="calc-box">
            <div class="calc-line">
              <span>Gross Total:</span>
              <span style="font-weight: 600;">${formatPKR(printGrossTotal)}</span>
            </div>
            ${printDiscountAmount > 0 ? `
              <div class="calc-line">
                <span>Discount (${printDiscountPercent}%):</span>
                <span style="color: #15803d;">- ${formatPKR(printDiscountAmount)}</span>
              </div>
            ` : ''}
            <div class="calc-line total">
              <span>This Invoice Total:</span>
              <span style="color: #E51937;">${formatPKR(printNetTotal)}</span>
            </div>
            <div class="calc-line" style="margin-top: 6px;">
              <span>Previous Vendor Balance:</span>
              <span>${formatPKR(printPrevBalance)}</span>
            </div>
            <div class="calc-line">
              <span>This Bill Added:</span>
              <span style="color: #15803d;">+ ${formatPKR(printNetTotal)}</span>
            </div>
            <div class="calc-line vendor-net">
              <span>Total Balance Due:</span>
              <span>${formatPKR(printVendorBalance)}</span>
            </div>
          </div>
        </div>

        <!-- Formal Signatures -->
        <div class="footer-sign">
          <div class="sign-block">
            <div class="sign-line"></div>
            <div class="sign-title">Vendor / Delivery Person</div>
          </div>
          <div class="sign-block">
            <div class="sign-line"></div>
            <div class="sign-title">Received By</div>
          </div>
          <div class="sign-block">
            <div class="sign-line"></div>
            <div class="sign-title">Authorized Signature / Stamp</div>
          </div>
        </div>

        <div class="disclaimer">
          This is a computer-generated document.
        </div>

      </body>
      </html>
    `;

    void printDocument(htmlContent, `Purchase Invoice ${printDocNo}`);
  };

  const handleDelete = async (id: string) => {
    const ok = await confirmModal({
      title: 'Reverse Stock In Record',
      message: 'This posts an opposite "Reversal" entry and takes the received quantity back out of stock. The original entry stays in the ledger for audit.',
      confirmLabel: 'Reverse Entry',
      intent: 'danger',
    });
    if (ok) {
      deleteMutation.mutate(id, { onSuccess: () => notifySuccess('Stock in entry reversed.') });
    }
  };

  const handleBatchDelete = async () => {
    if (selectedIds.length === 0) return;
    const ok = await confirmModal({
      title: 'Reverse Selected Records',
      message: `Post reversal entries for ${selectedIds.length} selected stock in records? The originals stay in the ledger.`,
      confirmLabel: `Reverse ${selectedIds.length} Records`,
      intent: 'danger',
    });
    if (ok) {
      for (const id of selectedIds) {
        await deleteMutation.mutateAsync(id);
      }
      setSelectedIds([]);
      notifySuccess(`${selectedIds.length} records reversed.`);
    }
  };

  // Only Inflow Movements
  const stockInMovements = movements.filter((m) => {
    if (m.type !== 'in') return false;
    // Reversed entries and reversal entries are audit history: shown in the Stock Movement Ledger
    if (m.reversedAt || m.reversalOf) return false;
    if (activeModule === 'fastfood') {
      if (!hasOmnimart) return m.module !== 'minimart';
      return m.module === 'fastfood';
    } else {
      if (!hasFastFood) return m.module !== 'fastfood';
      return m.module === 'minimart';
    }
  });

  // Filtered List by Tab, Search Query and Category Filter
  const filteredMovements = stockInMovements.filter((m) => {

    const matchedProd = allProducts.find((p) => p.id === m.productId || p.name.toLowerCase() === m.productName.toLowerCase());
    if (tableCategoryFilter !== 'all') {
      if ((matchedProd?.category || '').toLowerCase() !== tableCategoryFilter.toLowerCase()) {
        return false;
      }
    } else if (tableMainCategoryFilter !== 'all') {
      const catName = matchedProd?.category || '';
      if (activeModule === 'fastfood') {
        const grp = detectFoodGroup(catName);
        if (grp !== tableMainCategoryFilter) {
          return false;
        }
      } else {
        const prof = detectCategoryProfile(catName);
        if (prof !== tableMainCategoryFilter) {
          return false;
        }
      }
    }

    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    const resolvedVendor = getResolvedVendorName(m).toLowerCase();
    return (
      m.productName.toLowerCase().includes(q) ||
      resolvedVendor.includes(q) ||
      (m.reason && m.reason.toLowerCase().includes(q)) ||
      (m.referenceInvoice && m.referenceInvoice.toLowerCase().includes(q)) ||
      (m.note && m.note.toLowerCase().includes(q)) ||
      (matchedProd?.category && matchedProd.category.toLowerCase().includes(q))
    );
  });

  const {
    pageItems: pagedStockIn,
    page,
    setPage,
    pageCount,
    total,
    from,
    to,
    pageSize,
    setPageSize,
  } = usePaged(filteredMovements, 25, `${searchQuery}|${tableCategoryFilter}|${tableMainCategoryFilter}`);

  const isAllSelected = filteredMovements.length > 0 && selectedIds.length === filteredMovements.length;

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredMovements.map((m) => m.id));
    }
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  if (isLoading && movements.length === 0) {
    return <TablePageSkeleton title="Stock In" hasMetrics={false} />;
  }

  return (
    <div className={styles.container}>
      {/* ── CARD 1: Record Stock In (Receiving Invoice) ── */}
      <div className={styles.card}>
        <div className={styles.scopeRow}>
          <span className={styles.cardTitle}>Record Stock In (Receiving Invoice)</span>

          <div className={styles.scopeLeft}>
            <span className={styles.scopeLabel}>
              Destination:
            </span>
            {hasFastFood && hasOmnimart ? (
              <div className={styles.scopeTabList}>
                <button
                  type="button"
                  onClick={() => {
                    setActiveModule('fastfood');
                    setSelectedMainCategory('all');
                    setSelectedCategory('all');
                    form.setValue('selectedProductId', '');
                    form.setValue('productName', '');
                  }}
                  className={mergeClasses(styles.scopeBtn, activeModule === 'fastfood' && styles.scopeBtnActive)}
                >
                  <Food24Regular className={styles.icon14Red} />
                  <span>Kitchen / Food Stock</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveModule('minimart');
                    setSelectedMainCategory('all');
                    setSelectedCategory('all');
                    form.setValue('selectedProductId', '');
                    form.setValue('productName', '');
                  }}
                  className={mergeClasses(styles.scopeBtn, activeModule === 'minimart' && styles.scopeBtnActive)}
                >
                  <ShoppingBag24Regular className={styles.icon14Blue} />
                  <span>Store / Retail Stock</span>
                </button>
              </div>
            ) : activeModule === 'fastfood' ? (
              <span className={styles.scopeSingleChip}>
                <Food24Regular className={styles.icon14Red} />
                <span>Kitchen / Food Stock</span>
              </span>
            ) : (
              <span className={styles.scopeSingleChip}>
                <ShoppingBag24Regular className={styles.icon14Blue} />
                <span>Store / Retail Stock</span>
              </span>
            )}
          </div>
        </div>

        <form onSubmit={form.handleSubmit(onSave)} className={styles.form}>
          {/* Row 1: Vendor, Main Category, Sub-Category & Product Select */}
          <div className={styles.row1}>
            <div>
              <Controller
                control={form.control}
                name="vendorName"
                render={({ field }) => (
                  <CustomSelect
                    label="SELECT VENDOR / SUPPLIER"
                    placeholder="Select Vendor / Supplier"
                    value={field.value || ''}
                    options={[
                      { value: '', label: 'Direct Supplier / Purchase' },
                      ...vendors.map((v) => ({ value: v.name, label: v.name }))
                    ]}
                    onChange={(val) => {
                      field.onChange(val);
                      const matched = vendors.find((v) => v.name === val || v.companyName === val);
                      if (matched) form.setValue('vendorId', matched.id);
                    }}
                  />
                )}
              />
            </div>

            <div>
              <CustomSelect
                label="MAIN CATEGORY"
                value={selectedMainCategory}
                options={mainCategoryOptions}
                onChange={(val) => {
                  setSelectedMainCategory(val);
                  if (val === 'all') {
                    setSelectedCategory('all');
                  } else {
                    if (activeModule === 'fastfood') {
                      const inGroup = moduleCategories.filter((c) => detectFoodGroup(c.name) === val);
                      if (!inGroup.some((c) => c.name.toLowerCase() === selectedCategory.toLowerCase())) {
                        setSelectedCategory('all');
                      }
                    } else {
                      const inGroup = moduleCategories.filter((c) => detectCategoryProfile(c.name, c.profile) === val);
                      if (!inGroup.some((c) => c.name.toLowerCase() === selectedCategory.toLowerCase())) {
                        setSelectedCategory('all');
                      }
                    }
                  }
                }}
              />
            </div>

            <div>
              <CustomSelect
                label="SUB-CATEGORY"
                placeholder="All Sub-Categories"
                value={selectedCategory}
                options={[
                  { value: 'all', label: `All ${selectedMainCategory !== 'all' ? 'In Group' : 'Categories'} (${availableCategories.length})` },
                  ...availableCategories.map((c) => ({ value: c.name, label: c.name }))
                ]}
                onChange={(val) => {
                  setSelectedCategory(val || 'all');
                  if (val && val !== 'all') {
                    const matched = moduleCategories.find((c) => c.name === val);
                    if (matched) {
                      if (activeModule === 'fastfood') {
                        const grp = detectFoodGroup(matched.name);
                        if (grp !== selectedMainCategory) {
                          setSelectedMainCategory(grp);
                        }
                      } else {
                        const prof = detectCategoryProfile(matched.name, matched.profile);
                        if (prof && prof !== 'food' && prof !== selectedMainCategory) {
                          setSelectedMainCategory(prof);
                        }
                      }
                    }
                  }
                }}
              />
            </div>

            <div>
              <Controller
                control={form.control}
                name="productName"
                render={({ field }) => (
                  <ProductAutocomplete
                    id="stockInItemSelect"
                    label="ITEM SELECT"
                    required
                    products={categoryProducts}
                    filterModule={activeModule}
                    filterCategory={selectedCategory !== 'all' ? selectedCategory : undefined}
                    filterCategories={selectedCategory === 'all' && selectedMainCategory !== 'all' ? availableCategories.map((c) => c.name) : undefined}
                    placeholder="Search by product name, SKU or barcode..."
                    value={field.value || ''}
                    onChange={(name, prod) => {
                      field.onChange(name);
                      if (prod) {
                        form.setValue('selectedProductId', prod.id);
                        if (prod.category && selectedCategory === 'all') {
                          setSelectedCategory(prod.category);
                          if (activeModule === 'fastfood') {
                            const grp = detectFoodGroup(prod.category);
                            setSelectedMainCategory(grp);
                          } else {
                            const prof = detectCategoryProfile(prod.category);
                            if (prof && prof !== 'food') {
                              setSelectedMainCategory(prof);
                            }
                          }
                        }
                        // Supplier, unit, cost, discount, batch and expiry from the last delivery
                        prefillFromLastPurchase(prod);
                      } else {
                        form.setValue('selectedProductId', '');
                      }
                    }}
                    error={form.formState.errors.productName?.message}
                  />
                )}
              />
            </div>
          </div>

          {/* Empty Category Notice Banner */}
          {selectedCategory !== 'all' && categoryProducts.length === 0 && (
            <div className={styles.emptyCategoryNotice}>
              <div className={styles.emptyCategoryNoticeLeft}>
                <Warning20Regular style={{ width: 22, height: 22, color: tokens.colorStatusWarningForeground1, flexShrink: 0 }} />
                <div>
                  <div className={styles.emptyCategoryNoticeTitle}>
                    No products found in category &quot;{selectedCategory}&quot;
                  </div>
                  <div className={styles.emptyCategoryNoticeSub}>
                    Is category mein abhi tak koi item register nahi hai. Stock In karne ke liye pehle is category mein naya product add karein:
                  </div>
                </div>
              </div>
              <Button
                appearance="primary"
                size="small"
                icon={<Add20Regular />}
                onClick={() => {
                  navigate(
                    `/catalog/new?category=${encodeURIComponent(selectedCategory)}&module=${activeModule}&returnUrl=/inventory/stock-in`
                  );
                }}
              >
                Add Product in &quot;{selectedCategory}&quot;
              </Button>
            </div>
          )}

          {/* Selected Product Live Stock & Details Card */}
          {selectedProduct && (
            <div className={styles.productDetailCard}>
              <div className={styles.productDetailHeader}>
                <div className={styles.productDetailLeft}>
                  <div className={styles.productThumb}>
                    {selectedProduct.imageUrl ? (
                      <img
                        src={selectedProduct.imageUrl}
                        alt={selectedProduct.name}
                        className={styles.productImg}
                      />
                    ) : (
                      <Box20Regular style={{ width: 24, height: 24, color: tokens.colorNeutralForeground3 }} />
                    )}
                  </div>
                  <div>
                    <div className={styles.productTitleRow}>
                      <span className={styles.productName}>
                        {selectedProduct.name}
                      </span>
                      <Badge
                        appearance="filled"
                        color={
                          (selectedProduct.openingStock ?? 0) <= 0
                            ? 'danger'
                            : (selectedProduct.openingStock ?? 0) <= lowStockLimit(selectedProduct)
                            ? 'warning'
                            : 'success'
                        }
                        size="small"
                      >
                        {(selectedProduct.openingStock ?? 0) <= 0
                          ? 'Out of Stock'
                          : (selectedProduct.openingStock ?? 0) <= lowStockLimit(selectedProduct)
                          ? 'Low Stock Alert'
                          : 'In Stock'}
                      </Badge>
                    </div>
                    <div className={styles.productMetaRow}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                        <Folder20Regular style={{ width: 14, height: 14 }} />
                        <span>{selectedProduct.category || 'General'}</span>
                      </span>
                      {selectedProduct.skuCode && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                          <Tag20Regular style={{ width: 14, height: 14 }} />
                          <span>SKU: <code className={styles.skuCode}>{selectedProduct.skuCode}</code></span>
                        </span>
                      )}
                      {selectedProduct.rackLocation && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                          <Location20Regular style={{ width: 14, height: 14 }} />
                          <span>Rack: {selectedProduct.rackLocation}</span>
                        </span>
                      )}
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                        <Ruler20Regular style={{ width: 14, height: 14 }} />
                        <span>Unit: {selectedProduct.unit || 'PCS'}</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div className={styles.productActionWrap}>
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<Dismiss20Regular />}
                    onClick={() => {
                      form.setValue('selectedProductId', '');
                      form.setValue('productName', '');
                    }}
                    title="Clear selected product"
                  >
                    Clear Selection
                  </Button>
                </div>
              </div>

              {/* 4-stat Stock & Valuation Matrix (stock in the base unit; a pack line counts its units) */}
              {(() => {
                const stockUnit = conversion?.base || selectedProduct.unit || 'PCS';
                const current = Number(selectedProduct.openingStock ?? 0);
                const adding = round3(((Number(watchedQty) || 0) + watchedBonus) * (receiveLevel ? receiveLevel.factor : 1));
                const inPacks = (qty: number) =>
                  conversion && qty > 0 ? formatPackBreakdown(qty, conversion.levels, stockUnit) : null;
                return (
              <div className={styles.productDetailGrid}>
                <div className={styles.detailStatBox}>
                  <span className={styles.detailStatLabel}>Current Inventory</span>
                  <span
                    className={mergeClasses(
                      styles.detailStatVal,
                      (selectedProduct.openingStock ?? 0) <= 0 && styles.detailStatValLow
                    )}
                  >
                    {current} {stockUnit}
                  </span>
                  {inPacks(current) && <span className={styles.detailStatSubtext}>{inPacks(current)}</span>}
                </div>

                <div className={styles.detailStatBox}>
                  <span className={styles.detailStatLabel}>Stock In Addition</span>
                  <span className={mergeClasses(styles.detailStatVal, styles.detailStatValBlue)}>
                    +{adding} {stockUnit}
                  </span>
                  {receiveLevel && (
                    <span className={styles.detailStatSubtext}>
                      {(Number(watchedQty) || 0) + watchedBonus} {receiveLevel.unit}
                    </span>
                  )}
                </div>

                <div className={styles.detailStatBox}>
                  <span className={styles.detailStatLabel}>Projected New Stock</span>
                  <span className={mergeClasses(styles.detailStatVal, styles.detailStatValGreen)}>
                    {round3(current + adding)} {stockUnit}
                  </span>
                  {inPacks(round3(current + adding)) && (
                    <span className={styles.detailStatSubtext}>{inPacks(round3(current + adding))}</span>
                  )}
                </div>

                <div className={styles.detailStatBox}>
                  <span className={styles.detailStatLabel}>Cost vs Selling</span>
                  <span className={styles.detailStatVal}>
                    PKR {(watchedPrice || (selectedProduct.costPrice || 0) * (receiveLevel?.factor || 1)).toLocaleString()}{receiveLevel ? ` / ${receiveLevel.unit}` : ''}{' '}
                    <span className={styles.detailStatSubtext}>
                      / {selectedProduct.price ? `Sale: PKR ${selectedProduct.price.toLocaleString()}` : ''}
                    </span>
                  </span>
                </div>
              </div>
                );
              })()}

              {/* Portion Sizes / Variants details & Stock In allocation */}
              {selectedProduct.variants && selectedProduct.variants.length > 0 && (
                <div className={styles.variantsWrap}>
                  <div className={styles.variantsHeaderRow}>
                    <div className={styles.variantsTitle}>
                      <span>Portion Sizes / Variants Stock In Allocation ({selectedProduct.variants.length} Sizes)</span>
                    </div>
                    <div className={styles.variantHeaderActions}>
                      <button
                        type="button"
                        className={styles.variantActionBtn}
                        onClick={handleDistributeEvenly}
                        title="Distribute current total QTY evenly across all sizes"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                      >
                        <Flash20Regular style={{ width: 14, height: 14 }} />
                        Distribute Total Evenly
                      </button>
                      <button
                        type="button"
                        className={styles.variantActionBtnSubtle}
                        onClick={handleResetVariantQuantities}
                        title="Reset all size addition quantities to 0"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                      >
                        <ArrowSync20Regular style={{ width: 14, height: 14 }} />
                        Reset Sizes
                      </button>
                    </div>
                  </div>

                  <div className={styles.variantsList}>
                    {selectedProduct.variants.map((v) => {
                      const currentStock = v.stock ?? 0;
                      const added = variantStockInQty[v.id] || 0;
                      const projected = currentStock + added;
                      const effectivePrice =
                        v.price !== undefined && v.price > 0
                          ? v.price
                          : selectedProduct.price + (v.priceDelta || 0);

                      return (
                        <div
                          key={v.id}
                          className={mergeClasses(
                            styles.variantCard,
                            added > 0 && styles.variantCardActive
                          )}
                        >
                          <div className={styles.variantCardTop}>
                            <span className={styles.variantLabelBadge}>{v.label}</span>
                            {v.skuCode && (
                              <span className={styles.variantSkuBadge}>
                                {v.skuCode}
                              </span>
                            )}
                          </div>

                          <div className={styles.variantCardMeta}>
                            <div className={styles.variantMetaItem}>
                              <span>Stock:</span>
                              <strong className={currentStock <= 0 ? styles.stockValZero : styles.stockValNormal}>
                                {currentStock}
                              </strong>
                            </div>
                            <div className={styles.variantMetaItem}>
                              <span>Price:</span>
                              <strong>Rs. {effectivePrice.toLocaleString()}</strong>
                            </div>
                          </div>

                          <div className={styles.variantInputRow}>
                            <span className={styles.variantInputPlus}>+</span>
                            <input
                              type="number"
                              min="0"
                              className={styles.variantNumberInput}
                              placeholder="0"
                              value={variantStockInQty[v.id] !== undefined && variantStockInQty[v.id] > 0 ? variantStockInQty[v.id] : ''}
                              onChange={(e) => {
                                const val = e.target.value === '' ? 0 : Math.max(0, parseInt(e.target.value, 10) || 0);
                                handleVariantQtyChange(v.id, val);
                              }}
                            />
                            <span className={styles.variantUnitBadge}>{selectedProduct.unit || 'PAIR'}</span>
                          </div>

                          {added > 0 && (
                            <div className={styles.variantProjected}>
                              New: {projected} {selectedProduct.unit || 'PAIR'}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Row 2: QTY, Unit Price, Discount (%), Line Total, Save Button */}
          {/* ── Quantity & cost ── */}
          <div className={styles.sectionLabel}>Quantity &amp; cost</div>
          <div className={styles.fieldGrid}>
            <Controller
              control={form.control}
              name="quantity"
              render={({ field }) => (
                <CustomInput
                  label={receiveLevel ? `Qty (${receiveLevel.unit})` : 'Qty'}
                  required
                  type="number"
                  step="any"
                  placeholder="1"
                  value={field.value !== undefined ? String(field.value) : ''}
                  onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                  error={form.formState.errors.quantity?.message}
                />
              )}
            />
            <Controller
              control={form.control}
              name="bonusQty"
              render={({ field }) => (
                <CustomInput
                  label="Bonus / free qty"
                  type="number"
                  placeholder="e.g. 1 for 10 + 1"
                  value={field.value ? String(field.value) : ''}
                  onChange={(e) => field.onChange(e.target.value === '' ? 0 : Number(e.target.value))}
                />
              )}
            />
            <Controller
              control={form.control}
              name="unitPrice"
              render={({ field }) => {
                // Shown per the unit being received (e.g. per Carton when receiving cartons)
                const factor = receiveLevel?.factor || 1;
                const lastMov = selectedProduct ? lastPurchaseOf(selectedProduct.id) : null;
                const lastCost = lastMov ? Number(lastMov.unitCost) : null;
                const avgCost = Number(selectedProduct?.costPrice) || 0;
                const money = (n: number) => `PKR ${(Math.round(n * factor * 100) / 100).toLocaleString()}`;
                return (
                  <div>
                    <CustomInput
                      label={receiveLevel ? `Cost / ${receiveLevel.unit} (PKR)` : 'Cost per unit (PKR)'}
                      required
                      type="number"
                      step="any"
                      placeholder="0"
                      value={field.value !== undefined ? String(field.value) : ''}
                      onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                    />
                    {selectedProduct && (lastCost !== null || avgCost > 0) && (
                      <span style={{ display: 'block', marginTop: 4, fontSize: 12, color: tokens.colorNeutralForeground3 }}>
                        {lastCost !== null ? `Last purchase ${money(lastCost)}` : `Item cost ${money(avgCost)}`}
                      </span>
                    )}
                  </div>
                );
              }}
            />
            <Controller
              control={form.control}
              name="discountPercent"
              render={({ field }) => (
                <CustomInput
                  label="Discount"
                  type="number"
                  placeholder="0"
                  min={0}
                  max={100}
                  value={field.value !== undefined ? String(field.value) : ''}
                  onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                  rightElement={<span className={styles.percentSuffix}>%</span>}
                />
              )}
            />
          </div>

          {/* ── Batch & selling price ── */}
          <div className={styles.sectionLabel}>Batch &amp; selling price</div>
          <div className={styles.fieldGrid}>
            {conversion && (
              <div>
                <Controller
                  control={form.control}
                  name="receiveUnit"
                  render={({ field }) => (
                    <CustomSelect
                      label="Receive in"
                      value={field.value || 'base'}
                      options={[
                        { value: 'base', label: `${conversion.base} (stock unit)` },
                        ...conversion.levels
                          .slice()
                          .reverse()
                          .map((l) => ({ value: l.key, label: `${l.unit} (1 = ${l.factor} ${conversion.base})` })),
                      ]}
                      onChange={(val) => changeReceiveUnit(val || 'base')}
                    />
                  )}
                />
                {receiveLevel && (
                  <span className={styles.fieldHint}>
                    = {round3(((watchedQty || 0) + watchedBonus) * receiveLevel.factor)} {conversion.base} into stock
                  </span>
                )}
              </div>
            )}
            <Controller
              control={form.control}
              name="batchNumber"
              render={({ field }) => (
                <CustomInput
                  label={needsBatch(form.getValues()) ? 'Batch no' : 'Batch no (optional)'}
                  required={needsBatch(form.getValues())}
                  placeholder="e.g. B-2026-11"
                  value={field.value || ''}
                  onChange={field.onChange}
                />
              )}
            />
            <Controller
              control={form.control}
              name="expiryDate"
              render={({ field }) => (
                <CustomDateField
                  label={needsBatch(form.getValues()) ? 'Expiry date' : 'Expiry date (optional)'}
                  required={needsBatch(form.getValues())}
                  value={field.value || ''}
                  onChange={field.onChange}
                  min={new Date().toISOString().slice(0, 10)}
                />
              )}
            />
            <Controller
              control={form.control}
              name="newRetailPrice"
              render={({ field }) => (
                <CustomInput
                  label="Sale price (PKR)"
                  type="number"
                  placeholder="Selling price per unit"
                  value={field.value ? String(field.value) : ''}
                  onChange={(e) => field.onChange(e.target.value === '' ? 0 : Number(e.target.value))}
                />
              )}
            />
          </div>

          {/* ── Supplier invoice & payment ── */}
          <div className={styles.sectionLabel}>Supplier invoice &amp; payment</div>
          <div className={styles.fieldGrid}>
            <Controller
              control={form.control}
              name="supplierInvoiceNo"
              render={({ field }) => (
                <CustomInput label="Supplier invoice no" placeholder="From the supplier's bill" value={field.value || ''} onChange={field.onChange} />
              )}
            />
            <Controller
              control={form.control}
              name="invoiceDate"
              render={({ field }) => (
                <CustomDateField label="Invoice date" value={field.value || ''} onChange={field.onChange} max={new Date().toISOString().slice(0, 10)} />
              )}
            />
            <Controller
              control={form.control}
              name="payment"
              render={({ field }) => (
                <CustomSelect
                  label="Payment"
                  value={field.value || 'credit'}
                  options={[
                    { value: 'credit', label: 'On credit (supplier balance)' },
                    { value: 'cash', label: 'Paid in cash now (from drawer)' },
                  ]}
                  onChange={(val) => field.onChange(val || 'credit')}
                />
              )}
            />
          </div>

          {/* ── Summary & save ── */}
          {(() => {
            const factor = receiveLevel ? receiveLevel.factor : 1;
            const units = (watchedQty + watchedBonus) * factor;
            const costPerUnit = units > 0 && lineTotal > 0 ? Math.round((lineTotal / units) * 100) / 100 : 0;
            const sale = watchedNewPrice > 0 ? watchedNewPrice : Number(selectedProduct?.price || 0);
            const margin = costPerUnit > 0 && sale > 0 ? Math.round(((sale - costPerUnit) / sale) * 1000) / 10 : null;
            const unitName = conversion?.base || selectedProduct?.unit || 'unit';
            return (
              <div className={styles.summaryBar}>
                <div className={styles.summaryItems}>
                  <div className={styles.summaryItem}>
                    <span className={styles.summaryLabel}>Line total</span>
                    <span className={styles.summaryValueStrong}>
                      Rs. {lineTotal.toLocaleString()}
                      {discountAmount > 0 && <span className={styles.discountPill}>(-{discountAmount.toLocaleString()})</span>}
                    </span>
                  </div>
                  <div className={styles.summaryItem}>
                    <span className={styles.summaryLabel}>Units into stock</span>
                    <span className={styles.summaryValue}>
                      {round3(units).toLocaleString()} {unitName}
                      {watchedBonus > 0 ? ` (incl. ${watchedBonus} free)` : ''}
                    </span>
                  </div>
                  <div className={styles.summaryItem}>
                    <span className={styles.summaryLabel}>Cost per {unitName}</span>
                    <span className={styles.summaryValue}>{costPerUnit > 0 ? `Rs. ${costPerUnit.toLocaleString()}` : '—'}</span>
                  </div>
                  <div className={styles.summaryItem}>
                    <span className={styles.summaryLabel}>Margin</span>
                    {margin === null ? (
                      <span className={styles.summaryValue}>—</span>
                    ) : (
                      <Badge appearance="tint" color={margin <= 0 ? 'danger' : margin < 10 ? 'warning' : 'success'}>
                        {margin <= 0 ? 'No margin' : `${margin}%`}
                      </Badge>
                    )}
                  </div>
                </div>
                <Button appearance="primary" type="submit" disabled={saveMutation.isPending} className={styles.saveBtn} icon={<Add20Regular />}>
                  {saveMutation.isPending ? 'Saving…' : 'Save stock in'}
                </Button>
              </div>
            );
          })()}
        </form>
      </div>

      {/* ── CARD 2: Stock In (Receiving Logs) ── */}
      <div className={styles.card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, paddingBottom: '10px' }}>
          <span className={styles.cardTitle}>Stock In (Receiving Logs)</span>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px', borderRadius: '8px', backgroundColor: tokens.colorNeutralBackground3, border: `1px solid ${tokens.colorNeutralStroke2}`, fontSize: '12px', fontWeight: 600 }}>
            {activeModule === 'fastfood' ? (
              <Food24Regular style={{ width: 14, height: 14, color: tokens.colorBrandForeground1 }} />
            ) : (
              <ShoppingBag24Regular style={{ width: 14, height: 14, color: tokens.colorPaletteBlueForeground2 }} />
            )}
            <span>{activeModule === 'fastfood' ? 'Kitchen Inventory Inflows' : 'Store Inventory Inflows'}</span>
            <span style={{ fontSize: '10px', padding: '1px 6px', borderRadius: '8px', backgroundColor: tokens.colorNeutralBackground1, fontWeight: 600 }}>
              {stockInMovements.length}
            </span>
          </div>
        </div>

        <div className={styles.filterBar}>
          <div className={styles.searchWrap}>
            <CustomInput
              label="Search Stock In Logs"
              placeholder="Search by product, category, reason, note..."
              icon={<Search20Regular />}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onClear={searchQuery ? () => setSearchQuery('') : undefined}
            />
          </div>

          <div style={{ minWidth: '170px' }}>
            <CustomSelect
              label="MAIN CATEGORY"
              value={tableMainCategoryFilter}
              options={mainCategoryOptions}
              onChange={(val) => {
                setTableMainCategoryFilter(val || 'all');
                if (val === 'all') {
                  setTableCategoryFilter('all');
                } else {
                  if (activeModule === 'fastfood') {
                    const inGroup = moduleCategories.filter((c) => detectFoodGroup(c.name) === val);
                    if (!inGroup.some((c) => c.name.toLowerCase() === tableCategoryFilter.toLowerCase())) {
                      setTableCategoryFilter('all');
                    }
                  } else {
                    const inGroup = moduleCategories.filter((c) => detectCategoryProfile(c.name, c.profile) === val);
                    if (!inGroup.some((c) => c.name.toLowerCase() === tableCategoryFilter.toLowerCase())) {
                      setTableCategoryFilter('all');
                    }
                  }
                }
              }}
            />
          </div>

          <div style={{ minWidth: '170px' }}>
            <CustomSelect
              label="SUB-CATEGORY"
              value={tableCategoryFilter}
              options={[
                { value: 'all', label: `All ${tableMainCategoryFilter !== 'all' ? 'In Group' : 'Categories'}` },
                ...(tableMainCategoryFilter === 'all'
                  ? moduleCategories
                  : activeModule === 'fastfood'
                    ? moduleCategories.filter((c) => detectFoodGroup(c.name) === tableMainCategoryFilter)
                    : moduleCategories.filter((c) => detectCategoryProfile(c.name, c.profile) === tableMainCategoryFilter)
                ).map((c) => ({ value: c.name, label: c.name })),
              ]}
              onChange={(val) => {
                setTableCategoryFilter(val || 'all');
                if (val && val !== 'all') {
                  const matched = moduleCategories.find((c) => c.name === val);
                  if (matched) {
                    if (activeModule === 'fastfood') {
                      const grp = detectFoodGroup(matched.name);
                      if (grp !== tableMainCategoryFilter) {
                        setTableMainCategoryFilter(grp);
                      }
                    } else {
                      const prof = detectCategoryProfile(matched.name, matched.profile);
                      if (prof && prof !== 'food' && prof !== tableMainCategoryFilter) {
                        setTableMainCategoryFilter(prof);
                      }
                    }
                  }
                }
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {canAdjust && selectedIds.length > 0 && (
              <Button
                appearance="primary"
                size="small"
                icon={<Delete20Regular />}
                onClick={handleBatchDelete}
                style={{ backgroundColor: '#D13438', color: '#FFFFFF', fontWeight: 600 }}
              >
                Reverse Selected ({selectedIds.length})
              </Button>
            )}
            <Caption1 className={styles.countCaption}>
              Showing {from}–{to} of {total} Stock In Records
            </Caption1>
          </div>
        </div>

        {/* Table with Checkbox, Item, Qty, Unit Price, Line Total, Vendor, Date, and Actions */}
        <div className={styles.tableWrapper}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th className={mergeClasses(styles.th, styles.thCheckbox)}>
                  <Checkbox checked={isAllSelected} onChange={toggleSelectAll} />
                </th>
                <th className={styles.th}>ITEM SELECT</th>
                <th className={mergeClasses(styles.th, styles.thCenter)}>QTY</th>
                <th className={mergeClasses(styles.th, styles.thRight)}>UNIT PRICE</th>
                <th className={mergeClasses(styles.th, styles.thRight)}>LINE TOTAL</th>
                <th className={styles.th}>VENDOR / SUPPLIER</th>
                <th className={styles.th}>DATE &amp; TIME</th>
                <th className={mergeClasses(styles.th, styles.thActions)}>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {filteredMovements.length === 0 ? (
                <tr>
                  <td colSpan={8} className={styles.emptyTd}>
                    No Stock In shipment records found.
                  </td>
                </tr>
              ) : (
                pagedStockIn.map((mov) => {
                  const isChecked = selectedIds.includes(mov.id);
                  const resolvedVendor = getResolvedVendorName(mov);
                  const resolvedDt = getResolvedDate(mov);
                  const totalLine = (mov.unitCost || 0) * (mov.quantity || 0);
                  const matchedProd = allProducts.find(
                    (p) => p.id === mov.productId || p.name.toLowerCase() === mov.productName.toLowerCase()
                  );

                  return (
                    <tr key={mov.id} className={styles.tableRow}>
                      <td className={mergeClasses(styles.td, styles.tdCenter)}>
                        <Checkbox checked={isChecked} onChange={() => toggleSelectRow(mov.id)} />
                      </td>
                      <td className={styles.td}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          <span className={styles.logProdName}>
                            {mov.productName}
                          </span>
                          <span className={styles.categoryBadge}>
                            <Folder20Regular style={{ width: 12, height: 12, color: tokens.colorPaletteBlueForeground2 }} />
                            <span>{matchedProd?.category || 'General'}</span>
                          </span>
                        </div>
                      </td>
                      <td className={mergeClasses(styles.td, styles.tdCenter)}>
                        <Badge appearance="tint" color="success" className={styles.badgeBold}>
                          +{mov.quantity}
                        </Badge>
                      </td>
                      <td className={mergeClasses(styles.td, styles.tdRight)}>
                        {mov.unitCost !== null && mov.unitCost !== undefined ? formatPKR(mov.unitCost) : '—'}
                      </td>
                      <td className={mergeClasses(styles.td, styles.tdRightGreen)}>
                        {totalLine > 0 ? formatPKR(totalLine) : '—'}
                      </td>
                      <td className={styles.td}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span className={styles.reasonText} style={{ fontWeight: 600, color: tokens.colorNeutralForeground1 }}>
                            {resolvedVendor}
                          </span>
                          {mov.referenceInvoice && !/Line Total|Vendor:|Discount:|Received:/i.test(mov.referenceInvoice) && (
                            <span style={{ fontSize: '11px', color: tokens.colorNeutralForeground3, display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                              <Receipt20Regular style={{ width: 12, height: 12, color: tokens.colorNeutralForeground4 }} />
                              <span>
                                {mov.referenceInvoice.startsWith('Inv #') || mov.referenceInvoice.startsWith('PB-')
                                  ? mov.referenceInvoice
                                  : mov.referenceInvoice.includes(' • ')
                                    ? mov.referenceInvoice.split(' • ')[0]
                                    : `Inv #${mov.referenceInvoice}`}
                              </span>
                            </span>
                          )}
                        </div>
                      </td>
                      <td className={styles.td}>
                        <span className={styles.dateTimeText} style={{ fontWeight: 500 }}>
                          {resolvedDt.toLocaleDateString()} at {resolvedDt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </td>
                      <td className={mergeClasses(styles.td, styles.tdCenter)}>
                        {/* ── ACTION ICONS: Print, Edit (Right Drawer), Delete ── */}
                        <div className={styles.actionGroup}>
                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<Print20Regular className={styles.iconPrint} />}
                            onClick={() => handleOpenPrint(mov)}
                            className={styles.actionBtnPrint}
                            title="Print Receiving Slip"
                            aria-label="Print Receiving Slip"
                          />

                          {canAdjust && (
                            <>
                              <Button
                                appearance="subtle"
                                size="small"
                                icon={<Edit20Regular className={styles.iconEdit} />}
                                onClick={() => handleOpenEdit(mov)}
                                className={styles.actionBtnEdit}
                                title="Edit Invoice (Right Drawer)"
                                aria-label="Edit Invoice (Right Drawer)"
                              />

                              <Button
                                appearance="subtle"
                                size="small"
                                icon={<Delete20Regular className={styles.iconDelete} />}
                                onClick={() => handleDelete(mov.id)}
                                className={styles.actionBtnDelete}
                                title="Reverse Entry"
                                aria-label="Reverse Entry"
                              />
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div style={{ padding: '4px 12px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1 }}>
          <Pager
            page={page}
            pageCount={pageCount}
            setPage={setPage}
            total={total}
            from={from}
            to={to}
            pageSize={pageSize}
            onPageSizeChange={setPageSize}
            noun="records"
          />
        </div>
      </div>

      {/* ── RIGHT-SIDE SLIDE-OVER DRAWER (Edit Stock In) ── */}
      {isDrawerOpen && (
        <div className={styles.drawerOverlay} onClick={() => setIsDrawerOpen(false)}>
          <div className={styles.drawerPanel} onClick={(e) => e.stopPropagation()}>
            {/* Drawer Header */}
            <div className={styles.drawerHeader}>
              <div className={styles.drawerHeaderLeft}>
                <span className={styles.drawerHeaderBadge}>
                  <Edit20Regular />
                </span>
                <div>
                  <Subtitle2 className={styles.drawerHeaderTitle}>
                    Edit Stock In Invoice
                  </Subtitle2>
                  <Caption1 className={styles.drawerHeaderSub}>
                    Record #{editingMovement?.id.slice(-6).toUpperCase()}
                  </Caption1>
                </div>
              </div>

              <Button
                appearance="subtle"
                icon={<Dismiss20Regular />}
                onClick={() => setIsDrawerOpen(false)}
                className={styles.iconBtn28}
              />
            </div>

            {/* Drawer Form Body */}
            <form id="editDrawerForm" onSubmit={editForm.handleSubmit(onUpdate)} className={styles.drawerBody}>
              {/* Product Name */}
              <div>
                <Controller
                  control={editForm.control}
                  name="productName"
                  render={({ field }) => (
                    <CustomInput
                      label="Item / Product Name"
                      required
                      placeholder="Product name"
                      value={field.value}
                      onChange={field.onChange}
                    />
                  )}
                />
              </div>

              {/* Vendor / Supplier */}
              <div>
                <Controller
                  control={editForm.control}
                  name="vendorName"
                  render={({ field }) => (
                    <CustomSelect
                      label="Vendor / Supplier"
                      value={field.value || ''}
                      placeholder="Direct Supplier / Purchase"
                      options={[
                        { value: '', label: 'Direct Supplier / Purchase' },
                        ...vendors.map((v) => ({ value: v.name, label: v.name }))
                      ]}
                      onChange={(val) => field.onChange(val)}
                    />
                  )}
                />
              </div>

              {/* Quantity & Unit Cost */}
              <div className={styles.grid2Col}>
                <div>
                  <Controller
                    control={editForm.control}
                    name="quantity"
                    render={({ field }) => (
                      <CustomInput
                        label="Quantity (Units)"
                        required
                        type="number"
                        step="any"
                        placeholder="1"
                        value={field.value !== undefined ? String(field.value) : ''}
                        onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                      />
                    )}
                  />
                </div>

                <div>
                  <Controller
                    control={editForm.control}
                    name="unitPrice"
                    render={({ field }) => (
                      <CustomInput
                        label="Unit Price (PKR)"
                        type="number"
                        placeholder="0"
                        value={field.value !== undefined ? String(field.value) : ''}
                        onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                      />
                    )}
                  />
                </div>
              </div>

              {/* Discount (%) */}
              <div>
                <Controller
                  control={editForm.control}
                  name="discountPercent"
                  render={({ field }) => (
                    <CustomInput
                      label="Discount (%)"
                      type="number"
                      placeholder="0"
                      min={0}
                      max={100}
                      value={field.value !== undefined ? String(field.value) : ''}
                      onChange={(e) => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))}
                      rightElement={<span className={styles.percentSuffix}>%</span>}
                    />
                  )}
                />
              </div>

              {/* Line Total Display Box */}
              <div>
                <div className={styles.lineTotalBox}>
                  <span className={styles.lineTotalValue}>Rs. {editLineTotal.toLocaleString()}</span>
                  {editDiscountAmount > 0 && (
                    <span className={styles.discountPill}>
                      (-{editDiscountAmount.toLocaleString()})
                    </span>
                  )}
                </div>
              </div>

              {/* Transaction Date & Time */}
              <div>
                <Controller
                  control={editForm.control}
                  name="date"
                  render={({ field }) => (
                    <CustomDateTimeField label="Transaction Date & Time" value={field.value || ''} onChange={field.onChange} />
                  )}
                />
              </div>

              {/* Reference Note */}
              <div>
                <Controller
                  control={editForm.control}
                  name="note"
                  render={({ field }) => (
                    <CustomInput
                      label="Note / Remarks"
                      placeholder="Batch #, invoice notes, etc."
                      value={field.value || ''}
                      onChange={field.onChange}
                    />
                  )}
                />
              </div>
            </form>

            {/* Drawer Footer */}
            <div className={styles.drawerFooter}>
              <Button
                appearance="subtle"
                type="button"
                onClick={() => setIsDrawerOpen(false)}
                className={styles.drawerCancelBtn}
              >
                Cancel
              </Button>
              <Button
                appearance="primary"
                type="submit"
                form="editDrawerForm"
                disabled={updateMutation.isPending}
                className={styles.drawerUpdateBtn}
              >
                {updateMutation.isPending ? 'Updating...' : 'Save Changes'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── PRINT RECEIVING INVOICE MODAL ── */}
      <Dialog open={isPrintModalOpen} onOpenChange={(_, d) => setIsPrintModalOpen(d.open)}>
        <DialogSurface className={styles.printDialogSurface}>
          <div className={styles.printHeader}>
            <Subtitle2 className={styles.printModalTitle}>
              Purchase Receiving Invoice
            </Subtitle2>
            <Button
              appearance="subtle"
              icon={<Dismiss20Regular />}
              onClick={() => setIsPrintModalOpen(false)}
              className={styles.iconBtn32}
            />
          </div>

          <div>
            {printingMovement && (
              <div className={styles.printSheet}>
                {/* Invoice Top Header */}
                <div className={styles.invoiceTopRow}>
                  <div className={styles.invoiceBrandWrap}>
                    {printStore.receiptLogo ? (
                      <img src={printStore.receiptLogo} alt="" style={{ maxHeight: 48, maxWidth: 110, objectFit: 'contain' }} />
                    ) : (
                      <div className={styles.logoBox}>{(printStore.storeName || 'My Store').trim().slice(0, 2).toUpperCase()}</div>
                    )}
                    <div>
                      <div className={styles.brandName}>{printStore.storeName || 'My Store'}</div>
                      {printStore.address && <div className={styles.brandSub}>{printStore.address}</div>}
                      {printStore.phone && <div className={styles.brandSub}>Ph: {printStore.phone}</div>}
                    </div>
                  </div>

                  <div className={styles.invHeaderRight}>
                    <div className={styles.invTitle}>
                      RECEIVING INVOICE
                    </div>
                    <div className={styles.invMetaText}>
                      <strong>Doc No:</strong> {printDocNo}
                    </div>
                    {printingMovement.referenceInvoice && (
                      <div className={styles.invMetaText}>
                        <strong>Supplier Inv:</strong> {printingMovement.referenceInvoice}
                      </div>
                    )}
                    <div className={styles.invMetaText}>
                      <strong>Date:</strong> {printDate} {printTime}
                    </div>
                  </div>
                </div>

                {/* Parties Information (Vendor & Store) */}
                <div className={styles.partiesGrid}>
                  {/* Vendor / Supplier Box */}
                  <div className={styles.partyCard}>
                    <div className={styles.supplierTag}>
                      Supplier / Vendor Details
                    </div>
                    <div className={styles.partyName}>
                      {currentPrintVendor?.companyName || currentPrintVendor?.name || getResolvedVendorName(printingMovement)}
                    </div>
                    <div className={styles.partyDetail}>
                      {currentPrintVendor?.contactPerson && <div><strong>Contact:</strong> {currentPrintVendor.contactPerson}</div>}
                      {currentPrintVendor?.phone && <div><strong>Phone:</strong> {currentPrintVendor.phone}</div>}
                      {currentPrintVendor?.address && <div><strong>Address:</strong> {currentPrintVendor.address}</div>}
                    </div>
                    <div className={styles.vendorBalanceTag}>
                      Vendor Balance: Rs. {printVendorBalance.toLocaleString()} PKR
                    </div>
                  </div>

                  {/* Store / Destination Box */}
                  <div className={styles.partyCard}>
                    <div className={styles.storeTag}>
                      Delivered To
                    </div>
                    <div className={styles.partyName}>
                      {printStore.storeName || 'My Store'}
                    </div>
                    <div className={styles.partyDetail}>
                      {printStore.address && <div><strong>Address:</strong> {printStore.address}</div>}
                      {printingMovement.createdBy && <div><strong>Received By:</strong> {printingMovement.createdBy}</div>}
                    </div>
                    <div className={styles.verifiedTag} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <Checkmark20Regular style={{ width: 14, height: 14 }} />
                      <span>Stock Count Verified &amp; Added</span>
                    </div>
                  </div>
                </div>

                {/* Itemized Table */}
                <table className={styles.slipTable}>
                  <thead>
                    <tr className={styles.slipTrHeader}>
                      <th className={styles.slipThNum}>#</th>
                      <th className={styles.slipThLeft}>Item Description</th>
                      <th className={styles.slipThRate}>Unit Rate</th>
                      <th className={styles.slipThQty}>Quantity</th>
                      <th className={styles.slipThDiscount}>Discount</th>
                      <th className={styles.slipThTotal}>Total (PKR)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className={styles.slipTdNum}>1</td>
                      <td className={styles.slipTdDesc}>
                        <div className={styles.slipProdTitle}>{printingMovement.productName}</div>
                        {printingMovement.note && <div className={styles.slipProdNote}>Note: {printingMovement.note}</div>}
                      </td>
                      <td className={styles.slipTdRate}>{formatPKR(printUnitCost)}</td>
                      <td className={styles.slipTdQty}>+{printQty} units</td>
                      <td className={styles.slipTdDiscount}>{printDiscountPercent > 0 ? `${printDiscountPercent}%` : '—'}</td>
                      <td className={styles.slipTdTotal}>{formatPKR(printNetTotal)}</td>
                    </tr>
                  </tbody>
                </table>

                {/* Calculation & Vendor Balance Breakdown */}
                <div className={styles.calcWrap}>
                  <div className={styles.calcCard}>
                    <div className={styles.calcRow}>
                      <span>Gross Total:</span>
                      <span className={styles.calcGrossVal}>{formatPKR(printGrossTotal)}</span>
                    </div>
                    {printDiscountAmount > 0 && (
                      <div className={styles.calcDiscountRow}>
                        <span>Discount ({printDiscountPercent}%):</span>
                        <span>- {formatPKR(printDiscountAmount)}</span>
                      </div>
                    )}
                    <div className={styles.calcInvoiceTotalRow}>
                      <span>This Invoice Total:</span>
                      <span className={styles.calcInvoiceTotalVal}>{formatPKR(printNetTotal)}</span>
                    </div>
                    <div className={styles.calcPrevRow}>
                      <span>Previous Vendor Balance:</span>
                      <span>{formatPKR(printPrevBalance)}</span>
                    </div>
                    <div className={styles.calcAddedRow}>
                      <span>This Bill Added:</span>
                      <span>+ {formatPKR(printNetTotal)}</span>
                    </div>
                    <div className={styles.balanceDueBox}>
                      <span>Total Balance Due:</span>
                      <span>{formatPKR(printVendorBalance)}</span>
                    </div>
                  </div>
                </div>

                {/* Signatures */}
                <div className={styles.signaturesRow}>
                  <div className={styles.signatureBlock}>
                    <div className={styles.signatureLine}></div>
                    <div>Vendor / Delivery Sign</div>
                  </div>
                  <div className={styles.signatureBlock}>
                    <div className={styles.signatureLine}></div>
                    <div>Storekeeper Received</div>
                  </div>
                  <div className={styles.signatureBlock}>
                    <div className={styles.signatureLine}></div>
                    <div>Authorized Seal</div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className={styles.modalActionsBar}>
            <Button
              appearance="secondary"
              onClick={() => setIsPrintModalOpen(false)}
              className={styles.modalCloseBtn}
            >
              Close
            </Button>
            <Button
              appearance="primary"
              icon={<Print20Regular className={styles.btnIcon18} />}
              onClick={handlePrint}
              className={styles.modalPrintBtn}
            >
              Print Invoice
            </Button>
          </div>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
