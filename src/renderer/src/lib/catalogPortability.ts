import type { Category, Product } from '@shared/types';
import { decodeProductVariants } from './variants';
import { parsePackUnits, type PackUnit } from '@shared/packUnits';

/** Pack levels as one CSV cell: "STRIP=10;BOX=100@450;CARTON=1000" (base units each, optional @price). */
function formatPackUnitsCell(raw: unknown): string {
  return parsePackUnits(raw)
    .map((u) => `${u.unit}=${u.qtyInBase}${u.price ? `@${u.price}` : ''}`)
    .join(';');
}

function parsePackUnitsCell(cell: string): PackUnit[] {
  if (!cell.trim()) return [];
  return parsePackUnits(
    cell.split(';').map((part) => {
      const [unit, rest = ''] = part.split('=');
      const [qty, price] = rest.split('@');
      return { unit, qtyInBase: Number(qty), price: price !== undefined ? Number(price) : undefined };
    }),
  );
}

export interface CatalogPack {
  version: 1;
  exportedAt: string;
  scope: string;
  categories: Partial<Category>[];
  products: Partial<Product>[];
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function dateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function csvEscape(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Exports products + categories as a clean Omnipos JSON Catalog Pack.
 * Ideal for transferring a full business catalog (Pharmacy, Mini Mart, Fast Food) to another Omnipos setup.
 */
export function exportCatalogToJson(
  products: Product[],
  categories: Category[],
  scopeLabel = 'all',
): void {
  const cleanProducts: Partial<Product>[] = products.map((raw) => {
    const p = decodeProductVariants(raw);
    return {
      name: p.name,
      module: p.module,
      category: p.category,
      price: Number(p.price) || 0,
      costPrice: p.costPrice ?? undefined,
      unit: p.unit || 'PCS',
      skuCode: p.skuCode || undefined,
      barcode: p.barcode || undefined,
      genericName: p.genericName || undefined,
      description: p.description || undefined,
      rackLocation: p.rackLocation || undefined,
      openingStock: p.openingStock ?? undefined,
      minThreshold: p.minThreshold ?? undefined,
      primaryUnit: p.primaryUnit || undefined,
      secondaryUnit: p.secondaryUnit || undefined,
      conversionRate: p.conversionRate ?? undefined,
      secondaryPrice: p.secondaryPrice ?? undefined,
      packUnits: parsePackUnits(p.packUnits).length ? parsePackUnits(p.packUnits) : undefined,
      pricingType: p.pricingType || undefined,
      variants: p.variants || undefined,
      prepTime: p.prepTime ?? undefined,
      isAvailable: p.isAvailable !== false,
      imageUrl: p.imageUrl || undefined,
    };
  });

  const usedCatKeys = new Set(
    cleanProducts.map((p) => `${p.module}::${String(p.category || '').trim().toLowerCase()}`),
  );
  const cleanCategories: Partial<Category>[] = categories
    .filter((c) => usedCatKeys.has(`${c.module}::${c.name.trim().toLowerCase()}`) || scopeLabel === 'all')
    .map((c) => ({
      name: c.name,
      module: c.module,
      color: c.color,
      icon: c.icon,
      displayOrder: c.displayOrder,
      profile: c.profile ?? undefined,
    }));

  const pack: CatalogPack = {
    version: 1,
    exportedAt: new Date().toISOString(),
    scope: scopeLabel,
    categories: cleanCategories,
    products: cleanProducts,
  };

  const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json;charset=utf-8' });
  triggerDownload(blob, `omnipos-catalog-${scopeLabel}-${dateStamp()}.json`);
}

const CSV_HEADERS = [
  'Name',
  'Module',
  'Category',
  'Retail Price',
  'Cost Price',
  'Unit',
  'SKU',
  'Barcode',
  'Generic / Formula',
  'Stock',
  'Min Threshold',
  'Rack Location',
  'Primary Unit',
  'Secondary Unit',
  'Conversion Rate',
  'Secondary Price',
  'Pack Units',
  'Description',
];

/**
 * Exports products to an Excel-ready UTF-8 BOM CSV file.
 */
export function exportCatalogToCsv(products: Product[], scopeLabel = 'all'): void {
  const rows = [CSV_HEADERS.map(csvEscape).join(',')];

  for (const raw of products) {
    const p = decodeProductVariants(raw);
    rows.push(
      [
        p.name,
        p.module,
        p.category,
        p.price,
        p.costPrice ?? '',
        p.unit || 'PCS',
        p.skuCode || '',
        p.barcode || '',
        p.genericName || '',
        p.openingStock ?? '',
        p.minThreshold ?? '',
        p.rackLocation || '',
        p.primaryUnit || '',
        p.secondaryUnit || '',
        p.conversionRate ?? '',
        p.secondaryPrice ?? '',
        formatPackUnitsCell(p.packUnits),
        p.description || '',
      ]
        .map(csvEscape)
        .join(','),
    );
  }

  // UTF-8 BOM ensures MS Excel displays Urdu & Unicode characters properly
  const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, `omnipos-catalog-${scopeLabel}-${dateStamp()}.csv`);
}

/**
 * Downloads a blank sample CSV template with example Pharmacy and Fast Food rows.
 */
export function downloadSampleCatalogCsv(): void {
  const rows = [
    CSV_HEADERS.map(csvEscape).join(','),
    [
      'Panadol 500mg',
      'minimart',
      'Tablets & Capsules',
      '30',
      '22',
      'STRIP',
      'PAN-500',
      '8961100123456',
      'Paracetamol',
      '0',
      '10',
      'Rack A-1',
      'BOX',
      'STRIP',
      '10',
      '30',
      'Pain & Fever Relief',
    ]
      .map(csvEscape)
      .join(','),
    [
      'Zinger Burger',
      'fastfood',
      'Burgers & Sandwiches',
      '450',
      '240',
      'PCS',
      'ZNG-01',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'Crispy fried chicken fillet burger',
    ]
      .map(csvEscape)
      .join(','),
  ];

  const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, 'omnipos-catalog-sample-template.csv');
}

