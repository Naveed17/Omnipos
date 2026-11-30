import { useEffect, useRef } from 'react';

/**
 * Listens for a USB / keyboard-wedge barcode scanner on the whole window.
 *
 * A scanner "types" the code much faster than a person and ends it with Enter, so a scan is a
 * burst of at least `minLength` printable keys, each within `maxGapMs` of the one before,
 * followed by Enter.
 *
 * - Focus in `fieldRef` (the barcode input): the scanned code replaces whatever was there, and
 *   Enter never submits the form from that field.
 * - Focus on nothing / a button / any non-text element: the code is handed to `onScan` and the
 *   scanner's Enter is swallowed (so it does not press the focused button).
 * - Focus in any other text field: ignored, so normal typing (and pasting) is never hijacked.
 */
export function useBarcodeScanner(opts: {
  onScan: (code: string) => void;
  enabled?: boolean;
  fieldRef?: React.RefObject<HTMLElement | null>;
  minLength?: number;
  maxGapMs?: number;
}) {
  const { enabled = true, fieldRef, minLength = 6, maxGapMs = 50 } = opts;
  const onScanRef = useRef(opts.onScan);
  onScanRef.current = opts.onScan;

  useEffect(() => {
    if (!enabled) return;
    let buffer = '';
    let lastAt = 0;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      if (e.key === 'Shift' || e.key === 'CapsLock') return; // scanners press Shift for capitals

      const now = e.timeStamp || performance.now();
      const gap = now - lastAt;
      lastAt = now;

      const target = e.target as HTMLElement | null;
      const inField = !!fieldRef?.current && target === fieldRef.current;
      const textTarget = isTextEntry(target);
      // Leave other text fields and open dialogs alone
      if (!inField && (textTarget || target?.closest?.('[role="dialog"],[role="alertdialog"]'))) {
        buffer = '';
        return;
      }

      if (e.key === 'Enter') {
        const isScan = buffer.length >= minLength && gap <= maxGapMs * 2;
        const code = buffer.trim();
        buffer = '';
        if (inField) e.preventDefault(); // Enter in the barcode field must not submit the form
        if (isScan && code) {
          e.preventDefault();
          e.stopPropagation();
          onScanRef.current(code);
        }
        return;
      }

      if (e.key.length !== 1) {
        buffer = '';
        return;
      }

      buffer = gap <= maxGapMs ? buffer + e.key : e.key;
      // Mid-burst on a non-text element: keep the keys from doing anything (e.g. Space on a button)
      if (!inField && buffer.length > 1) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enabled, fieldRef, minLength, maxGapMs]);
}

const NON_TEXT_INPUTS = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color']);

function isTextEntry(el: HTMLElement | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NON_TEXT_INPUTS.has(((el as HTMLInputElement).type || 'text').toLowerCase());
  if (el.isContentEditable) return true;
  const role = el.getAttribute('role');
  return role === 'combobox' || role === 'textbox' || role === 'searchbox';
}
