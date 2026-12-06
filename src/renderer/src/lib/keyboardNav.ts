import React from 'react';

/**
 * App-wide keyboard navigation, so every screen works without a mouse:
 *  - Enter in a field moves to the next field (Shift+Enter: previous). On the last field of a
 *    <form> Enter keeps its normal job (submit); outside a form it moves on to the next button.
 *  - Arrow keys move focus to the nearest control in that direction (buttons, tiles, fields).
 *    In a text field Left / Right only leave the field at the start / end of the text.
 *
 * Mouse-only click targets (a div or text with a pointer cursor, e.g. a product row or name) are
 * reachable too: they get tabindex="-1" when the arrows land on them, and Enter / Space click them.
 *
 * It only acts on keys nobody else used: a component that handles a key itself calls
 * preventDefault (or marks an area with data-own-keys), and widgets with their own arrow keys
 * (lists, menus, tabs, dropdowns, grids, sliders, radios, number and date fields) are left alone.
 */

const FOCUSABLE = [
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'button',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
  '[role="button"]',
  '[contenteditable="true"]',
].join(',');

/**
 * Roles whose arrow keys change a value or pick an option without the page seeing it as handled.
 * (Lists, menus and tab lists that move with the arrows call preventDefault, so they need no entry:
 * where they do not, as in a plain row of tab buttons, the arrows here move between them.)
 */
// (Native radios and sliders are inputs, handled by their type; a row of role=radio buttons is not.)
const OWN_ARROW_ROLES = new Set(['spinbutton', 'combobox', 'grid', 'gridcell', 'tree', 'treeitem', 'separator']);

/** Input types where the arrow keys change the value. */
const VALUE_ARROW_TYPES = new Set(['number', 'date', 'time', 'datetime-local', 'month', 'week', 'range', 'radio', 'color']);
const NON_TEXT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color']);

function isField(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !NON_TEXT_TYPES.has(el.type) || el.type === 'checkbox';
  return el.getAttribute('role') === 'combobox';
}

function isTextInput(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && !NON_TEXT_TYPES.has(el.type);
}

function ownsArrows(el: Element): boolean {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const role = n.getAttribute('role');
    if (role === 'dialog' || role === 'alertdialog') return false;
    // A closed dropdown lets the arrows move on to the next field (one that opens on Down
    // calls preventDefault, so this never steals its key).
    if (role === 'combobox' && n.getAttribute('aria-expanded') !== 'true') return false;
    if (role && OWN_ARROW_ROLES.has(role)) return true;
  }
  return false;
}

function isUsable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.closest('[inert],[aria-hidden="true"]')) return false;
  if (!el.getClientRects().length) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.pointerEvents !== 'none';
}

/** The open dialog focus should stay in, if any (the last one opened is on top). */
function activeScope(from: HTMLElement): HTMLElement {
  const own = from.closest<HTMLElement>('[role="dialog"],[role="alertdialog"],[aria-modal="true"]');
  if (own) return own;
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"],[aria-modal="true"]')).filter(isUsable);
  return dialogs[dialogs.length - 1] ?? document.body;
}

/**
 * Usable controls in the scope; on screen they must not be covered by an overlay.
 * A cover that belongs to the focused field itself (its suggestion list or dropdown, which closes
 * as focus leaves) does not count: the nearest box holding both the field and the cover does not
 * hold the covered control.
 */
function candidates(scope: HTMLElement, from?: HTMLElement | null): HTMLElement[] {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE), ...clickTargets(scope)];
  all.sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  return all.filter((el) => {
    if (!isUsable(el)) return false;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > vw || cy > vh) return true; // off screen: reachable by scrolling
    const hit = document.elementFromPoint(cx, cy);
    if (!hit) return false;
    if (hit === el || el.contains(hit) || hit.contains(el) || hit.closest('label')?.contains(el)) return true;
    if (from && from !== document.body) {
      let box: Element | null = from;
      while (box && !box.contains(hit)) box = box.parentElement;
      if (box && box !== document.body && !box.contains(el)) return true;
    }
    return false;
  });
}

/**
 * Mouse-only click targets: the outermost element with a pointer cursor (the cursor is inherited,
 * so its children have it too) that is not a focusable control and not inside one.
 */
function clickTargets(scope: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const nodes = scope.querySelectorAll<HTMLElement>('div, span, li, td, tr, p, img, h1, h2, h3, h4, h5, h6, label, article, section');
  if (nodes.length > 8000) return out; // a huge page: skip the scan rather than lag every key
  for (const el of nodes) {
    if (el.matches(FOCUSABLE) || el.closest('button, a[href], [role="button"], select, label:has(input)')) continue;
    if (getComputedStyle(el).cursor !== 'pointer') continue;
    const parent = el.parentElement;
    if (parent && getComputedStyle(parent).cursor === 'pointer') continue;
    if (el.querySelector('input:not([type="hidden"]), select, textarea')) continue; // a field's own box
    out.push(el);
  }
  return out;
}

function focusEl(el: HTMLElement) {
  if (!el.matches(FOCUSABLE) && !el.hasAttribute('tabindex')) {
    el.setAttribute('tabindex', '-1');
    el.setAttribute('data-kb-click', '');
  }
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (isTextInput(el)) {
    try {
      el.select();
    } catch {
      /* some input types cannot be selected */
    }
  }
}

/** The app's panes: the sidebar, the page, a dialog (a tab bar's own <nav> inside a page is not one). */
const LANDMARK = '[data-app-sidebar],main,[role="main"],[role="dialog"],[role="alertdialog"]';