/** RFC-4180 compliant CSV parser supporting quoted commas, escaped quotes, and newlines inside quotes. */
function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

const normalizeHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

function numOrUndef(v: string | undefined): number | undefined {
  if (!v || !v.trim()) return undefined;
  const n = Number(v.replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Parses an uploaded .json or .csv catalog file into normalized products & categories.
 */
export async function parseCatalogFile(file: File): Promise<{
  products: Partial<Product>[];
  categories: Partial<Category>[];
  format: 'json' | 'csv';
}> {
  const text = await file.text();
  const isJson = file.name.toLowerCase().endsWith('.json') || text.trim().startsWith('{') || text.trim().startsWith('[');

  if (isJson) {
    const parsed = JSON.parse(text);
    const rawProducts: any[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.products)
      ? parsed.products
      : [];
    const rawCategories: any[] = Array.isArray(parsed?.categories) ? parsed.categories : [];

    if (rawProducts.length === 0) {
      throw new Error('JSON file mein koi products nahi mile.');
    }

    return {
      format: 'json',
      categories: rawCategories,
      products: rawProducts.filter((p) => p && String(p.name || '').trim()),
    };
  }

  // CSV parsing
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    throw new Error('CSV file khali hai ya is mein koi data rows nahi hain.');
  }

  const headerIdx = new Map<string, number>();
  rows[0].forEach((h, i) => headerIdx.set(normalizeHeader(h), i));

  const pick = (r: string[], ...aliases: string[]): string => {
    for (const a of aliases) {
      const idx = headerIdx.get(a);
      if (idx !== undefined && r[idx] !== undefined && r[idx] !== '') return r[idx];
    }
    return '';
  };

  const products: Partial<Product>[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const name = pick(r, 'name', 'productname', 'itemname', 'title');
    if (!name) continue;

    const rawMod = pick(r, 'module', 'department', 'dept').toLowerCase();
    const module = rawMod === 'fastfood' || rawMod === 'fast food' || rawMod === 'food' ? 'fastfood' : 'minimart';
    const category = pick(r, 'category', 'cat', 'group') || 'General Items';
    const price = numOrUndef(pick(r, 'retailprice', 'price', 'saleprice', 'sellingprice')) ?? 0;
    const costPrice = numOrUndef(pick(r, 'costprice', 'cost', 'purchaseprice'));
    const unit = pick(r, 'unit', 'uom') || 'PCS';
    const skuCode = pick(r, 'sku', 'skucode', 'code') || undefined;
    const barcode = pick(r, 'barcode', 'ean', 'upc') || undefined;
    const genericName = pick(r, 'genericformula', 'genericname', 'generic', 'formula', 'salt') || undefined;
    const openingStock = numOrUndef(pick(r, 'stock', 'openingstock', 'qty', 'quantity'));
    const minThreshold = numOrUndef(pick(r, 'minthreshold', 'minstock', 'alertlimit'));
    const rackLocation = pick(r, 'racklocation', 'rack', 'shelf') || undefined;
    const primaryUnit = pick(r, 'primaryunit') || undefined;
    const secondaryUnit = pick(r, 'secondaryunit') || undefined;
    const conversionRate = numOrUndef(pick(r, 'conversionrate'));
    const secondaryPrice = numOrUndef(pick(r, 'secondaryprice'));
    const packUnits = parsePackUnitsCell(pick(r, 'packunits', 'packs', 'packsizes'));
    const description = pick(r, 'description', 'desc', 'notes') || undefined;

    products.push({
      name,
      module,
      category,
      price,
      costPrice,
      unit,
      skuCode,
      barcode,
      genericName,
      openingStock,
      minThreshold,
      rackLocation,
      primaryUnit,
      secondaryUnit,
      conversionRate,
      secondaryPrice,
      ...(packUnits.length ? { packUnits } : {}),
      description,
      isAvailable: true,
    });
  }

  if (products.length === 0) {
    throw new Error('CSV file mein koi valid product row nahi mili. Confirm karein ke "Name" column mojood hai.');
  }

  return { format: 'csv', products, categories: [] };
}
