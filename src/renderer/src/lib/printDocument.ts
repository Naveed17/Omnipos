/**
 * Print an A4 document (purchase invoice, GRN, debit / credit note, statement).
 *
 * In the desktop app the HTML is turned into a PDF and opened in a preview window, where the user
 * sees the real pages and prints (choosing the printer) or saves a PDF. The Windows print dialog
 * opened from a hidden frame showed "No preview available", so it is no longer used here.
 * In a plain browser it falls back to a new window with the browser's own print preview.
 */
export async function printDocument(html: string, title = 'Document', opts?: { landscape?: boolean }): Promise<boolean> {
  const api = typeof window !== 'undefined' ? (window as any).posApi : undefined;
  if (api?.printPreview) {
    try {
      const res = await api.printPreview({ html, title, landscape: opts?.landscape });
      if (res?.ok) return true;
      console.warn('[printDocument] preview failed:', res?.error);
    } catch (err) {
      console.warn('[printDocument] preview error:', err);
    }
  }
  // No preview available: print from a hidden frame (window.open would be sent to the system
  // browser by the app's window-open handler)
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const doc = frame.contentWindow?.document;
  if (!doc) {
    frame.remove();
    return false;
  }
  doc.open();
  doc.write(html.replace(/<script>[\s\S]*?window\.print\(\)[\s\S]*?<\/script>/g, ''));
  doc.close();
  setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  }, 300);
  return true;
}

/**
 * Print one element of the screen (e.g. the statement inside a dialog) through the same preview:
 * it is copied with the page's styles and theme into its own document, so the rest of the app is
 * not on the paper. Falls back to printing the whole view if the element is not there.
 */
export async function printElement(elementId: string, title = 'Document', opts?: { landscape?: boolean }): Promise<boolean> {
  const el = document.getElementById(elementId);
  if (!el) return printCurrentView(title, opts);
  // The theme's styles are added as rules (not as text in the <style> tags), so the rules are read
  const styles = Array.from(document.styleSheets)
    .map((sheet) => {
      try {
        return `<style>${Array.from(sheet.cssRules)
          .map((r) => r.cssText)
          .join('\n')}</style>`;
      } catch {
        return '';
      }
    })
    .join('\n');
  const provider = (el.closest('.fui-FluentProvider') as HTMLElement | null)?.className || '';
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>${title.replace(/</g, '&lt;')}</title>
${styles}
<style>
  @page { size: A4; margin: 12mm; }
  html, body { background: #fff !important; margin: 0; height: auto !important; overflow: visible !important; }
  .print-root { color: #1A1A1A; background: #fff; }
  .print-root .no-print { display: none !important; }
  .print-root #${elementId} { box-sizing: border-box !important; box-shadow: none !important; max-width: 100% !important; width: 100% !important; max-height: none !important; overflow: visible !important; margin: 0 !important; }
</style></head>
<body><div class="${provider} print-root">${el.outerHTML}</div></body></html>`;
  return printDocument(html, title, opts);
}

/** Print the current screen (its print CSS) through the same preview, e.g. the A4 sale invoice. */
export async function printCurrentView(title = 'Document', opts?: { landscape?: boolean }): Promise<boolean> {
  const api = typeof window !== 'undefined' ? (window as any).posApi : undefined;
  if (api?.printPreview) {
    try {
      const res = await api.printPreview({ title, landscape: opts?.landscape });
      if (res?.ok) return true;
    } catch {
      /* falls back below */
    }
  }
  window.print();
  return true;
}
