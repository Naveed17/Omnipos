import { resolveApiUrl, getTenantHeaders } from '@/lib/api';
import { StoredStaffUser, USERS_SAVED_EVENT, userStorage } from './userStorage';

/**
 * Keeps the staff list on this PC (localStorage, used by login and every screen) in step with
 * the cashier PC database copy (StaffUser), which the cloud sync shares with the owner's admin
 * PC / phone:
 *   - on start and whenever the owner changes a user (staff:changed from the main process):
 *     read the database copy and merge it in (newer copy wins per user)
 *   - whenever users change here: send the list (and deletions) to the database copy
 * Desktop only; silent on errors (the till keeps working with its own list).
 */

let started = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pushing = false;

async function call(method: 'GET' | 'PUT', body?: unknown): Promise<any> {
  const base = await resolveApiUrl();
  const res = await fetch(`${base}/api/staff-users`, {
    method,
    headers: { 'content-type': 'application/json', ...(await getTenantHeaders()) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`staff-users ${res.status}`);
  return res.json();
}

async function isOwnerPc(): Promise<boolean> {
  try {
    const s = await window.posApi?.cloud?.status();
    return !!s?.enabled && s.role === 'owner';
  } catch {
    return false;
  }
}

async function pull(): Promise<void> {
  try {
    const rows = (await call('GET')) as StoredStaffUser[];
    // Owner's PC: the same staff as the cashier PC; otherwise merge (newer copy wins per user)
    if (await isOwnerPc()) userStorage.mirrorFromStore(rows);
    else userStorage.mergeFromStore(rows);
  } catch (err) {
    console.warn('[StaffSync] pull:', err);
  }
}

async function push(): Promise<void> {
  if (pushing) {
    schedulePush();
    return;
  }
  pushing = true;
  try {
    const deletedIds = userStorage.pendingDeletions();
    await call('PUT', { users: userStorage.getUsers(), deletedIds });
    if (deletedIds.length) userStorage.clearPendingDeletions(deletedIds);
  } catch (err) {
    console.warn('[StaffSync] push:', err);
  } finally {
    pushing = false;
  }
}

function schedulePush(): void {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    void push();
  }, 500);
}

/** Start once the license is active (the local backend and the user list exist). */
export function startStaffSync(): void {
  if (started || typeof window === 'undefined' || !window.posApi?.isElectron) return;
  started = true;
  window.addEventListener(USERS_SAVED_EVENT, schedulePush);
  window.posApi.onStaffChanged?.(() => void pull());
  // Owner's PC: the copy of the cashier PC was updated (it may bring staff changes)
  window.posApi.cloud?.onDataChanged?.(() => void pull());
  // Owner's changes first, then this PC's list (so a newer remote change is not overwritten)
  void pull().then(push);
}
