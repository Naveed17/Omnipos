import { uid } from '@/lib/utils';
import { posApi } from '@/lib/api';
import { isPasswordHash, verifyPasswordHash } from './passwordHash';

export type UserPermissionKey =
  | 'pos_fastfood'
  | 'pos_omnimart'
  | 'kitchen'
  | 'catalog'
  | 'inventory'
  | 'stock_adjust'
  | 'khata'
  | 'refunds'
  | 'expenses'
  | 'reports'
  | 'admin';

export interface PermissionDefinition {
  key: UserPermissionKey;
  label: string;
  category: 'POS & Operations' | 'Catalog & Stock' | 'Finance & Admin';
  description: string;
}

export const ALL_PERMISSIONS: PermissionDefinition[] = [
  {
    key: 'pos_fastfood',
    label: 'Fast Food POS',
    category: 'POS & Operations',
    description: 'Create orders, food tickets, and bill checkout in Fast Food POS',
  },
  {
    key: 'pos_omnimart',
    label: 'Omnimart POS',
    category: 'POS & Operations',
    description: 'Barcode scanning, retail grocery billing, and scale weighing',
  },
  {
    key: 'kitchen',
    label: 'Kitchen Display (KDS)',
    category: 'POS & Operations',
    description: 'View kitchen order tickets and manage meal preparation stages',
  },
  {
    key: 'catalog',
    label: 'Products & Catalog',
    category: 'Catalog & Stock',
    description: 'Manage items, pricing, menu categories, and product creation',
  },
  {
    key: 'inventory',
    label: 'Inventory & Stock Hub',
    category: 'Catalog & Stock',
    description: 'Stock in receiving, deductions, vendor ledger, and movement audit',
  },
  {
    key: 'stock_adjust',
    label: 'Stock Corrections',
    category: 'Catalog & Stock',
    description: 'Edit or reverse stock entries, post physical stock counts, and manage recipes',
  },
  {
    key: 'khata',
    label: 'Khata Ledger Book',
    category: 'Finance & Admin',
    description: 'Customer credit ledger, debt tracking, and payment receipts',
  },
  {
    key: 'refunds',
    label: 'Sales Returns & Refunds',
    category: 'Finance & Admin',
    description: 'Process customer returns and pay back cash, card or khata credit',
  },
  {
    key: 'expenses',
    label: 'Expenses & Cash Drawer',
    category: 'Finance & Admin',
    description: 'Record petty cash, store expenses, and register float reconciliation',
  },
  {
    key: 'reports',
    label: 'Profit & Loss Analytics',
    category: 'Finance & Admin',
    description: 'View business reports, revenue trends, and financial metrics',
  },
  {
    key: 'admin',
    label: 'Store & Admin Settings',
    category: 'Finance & Admin',
    description: 'Full store configuration, hardware settings, and staff permissions',
  },
];

export interface AppUser {
  id: string;
  username: string;
  name: string;
  role: 'admin' | 'cashier';
  password: string;
  /** License admin password as sent by the license server (PBKDF2). Used when password is empty. */
  passwordHash?: string;
  /** When the password (or hash) last changed: the newer one wins when the copies are merged */
  passwordUpdatedAt?: string;
  permissions: UserPermissionKey[];
  isActive: boolean;
  phone?: string;
  createdAt: string;
  updatedAt: string;
}

function getStorageKey(): string {
  if (typeof window === 'undefined') return 'omnipos.users';
  const key = (
    localStorage.getItem('omnipos_active_key') ||
    localStorage.getItem('omnipos_license_key') ||
    'DEFAULT'
  ).toUpperCase().trim();
  return `omnipos.users.${key}`;
}

const DEFAULT_ADMIN_PERMISSIONS: UserPermissionKey[] = [
  'pos_fastfood',
  'pos_omnimart',
  'kitchen',
  'catalog',
  'inventory',
  'stock_adjust',
  'khata',
  'refunds',
  'expenses',
  'reports',
  'admin',
];

