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