/**
 * Nearest control in an arrow direction: distance between centres along the arrow, plus double
 * the sideways gap (none when the two overlap sideways, so a control straight below wins).
 * Among controls straight below / above, the one whose left edge lines up wins (reading order).
 * Up / Down stay in the same landmark (the sidebar, a pane): only Left / Right cross over to the
 * next pane.
 */
function nearestInDirection(from: HTMLElement, list: HTMLElement[], key: string): HTMLElement | null {
  const a = from.getBoundingClientRect();
  const ax = a.left + a.width / 2;
  const ay = a.top + a.height / 2;
  const vertical = key === 'ArrowUp' || key === 'ArrowDown';
  const home = from.closest(LANDMARK);
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of list) {
    if (el === from || el.contains(from) || from.contains(el)) continue;
    if (vertical && el.closest(LANDMARK) !== home) continue;
    const b = el.getBoundingClientRect();
    const bx = b.left + b.width / 2;
    const by = b.top + b.height / 2;
    const gapX = Math.max(0, b.left - a.right, a.left - b.right);
    const gapY = Math.max(0, b.top - a.bottom, a.top - b.bottom);
    // It must lie past the current control's edge, not merely shifted a bit. (Only its centre
    // past the edge is enough when the two overlap, e.g. a tall splitter beside a button.)
    const overlapY = b.top < a.bottom && b.bottom > a.top;
    const overlapX = b.left < a.right && b.right > a.left;
    if (key === 'ArrowRight' && !(b.left >= a.right - 4 || (overlapY && bx >= a.right))) continue;
    if (key === 'ArrowLeft' && !(b.right <= a.left + 4 || (overlapY && bx <= a.left))) continue;
    if (key === 'ArrowDown' && !(b.top >= a.bottom - 4 || (overlapX && by >= a.bottom))) continue;
    if (key === 'ArrowUp' && !(b.bottom <= a.top + 4 || (overlapX && by <= a.top))) continue;
    let main: number;
    let side: number;
    if (key === 'ArrowRight') {
      main = bx - ax;
      side = gapY * 2 + Math.abs(by - ay) * 0.25;
    } else if (key === 'ArrowLeft') {
      main = ax - bx;
      side = gapY * 2 + Math.abs(by - ay) * 0.25;
    } else if (key === 'ArrowDown') {
      main = by - ay;
      side = gapX * 2 + Math.abs(b.left - a.left) * 0.25;
    } else {
      main = ay - by;
      side = gapX * 2 + Math.abs(b.left - a.left) * 0.25;
    }
    if (main <= 1) continue;
    let score = main + side;
    // Same row (Left / Right) or same column (Up / Down) first, however far along it is.
    if (vertical ? !overlapX : !overlapY) score += 10000;

    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

/** Moves focus to the field after `from` (in its form, else its dialog / the page); false if none. */
export function focusNextField(from: HTMLElement, back = false): boolean {
  const form = from.closest('form');
  const list = candidates(form ?? activeScope(from), from);
  const i = list.indexOf(from);
  if (i < 0) return false;
  const rest = back ? list.slice(0, i).reverse() : list.slice(i + 1);
  const next = rest.find(isField) ?? (form ? null : list[i + (back ? -1 : 1)]);
  if (!next) return false;
  focusEl(next);
  return true;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
  const isArrow = e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight';
  const active = document.activeElement as HTMLElement | null;
  if (e.key === ' ' && active?.hasAttribute('data-kb-click') && !e.defaultPrevented) {
    e.preventDefault();
    active.click();
    return;
  }
  if (e.key !== 'Enter' && !isArrow) return;

  // Nothing focused yet: an arrow key starts on the first control of the screen / dialog.
  if (!active || active === document.body) {
    if (!isArrow) return;
    const first = candidates(activeScope(document.body))[0];
    if (first) {
      e.preventDefault();
      focusEl(first);
    }
    return;
  }
  if (active.closest('[data-own-keys]') || active.isContentEditable) return;

  // A mouse-only click target reached with the arrows: Enter clicks it
  if (e.key === 'Enter' && active.hasAttribute('data-kb-click')) {
    e.preventDefault();
    active.click();
    return;
  }

  if (e.key === 'Enter') {
    if (!isField(active) || active instanceof HTMLTextAreaElement) return;
    if (active.getAttribute('aria-expanded') === 'true') return; // an open dropdown picks with Enter
    if (active instanceof HTMLInputElement && active.type === 'checkbox') return;
    // On the last field of a form nothing moves, so Enter submits as usual.
    if (focusNextField(active, e.shiftKey)) e.preventDefault();
    return;
  }

  // Arrow keys
  if (e.shiftKey || ownsArrows(active)) return;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) return;
  if (active instanceof HTMLInputElement) {
    if (VALUE_ARROW_TYPES.has(active.type)) return;
    if (isTextInput(active)) {
      const start = active.selectionStart ?? 0;
      const end = active.selectionEnd ?? 0;
      const len = active.value.length;
      // Inside the text the arrows move the caret; they leave the field only at its edge
      // (or when the whole text is selected, as right after Enter / Tab).
      const allSelected = start === 0 && end === len;
      if (e.key === 'ArrowLeft' && !(start === 0 && (end === 0 || allSelected))) return;
      if (e.key === 'ArrowRight' && !(end === len && (start === len || allSelected))) return;
    }
  }
  const next = nearestInDirection(active, candidates(activeScope(active), active), e.key);
  if (!next) return;
  e.preventDefault();
  focusEl(next);
}

/** Turns on app-wide keyboard navigation (mount once, at the app root). */
export function useKeyboardNavigation() {
  React.useEffect(() => {
    // Bubble phase on window: runs after the screen's own handlers had their chance.
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