const DEFAULT_CASHIER_PERMISSIONS: UserPermissionKey[] = [
  'pos_fastfood',
  'pos_omnimart',
];

/** Admin details from the license server. Newer servers send only a hash, never the password. */
export interface LicenseAdminInfo {
  username?: string;
  password?: string;
  passwordHash?: string;
  name?: string;
}

export function createLicenseAdmin(custom?: LicenseAdminInfo): AppUser {
  const hash = isPasswordHash(custom?.passwordHash) ? custom!.passwordHash : undefined;
  return {
    id: `user_admin_${Date.now()}`,
    username: custom?.username?.trim() || 'admin',
    name: custom?.name?.trim() || 'Store Manager (Admin)',
    role: 'admin',
    password: hash ? '' : custom?.password?.trim() || '1234',
    ...(hash ? { passwordHash: hash } : {}),
    passwordUpdatedAt: new Date().toISOString(),
    permissions: DEFAULT_ADMIN_PERMISSIONS,
    isActive: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/** Tells the staff sync (staffSync.ts) that the user list changed on this PC. */
function announceUsersSaved(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(USERS_SAVED_EVENT));
}

export const USERS_SAVED_EVENT = 'omnipos:users-saved';
const deletedKey = () => `${getStorageKey()}.deleted`;

/** A staff account as stored in the cashier PC database (StaffUser), possibly changed by the owner. */
export interface StoredStaffUser {
  id: string;
  username: string;
  name: string;
  role: 'admin' | 'cashier';
  permissions: UserPermissionKey[];
  isActive: boolean;
  phone?: string | null;
  passwordHash?: string | null;
  passwordUpdatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

const ms = (v: string | null | undefined): number => {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

class UserStorage {
  /** Ids deleted on this PC that the database copy has not been told about yet. */
  pendingDeletions(): string[] {
    try {
      const a = JSON.parse(localStorage.getItem(deletedKey()) || '[]');
      return Array.isArray(a) ? a.map(String) : [];
    } catch {
      return [];
    }
  }

  clearPendingDeletions(ids: string[]): void {
    const left = this.pendingDeletions().filter((id) => !ids.includes(id));
    if (left.length) localStorage.setItem(deletedKey(), JSON.stringify(left));
    else localStorage.removeItem(deletedKey());
  }

  /**
   * Takes in changes made in the database copy (by the owner's admin PC / phone). Per user the
   * newer copy wins; a newer password arrives as a hash. Returns true when something changed.
   */
  mergeFromStore(rows: StoredStaffUser[]): boolean {
    const users = this.load();
    const pendingDel = this.pendingDeletions();
    let changed = false;
    for (const r of rows) {
      if (pendingDel.includes(r.id)) continue;
      const i = users.findIndex((u) => u.id === r.id);
      const local = i >= 0 ? users[i] : null;
      if (r.deletedAt) {
        if (local && ms(local.updatedAt) <= ms(r.updatedAt)) {
          users.splice(i, 1);
          changed = true;
        }
        continue;
      }
      if (!local) {
        if (users.some((u) => u.username.toLowerCase() === r.username.toLowerCase())) continue;
        users.push({
          id: r.id,
          username: r.username,
          name: r.name,
          role: r.role,
          password: '',
          ...(r.passwordHash ? { passwordHash: r.passwordHash } : {}),
          passwordUpdatedAt: r.passwordUpdatedAt || undefined,
          permissions: r.role === 'admin' ? DEFAULT_ADMIN_PERMISSIONS : r.permissions,
          isActive: r.isActive,
          phone: r.phone || undefined,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        });
        changed = true;
        continue;
      }
      const next: AppUser = { ...local };
      if (ms(r.updatedAt) > ms(local.updatedAt)) {
        Object.assign(next, {
          username: r.username,
          name: r.name,
          role: r.role,
          permissions: r.role === 'admin' ? DEFAULT_ADMIN_PERMISSIONS : r.permissions,
          isActive: r.isActive,
          phone: r.phone || undefined,
          updatedAt: r.updatedAt,
        });
      }
      if (r.passwordHash && ms(r.passwordUpdatedAt) > ms(local.passwordUpdatedAt)) {
        next.password = '';
        next.passwordHash = r.passwordHash;
        next.passwordUpdatedAt = r.passwordUpdatedAt || undefined;
      }
      if (JSON.stringify(next) !== JSON.stringify(local)) {
        users[i] = next;
        changed = true;
      }
    }
    if (changed) this.save(users);
    return changed;
  }

  /**
   * Owner's PC: the staff list is the cashier PC's list, exactly (same users, same passwords).
   * Owner edits still on their way to the cashier PC are kept until its copy comes back. Skipped
   * until that list has an active admin with a password, so this PC can never lock itself out.
   */
  mirrorFromStore(rows: StoredStaffUser[]): boolean {
    // One account per user name (the newest), in case an old copy is still in the list
    const newest = new Map<string, StoredStaffUser>();
    for (const r of rows) {
      if (r.deletedAt) continue;
      const key = r.username.toLowerCase();
      const had = newest.get(key);
      // Prefer the account that can sign in (has a password), then the newest
      const better = !had || (!!r.passwordHash !== !!had.passwordHash ? !!r.passwordHash : ms(r.updatedAt) > ms(had.updatedAt));
      if (better) newest.set(key, r);
    }
    const live = [...newest.values()];
    if (!live.some((r) => r.role === 'admin' && r.isActive && r.passwordHash)) return false;
    const local = this.load();
    const pendingDel = this.pendingDeletions();
    const recent = Date.now() - 15 * 60_000;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const next: AppUser[] = [];
    for (const r of live) {
      if (pendingDel.includes(r.id)) continue;
      const mine = local.find((u) => u.id === r.id);
      if (mine && ms(mine.updatedAt) > ms(r.updatedAt)) {
        next.push(mine);
        continue;
      }
      next.push({
        id: r.id,
        username: r.username,
        name: r.name,
        role: r.role,
        password: '',
        ...(r.passwordHash ? { passwordHash: r.passwordHash } : {}),
        passwordUpdatedAt: r.passwordUpdatedAt || undefined,
        permissions: r.role === 'admin' ? DEFAULT_ADMIN_PERMISSIONS : r.permissions,
        isActive: r.isActive,
        phone: r.phone || undefined,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      });
    }
    // A user just added here that the cashier PC has not applied yet
    for (const u of local) {
      if (!byId.has(u.id) && ms(u.createdAt) > recent && !next.some((n) => n.username.toLowerCase() === u.username.toLowerCase())) next.push(u);
    }
    if (JSON.stringify(next) === JSON.stringify(local)) return false;
    this.save(next);
    return true;
  }

  /**
   * Initializes or updates the Admin account for a specific license key.
   */
  initAdminForLicense(
    licenseKey: string,
    custom?: LicenseAdminInfo,
  ): AppUser {
    const normKey = (licenseKey || 'DEFAULT').toUpperCase().trim();
    const storageKey = `omnipos.users.${normKey}`;
    const raw = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null;

    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const existingAdmin = parsed.find((u: AppUser) => u.role === 'admin' && u.isActive);
          if (existingAdmin) {
            // Update admin name or password if provided
            let changed = false;
            if (custom?.name && custom.name !== existingAdmin.name) {
              existingAdmin.name = custom.name;
              changed = true;
            }
            if (isPasswordHash(custom?.passwordHash) && custom!.passwordHash !== existingAdmin.passwordHash) {
              // Re-activation brings the license admin password (as a hash) back, as before
              existingAdmin.passwordHash = custom!.passwordHash;
              existingAdmin.password = '';
              existingAdmin.passwordUpdatedAt = new Date().toISOString();
              changed = true;
            } else if (custom?.password && custom.password !== existingAdmin.password) {
              existingAdmin.password = custom.password;
              delete existingAdmin.passwordHash;
              existingAdmin.passwordUpdatedAt = new Date().toISOString();
              changed = true;
            }
            if (changed) {
              existingAdmin.updatedAt = new Date().toISOString();
              localStorage.setItem(storageKey, JSON.stringify(parsed));
              announceUsersSaved();
            }
            return existingAdmin;
          }
        }
      } catch {}
    }

    const admin = createLicenseAdmin(custom);
    if (typeof window !== 'undefined') {
      localStorage.setItem(storageKey, JSON.stringify([admin]));
    }
    return admin;
  }

  private load(): AppUser[] {
    try {
      const storageKey = getStorageKey();
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Ensure at least one active admin exists
          const hasAdmin = parsed.some((u) => u.role === 'admin' && u.isActive);
          if (!hasAdmin) {
            const admin = createLicenseAdmin();
            const updated = [admin, ...parsed];
            this.save(updated);
            return updated;
          }
          return parsed;
        }
      }

      // First time loading this license key: dynamically generate its designated admin
      const activeKey = (
        localStorage.getItem('omnipos_active_key') ||
        localStorage.getItem('omnipos_license_key') ||
        'DEFAULT'
      ).toUpperCase().trim();

      const admin = this.initAdminForLicense(activeKey);
      return [admin];
    } catch {
      return [];
    }
  }

  private save(users: AppUser[]): void {
    try {
      const storageKey = getStorageKey();
      localStorage.setItem(storageKey, JSON.stringify(users));
      announceUsersSaved();
    } catch (e) {
      console.error('[UserStorage] Failed to save users:', e);
    }
  }

  getUsers(): AppUser[] {
    return this.load();
  }

  getUserById(id: string): AppUser | null {
    return this.load().find((u) => u.id === id) || null;
  }

  getUserByUsername(username: string): AppUser | null {
    const clean = username.trim().toLowerCase();
    return this.load().find((u) => u.username.toLowerCase() === clean) || null;
  }

  createUser(data: {
    username: string;
    name: string;
    role: 'admin' | 'cashier';
    password: string;
    permissions: UserPermissionKey[];
    phone?: string;
    isActive?: boolean;
  }): AppUser {
    const users = this.load();
    const cleanUsername = data.username.trim().toLowerCase();

    if (users.some((u) => u.username.toLowerCase() === cleanUsername)) {
      throw new Error(`Username "${data.username}" is already taken.`);
    }

    const newUser: AppUser = {
      id: `user_${uid()}`,
      username: cleanUsername,
      name: data.name.trim(),
      role: data.role,
      password: data.password.trim(),
      passwordUpdatedAt: new Date().toISOString(),
      permissions:
        data.role === 'admin' ? DEFAULT_ADMIN_PERMISSIONS : data.permissions,
      isActive: data.isActive ?? true,
      phone: data.phone?.trim(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    users.push(newUser);
    this.save(users);
    void posApi.logActivity({
      action: 'user.create',
      entity: 'Staff',
      entityId: newUser.id,
      summary: `Staff account created: ${newUser.name} (${newUser.username}, ${newUser.role})`,
      details: { permissions: newUser.permissions, active: newUser.isActive },
    });
    return newUser;
  }

  updateUser(
    id: string,
    updates: Partial<Omit<AppUser, 'id' | 'createdAt'>>
  ): AppUser {
    const users = this.load();
    const index = users.findIndex((u) => u.id === id);
    if (index === -1) {
      throw new Error('User not found.');
    }

    const existing = users[index];

    // If changing username, check uniqueness
    if (updates.username) {
      const cleanUsername = updates.username.trim().toLowerCase();
      if (
        cleanUsername !== existing.username.toLowerCase() &&
        users.some((u) => u.username.toLowerCase() === cleanUsername)
      ) {
        throw new Error(`Username "${updates.username}" is already taken.`);
      }
      updates.username = cleanUsername;
    }

    // Admins always have all permissions
    let nextPermissions = updates.permissions ?? existing.permissions;
    const nextRole = updates.role ?? existing.role;
    if (nextRole === 'admin') {
      nextPermissions = DEFAULT_ADMIN_PERMISSIONS;
    }

    const updatedUser: AppUser = {
      ...existing,
      ...updates,
      role: nextRole,
      permissions: nextPermissions,
      updatedAt: new Date().toISOString(),
    };
    // A password set here replaces the license-server hash
    if (updates.password) {
      delete updatedUser.passwordHash;
      updatedUser.passwordUpdatedAt = updatedUser.updatedAt;
    }

    users[index] = updatedUser;
    this.save(users);
    const changed = (['name', 'username', 'role', 'isActive', 'phone'] as const)
      .filter((k) => updates[k] !== undefined && String(updates[k]) !== String(existing[k]))
      .map((k) => `${k}: ${String(existing[k] ?? '—')} → ${String(updatedUser[k] ?? '—')}`);
    const permsChanged = JSON.stringify([...(existing.permissions || [])].sort()) !== JSON.stringify([...(updatedUser.permissions || [])].sort());
    if (permsChanged) changed.push(`permissions: ${(existing.permissions || []).join(', ') || '—'} → ${(updatedUser.permissions || []).join(', ') || '—'}`);
    if (updates.password !== undefined && updates.password !== existing.password) changed.push('password changed');
    void posApi.logActivity({
      action: 'user.update',
      entity: 'Staff',
      entityId: id,
      summary: `Staff account edited: ${updatedUser.name}${changed.length ? ` — ${changed.join('; ')}` : ''}`,
    });
    return updatedUser;
  }

  changePassword(userId: string, newPass: string): boolean {
    const users = this.load();
    const user = users.find((u) => u.id === userId);
    if (!user) return false;

    user.password = newPass.trim();
    delete user.passwordHash;
    user.passwordUpdatedAt = new Date().toISOString();
    user.updatedAt = new Date().toISOString();
    this.save(users);
    void posApi.logActivity({ action: 'user.password', entity: 'Staff', entityId: userId, summary: `Password changed for ${user.name} (${user.username})` });
    return true;
  }

  deleteUser(id: string): boolean {
    const users = this.load();
    const target = users.find((u) => u.id === id);
    if (!target) return false;

    // Safety: prevent deleting the last active admin
    if (target.role === 'admin') {
      const activeAdmins = users.filter((u) => u.role === 'admin' && u.isActive && u.id !== id);
      if (activeAdmins.length === 0) {
        throw new Error('Cannot delete the only remaining active Administrator.');
      }
    }

    const filtered = users.filter((u) => u.id !== id);
    // Remembered until the database copy (and the owner's devices) learn of the deletion
    localStorage.setItem(deletedKey(), JSON.stringify(Array.from(new Set([...this.pendingDeletions(), id]))));
    this.save(filtered);
    void posApi.logActivity({ action: 'user.delete', entity: 'Staff', entityId: id, summary: `Staff account deleted: ${target.name} (${target.username})` });
    return true;
  }

  async verifyCredentials(
    username: string,
    password: string
  ): Promise<{ success: boolean; user?: AppUser; error?: string }> {
    const cleanUsername = username.trim().toLowerCase();
    const cleanPass = password.trim();

    const user = this.getUserByUsername(cleanUsername);
    if (!user) {
      return { success: false, error: 'User not found with this username.' };
    }

    if (!user.isActive) {
      return {
        success: false,
        error: 'This account has been deactivated by the store administrator.',
      };
    }

    // License admin from a newer server: only a hash is kept (no plain password on this PC)
    const ok = !user.password && user.passwordHash ? await verifyPasswordHash(cleanPass, user.passwordHash) : user.password === cleanPass;
    if (!ok) {
      return { success: false, error: 'Invalid password. Please check your credentials.' };
    }

    return { success: true, user };
  }
}

export const userStorage = new UserStorage();
