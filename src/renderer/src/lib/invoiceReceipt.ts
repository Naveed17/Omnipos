import type { Order } from './types';
import type { StoreSettings } from '@/features/admin/AdminSettingsView';

/**
 * "Invoice" receipt design (Settings → Printer and billing → Receipt design): the pharmacy-style
 * thermal invoice — optional logo, INVOICE title, store block with PH# and license no, POS code,
 * receipt # and date, a Sr / Product / Qty / Price / Disc / Amt table, Total, Adjustment
 * (rounding) and Net Total, then the footer lines (one per line of the footer note).
 */

export interface InvoiceReceiptOptions {
  storeSettings?: Partial<StoreSettings>;
  paymentMode?: string;
  tenderedAmount?: number;
  cashierName?: string;
  billBarcodeDataUrl?: string;
  googleQrDataUrl?: string;
}

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const money = (n: number) =>
  (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const qtyStr = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** 06-Dec-2026 12:50:04 PM */
function invoiceDate(iso?: string): string {
  const d = new Date(iso || Date.now());
  const h12 = d.getHours() % 12 || 12;
  return `${pad(d.getDate())}-${MONTHS[d.getMonth()]}-${d.getFullYear()} ${pad(h12)}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

const LOGO_HEIGHT = {
  small: { '58mm': 28, '80mm': 36 },
  medium: { '58mm': 44, '80mm': 56 },
  large: { '58mm': 64, '80mm': 80 },
} as const;

/** Max logo height in px for the receipt size settings (used by the print HTML and the previews). */
export function receiptLogoHeight(s?: Partial<StoreSettings>): number {
  return LOGO_HEIGHT[s?.receiptLogoSize || 'medium'][s?.paperWidth === '58mm' ? '58mm' : '80mm'];
}

export type ReceiptLogoPosition = 'top' | 'middle' | 'left' | 'right' | 'bottom';

/** Where the logo goes and whether the store name still prints next to it. */
export function receiptLogoLayout(s?: Partial<StoreSettings>): { position: ReceiptLogoPosition | null; showName: boolean } {
  if (!s?.receiptLogo) return { position: null, showName: true };
  return { position: s.receiptLogoPosition || 'top', showName: !s.receiptLogoOnly };
}

/** The store logo image, centred ('' when none is set). */
export function receiptLogoHtml(s?: Partial<StoreSettings>, margin = '0 auto 4px'): string {
  if (!s?.receiptLogo) return '';
  return `<img src="${s.receiptLogo}" alt="" style="display:block;margin:${margin};max-width:100%;max-height:${receiptLogoHeight(s)}px;object-fit:contain" />`;
}

/**
 * The receipt's store block with the logo where Settings put it: above everything, between the
 * name and the address, beside the text (left or right), or at the bottom (see receiptLogoBottomHtml).
 * `title` (e.g. INVOICE) always stays on top; `name` is left out when the logo replaces it.
 */
export function receiptHeaderHtml(s: Partial<StoreSettings> | undefined, name: string, rest: string, title = ''): string {
  const { position, showName } = receiptLogoLayout(s);
  const nameHtml = showName ? name : '';
  switch (position) {
    case 'top':
      return `${receiptLogoHtml(s)}${title}${nameHtml}${rest}`;
    case 'middle':
      return `${title}${nameHtml}${receiptLogoHtml(s, '4px auto')}${rest}`;
    case 'left':
    case 'right':
      return `${title}<div style="display:flex;align-items:center;gap:6px;flex-direction:${position === 'left' ? 'row' : 'row-reverse'}">
        <div style="flex:0 0 auto;max-width:40%">${receiptLogoHtml(s, '0')}</div>
        <div style="flex:1;min-width:0">${nameHtml}${rest}</div>
      </div>`;
    default:
      return `${title}${nameHtml}${rest}`;
  }
}

/** The logo at the very end of the receipt when its position is "bottom". */
export function receiptLogoBottomHtml(s?: Partial<StoreSettings>): string {
  return receiptLogoLayout(s).position === 'bottom' ? `<div style="margin-top:8px">${receiptLogoHtml(s, '0 auto')}</div>` : '';
}

/** Lines of the footer note: one per line (a "|" also starts a new line). */
export function footerLines(note?: string): string[] {
  return String(note || '')
    .split(/\r?\n|\s\|\s/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** The invoice's sections, in their default order; Settings lets the user reorder and hide them. */
export const INVOICE_SECTIONS = [
  { id: 'title', label: 'INVOICE title' },
  { id: 'store', label: 'Logo, store name, address, phone, license' },
  { id: 'pos', label: 'Pos (counter code)' },
  { id: 'receiptNo', label: 'Receipt #' },
  { id: 'date', label: 'Date and time' },
  { id: 'customer', label: 'Customer name' },
  { id: 'items', label: 'Items table (Sr / Product / Qty / Price / Disc / Amt)' },
  { id: 'totals', label: 'Adjustment and Net Total' },
  { id: 'footer', label: 'Footer lines' },
  { id: 'qr', label: 'Google QR code' },
  { id: 'barcode', label: 'Bill barcode' },
] as const;

export type InvoiceSectionId = (typeof INVOICE_SECTIONS)[number]['id'];
export interface InvoiceLayoutItem {
  id: InvoiceSectionId;
  visible: boolean;
}

/** The saved layout, with any section it does not mention added (visible) where it belongs by default. */
export function resolveInvoiceLayout(saved?: InvoiceLayoutItem[]): InvoiceLayoutItem[] {
  const known = new Set<string>(INVOICE_SECTIONS.map((x) => x.id));
  const out = (saved || []).filter((x, i, arr) => known.has(x.id) && arr.findIndex((y) => y.id === x.id) === i);
  INVOICE_SECTIONS.forEach((sec, defIdx) => {
    if (out.some((x) => x.id === sec.id)) return;
    // insert after the nearest earlier default section that is already placed
    let at = 0;
    for (let k = defIdx - 1; k >= 0; k--) {
      const j = out.findIndex((x) => x.id === INVOICE_SECTIONS[k].id);
      if (j >= 0) {
        at = j + 1;
        break;
      }
    }
    out.splice(at, 0, { id: sec.id, visible: true });
  });
  return out;
}

export function generateInvoiceReceiptHtml(order: Order, options?: InvoiceReceiptOptions): string {
  const s = options?.storeSettings || {};
  const is58mm = s.paperWidth === '58mm';
  const targetWidth = s.printerPrintWidth && s.printerPrintWidth !== 'auto' ? s.printerPrintWidth : is58mm ? '48mm' : '72mm';
  const shiftRight = s.printerShiftRight || '0mm';
  const spaceTop = s.printerSpaceTop || '0mm';
  const extraBottom = s.printerExtraBottom || '0mm';

  // Lines: gross = qty x price; Disc = line discount (quotation lines) + its share of the bill discount
  const billPct = Number(order.discountPercent) || 0;
  const rows = (order.lines || []).map((l: any, i) => {
    const qty = Number(l.quantity) || 0;
    const price = Number(l.unitPrice) || 0;
    const gross = qty * price;
    const afterLine = gross * (1 - (Number(l.discountPercent) || 0) / 100);
    const net = afterLine * (1 - billPct / 100);
    const disc = gross - net;
    const unit = l.variantLabel || (l.unitLabel && l.selectedUnit === 'primary' ? l.unitLabel : '');
    const name = `${l.name || 'Item'}${unit ? ` (${unit})` : ''}`;
    return { sr: i + 1, name, qty, price, disc, amt: gross - disc };
  });
  const totalQty = rows.reduce((a, r) => a + r.qty, 0);
  const totalDisc = rows.reduce((a, r) => a + r.disc, 0);
  const totalAmt = rows.reduce((a, r) => a + r.amt, 0);
  const netTotal = typeof order.totalAmount === 'number' ? order.totalAmount : Math.round(totalAmt);
  const adjustment = netTotal - totalAmt;

  const pos = s.posCounterName || options?.cashierName || order.createdBy || '';
  const receiptNo = order.id ? order.id.replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase() : '000000';
  const customer =
    order.customerName && !/^(walk-?in|guest)/i.test(order.customerName) ? order.customerName : '';
  const tendered = options?.tenderedAmount;
  const footer = footerLines(s.footerNote);

  const rowsHtml = rows
    .map(
      (r) => `
      <tr class="line">
        <td class="sr">${r.sr}</td>
        <td class="prod">${esc(r.name)}</td>
        <td class="num">${qtyStr(r.qty)}</td>
        <td class="num">${money(r.price)}</td>
        <td class="num">${money(r.disc)}</td>
        <td class="num">${money(r.amt)}</td>
      </tr>`,
    )
    .join('');

  const sections: Record<InvoiceSectionId, string> = {
    title: '<div class="center title">INVOICE</div>',
    store: `<div class="center">${receiptHeaderHtml(
      s,
      `<div class="store">${esc(s.storeName || 'Omnipos Store')}</div>${s.storeNameUrdu ? `<div class="store-ur">${esc(s.storeNameUrdu)}</div>` : ''}`,
      `${s.address ? `<div class="sub">${esc(s.address)}</div>` : ''}${s.phone ? `<div class="sub">PH# ${esc(s.phone)}</div>` : ''}${s.licenseNo ? `<div class="sub">License No ${esc(s.licenseNo)}</div>` : ''}`,
    )}</div>`,
    pos: pos ? `<div class="meta-line">Pos: ${esc(pos)}</div>` : '',
    receiptNo: `<div class="meta-line">Receipt # ${esc(receiptNo)}</div>`,
    date: `<div class="meta-line">Date: ${invoiceDate(order.createdAt)}</div>`,
    customer: customer ? `<div class="meta-line">Customer: ${esc(customer)}</div>` : '',
    items: `<table>
    <colgroup><col class="c-sr" /><col /><col class="c-qty" /><col class="c-price" /><col class="c-disc" /><col class="c-amt" /></colgroup>
    <thead>
      <tr><th class="sr">Sr.</th><th class="prod">Product</th><th>Qty</th><th>Price</th><th>Disc</th><th>Amt</th></tr>
    </thead>
    <tbody>
      ${rowsHtml}
      <tr class="total">
        <td></td>
        <td class="num">Total</td>
        <td class="num">${qtyStr(totalQty)}</td>
        <td></td>
        <td class="num">${money(totalDisc)}</td>
        <td class="num">${money(totalAmt)}</td>
      </tr>
    </tbody>
  </table>`,
    totals: `<div class="sums">
    ${Math.abs(adjustment) >= 0.005 ? `<div class="sum"><span>Adjustment</span><span>${adjustment > 0 ? '' : '-'}${money(Math.abs(adjustment))}</span></div>` : ''}
    <div class="sum net"><span>Net Total:</span><span>${money(netTotal)}</span></div>
    ${
      tendered !== undefined && tendered >= netTotal
        ? `<div class="sum"><span>Cash received</span><span>${money(tendered)}</span></div>
    <div class="sum"><span>Change</span><span>${money(tendered - netTotal)}</span></div>`
        : ''
    }
  </div>`,
    footer: `${footer.length ? `<div class="foot">${footer.map((l) => `<div>${esc(l)}</div>`).join('')}</div>` : ''}${receiptLogoBottomHtml(s)}`,
    qr:
      options?.googleQrDataUrl && s.showGoogleMapQrOnReceipt !== false
        ? `<div class="codes"><img src="${options.googleQrDataUrl}" style="width:80px;height:80px" alt="QR" /></div>`
        : '',
    barcode: options?.billBarcodeDataUrl
      ? `<div class="codes"><img src="${options.billBarcodeDataUrl}" style="max-width:90%;height:32px" alt="Bill barcode" /></div>`
      : '',
  };
  const bodyHtml = resolveInvoiceLayout(s.invoiceLayout)
    .filter((x) => x.visible && sections[x.id])
    .map((x) => `<div class="sec sec-${x.id}">${sections[x.id]}</div>`)
    .join('\n  ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Invoice ${esc(receiptNo)}</title>
  <style>
    @page { margin: 0; }
    * { box-sizing: border-box; margin: 0; padding: 0; color: #000 !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    html { background: #fff !important; }
    body {
      font-family: Arial, "Segoe UI", Tahoma, sans-serif;
      width: ${targetWidth}; max-width: ${targetWidth};
      padding-left: ${shiftRight}; padding-top: ${spaceTop}; padding-bottom: ${extraBottom};
      background: #fff !important; font-size: ${is58mm ? '10px' : '11px'}; line-height: 1.3; overflow: hidden;
    }
    .center { text-align: center; }
    .title { font-size: ${is58mm ? '11px' : '12px'}; letter-spacing: 1px; font-weight: 600; }
    .store { font-size: ${is58mm ? '14px' : '16px'}; font-weight: 900; }
    .store-ur { font-size: 13px; font-weight: 800; font-family: 'Urdu Typesetting', Tahoma, sans-serif; }
    .sub { font-size: ${is58mm ? '9.5px' : '10.5px'}; margin-top: 1px; }
    .meta-line { font-size: ${is58mm ? '10.5px' : '12px'}; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th { font-weight: 700; text-align: right; padding: 3px 1px; border-top: 1px solid #000; border-bottom: 1px solid #000; font-size: ${is58mm ? '9.5px' : '10.5px'}; }
    th.sr, td.sr { width: ${is58mm ? '14px' : '18px'}; text-align: left; }
    th.prod, td.prod { text-align: left; }
    td { padding: 3px 1px; vertical-align: top; font-size: ${is58mm ? '9.5px' : '10.5px'}; }
    td.prod { word-break: break-word; padding-right: 3px; }
    td.num { text-align: right; white-space: nowrap; }
    col.c-qty { width: ${is58mm ? '20px' : '26px'}; }
    col.c-price, col.c-amt { width: ${is58mm ? '40px' : '52px'}; }
    col.c-disc { width: ${is58mm ? '28px' : '36px'}; }
    tr.total td { border-top: 1px solid #000; font-weight: 700; padding-top: 4px; }
    .sums { border-top: 1px dashed #000; padding-top: 4px; }
    .sum { display: flex; justify-content: flex-end; gap: 14px; margin: 2px 0; font-size: ${is58mm ? '10.5px' : '12px'}; }
    .sum span:last-child { min-width: 64px; text-align: right; }
    .sum.net { font-weight: 900; font-size: ${is58mm ? '12px' : '14px'}; }
    .foot { border-top: 1px dashed #000; padding-top: 5px; font-size: ${is58mm ? '9.5px' : '10.5px'}; }
    .foot div { margin: 1px 0; }
    .codes { text-align: center; }
    .sec + .sec { margin-top: 5px; }
    .sec-store + .sec, .sec + .sec-items, .sec + .sec-totals, .sec + .sec-footer, .sec + .sec-qr, .sec + .sec-barcode { margin-top: 8px; }
    .codes img { display: block; margin: 0 auto; }
  </style>
</head>
<body>
  ${bodyHtml}

  <div style="height: calc(18mm + ${extraBottom}); min-height: 50px;"></div>
</body>
</html>`;
}

/** A sample sale for the settings preview and "Print sample receipt". */
export function sampleInvoiceOrder(): Order {
  const now = new Date().toISOString();
  return {
    id: 'sample-80552',
    module: 'minimart',
    lines: [
      { productId: 's1', name: 'Ceclor 250mg 60ml Syp 1s', unitPrice: 825, quantity: 1 },
      { productId: 's2', name: 'Betnovate Cream 15gm 1s', unitPrice: 47.88, quantity: 1 },
    ],
    discountPercent: 0,
    totalAmount: 870,
    paymentMode: 'cash',
    stage: 'paid',
    createdAt: now,
    updatedAt: now,
  } as Order;
}
