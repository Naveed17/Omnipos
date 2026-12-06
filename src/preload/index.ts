import { contextBridge, ipcRenderer } from 'electron';

export interface PosLicenseGate {
  state: 'ok' | 'none' | 'blocked';
  reason?: string;
  modules?: Record<string, boolean>;
}

export interface PosSupportContact {
  phone: string;
  email: string;
}

export interface PosCloudAdminStatus {
  connected: boolean;
  hasPin: boolean;
  unlocked: boolean;
  deviceId: string | null;
  status: 'active' | 'pending' | null;
  licenseKey: string | null;
  licenseName: string | null;
  deviceName: string | null;
}

export interface PosCloudAdminResult<T = any> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  code?: string;
}

export interface PosPinResult {
  ok: boolean;
  error?: string;
  retryAfterMs?: number;
}

export interface PosCloudSyncStatus {
  enabled: boolean;
  /** cashier: the till; owner: the owner's PC, a copy of the till */
  role: 'cashier' | 'owner';
  lastPullAt: string | null;
  phase: 'off' | 'no-license' | 'registering' | 'pending-approval' | 'active' | 'revoked' | 'error';
  deviceId: string | null;
  deviceName: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  pendingChanges: number;
  commandsApplied: number;
  message: string | null;
}

export interface PosUpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
  phase: 'starting' | 'downloading' | 'idle';
  label?: string;
}

export interface PosUpdateApi {
  getVersion: () => Promise<string>;
  check: () => Promise<any>;
  install: () => Promise<void>;
  onAvailable: (callback: (version?: string) => void) => () => void;
  onProgress: (callback: (progress: PosUpdateProgress) => void) => () => void;
  onReady: (callback: () => void) => () => void;
  onError: (callback: (error: string) => void) => () => void;
}

export interface PosWindowChrome {
  /** Frameless window with a custom renderer-drawn title bar (Windows). */
  customTitleBar: boolean;
  /** Mica backdrop is active, so the page background must stay transparent (Windows 11). */
  mica: boolean;
  titleBarHeight: number;
  /** Width reserved on the right for the native min / max / close buttons. */
  captionButtonsWidth: number;
  setTheme: (mode: 'light' | 'dark') => void;
}

const chromeFlags = (
  process.argv.find((arg) => arg.startsWith('--omnipos-chrome='))?.split('=')[1] ?? ''
).split(',');

export interface PosApi {
  isElectron: boolean;
  windowChrome: PosWindowChrome;
  getApiUrl: () => Promise<string | null>;
  getLocalApiUrl: () => Promise<string | null>;
  getLicenseMeta: () => Promise<any>;
  activateLicense: (key: string, cloudApiUrl?: string) => Promise<{ ok: boolean; error?: string; schemaId?: string }>;
  license: {
    gate: () => Promise<PosLicenseGate>;
    activate: (key: string) => Promise<{ ok: boolean; error?: string; schemaId?: string }>;
    modules: () => Promise<Record<string, boolean> | null>;
    support: () => Promise<PosSupportContact>;
    status: () => Promise<boolean>;
  };
  getPrinters: () => Promise<any[]>;
  /** A4 document: render to PDF and open a preview window (Print / Save there) */
  printPreview: (options: { html?: string; title?: string; landscape?: boolean }) => Promise<{ ok: boolean; error?: string }>;
  resolveGoogleLink: (url: string) => Promise<{ ok: boolean; url?: string; error?: string }>;
  printReceipt: (options?: {
    printerName?: string;
    silent?: boolean;
    html?: string;
    copies?: number;
    is58mm?: boolean;
    printWidth?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  backup: {
    create: (options?: { promptDialog?: boolean }) => Promise<{ ok: boolean; path?: string; size?: number; cancelled?: boolean; error?: string }>;
    restore: (filePath?: string) => Promise<{ ok: boolean; message?: string; cancelled?: boolean; error?: string }>;
    exportJson: () => Promise<{ ok: boolean; path?: string; counts?: any; cancelled?: boolean; error?: string }>;
    getStatus: () => Promise<{ dbPath: string; dbSize: number; lastBackup?: string | null; lastBackupPath?: string | null; lastBackupSize?: number | null }>;
    flushSync: (data?: { products?: any[]; categories?: any[] }) => Promise<{ ok: boolean; productsFlushed?: number; categoriesFlushed?: number; error?: string }>;
    syncCloud: (filePath?: string) => Promise<{ ok: boolean; message?: string; cloudId?: string; error?: string }>;
    triggerDailyCheck: () => Promise<{ executed: boolean; reason?: string; cloudId?: string }>;
  };
  /** Online sync of this till with the owner's admin devices (off until enabled). */
  cloud: {
    status: () => Promise<PosCloudSyncStatus>;
    enable: (opts?: { role?: 'cashier' | 'owner'; adminUsername?: string; adminPassword?: string }) => Promise<PosCloudSyncStatus>;
    /** Owner's PC: the copy was updated (screens should reload their data). */
    onDataChanged: (callback: () => void) => () => void;
    /** Which role this PC takes when sync turns on (decided by the app, not the user). */
    planRole: () => Promise<{ role: 'cashier' | 'owner'; known: boolean; needsLogin: boolean }>;
    disable: () => Promise<PosCloudSyncStatus>;
    syncNow: () => Promise<PosCloudSyncStatus>;
  };
  /** Owner's admin PC: connection to the online account and the admin API. */
  cloudAdmin: {
    status: () => Promise<PosCloudAdminStatus>;
    connect: (input: { licenseKey: string; username: string; password: string }) => Promise<PosCloudAdminResult<PosCloudAdminStatus>>;
    disconnect: () => Promise<PosCloudAdminStatus>;
    /** PIN lock of the admin console on this PC */
    unlock: (pin: string) => Promise<PosPinResult>;
    lock: () => Promise<void>;
    setPin: (input: { pin: string; currentPin?: string; adminUsername?: string; adminPassword?: string }) => Promise<PosPinResult>;
    request: <T = any>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<PosCloudAdminResult<T>>;
  };
  update: PosUpdateApi;
  /** The computer went to sleep ('suspend') or was locked ('lock-screen'). Returns an unsubscribe. */
  onSystemLock: (callback: (reason: 'suspend' | 'lock-screen') => void) => () => void;
  /** The owner changed a staff account from an admin device (applied to the database copy). */
  onStaffChanged: (callback: () => void) => () => void;
  /** A change waiting for the owner's approval was added or decided. */
  onApprovalsChanged: (callback: () => void) => () => void;
}

const posApi: PosApi = {
  isElectron: true,
  windowChrome: {
    customTitleBar: chromeFlags.includes('titlebar'),
    mica: chromeFlags.includes('mica'),
    titleBarHeight: 40,
    captionButtonsWidth: 138,
    setTheme: (mode) => ipcRenderer.send('window:set-theme', mode),
  },
  getApiUrl: () => ipcRenderer.invoke('app:get-api-url'),
  getLocalApiUrl: () => ipcRenderer.invoke('app:get-local-api-url'),
  getLicenseMeta: () => ipcRenderer.invoke('license:get-meta'),
  activateLicense: (key: string, cloudApiUrl?: string) =>
    ipcRenderer.invoke('license:activate', { key, cloudApiUrl }),
  license: {
    gate: () => ipcRenderer.invoke('license:gate'),
    activate: (key: string) => ipcRenderer.invoke('license:activate', key),
    modules: () => ipcRenderer.invoke('license:modules'),
    support: () => ipcRenderer.invoke('license:support'),
    status: () => ipcRenderer.invoke('license:status'),
  },
  getPrinters: () => ipcRenderer.invoke('print:get-printers'),
  printPreview: (options) => ipcRenderer.invoke('print:preview', options),
  resolveGoogleLink: (url) => ipcRenderer.invoke('google:resolve-link', url),
  printReceipt: (options) => ipcRenderer.invoke('print:receipt', options),
  backup: {
    create: (options) => ipcRenderer.invoke('backup:create', options),
    restore: (filePath) => ipcRenderer.invoke('backup:restore', filePath),
    exportJson: () => ipcRenderer.invoke('backup:export-json'),
    getStatus: () => ipcRenderer.invoke('backup:get-status'),
    flushSync: (data) => ipcRenderer.invoke('backup:flush-sync', data),
    syncCloud: (filePath) => ipcRenderer.invoke('backup:sync-cloud', filePath),
    triggerDailyCheck: () => ipcRenderer.invoke('backup:trigger-daily-check'),
  },
  cloud: {
    status: () => ipcRenderer.invoke('cloud:status'),
    enable: (opts) => ipcRenderer.invoke('cloud:enable', opts),
    onDataChanged: (callback) => {
      const handler = () => callback();
      ipcRenderer.on('cloud:data-changed', handler);
      return () => {
        ipcRenderer.removeListener('cloud:data-changed', handler);
      };
    },
    planRole: () => ipcRenderer.invoke('cloud:plan-role'),
    disable: () => ipcRenderer.invoke('cloud:disable'),
    syncNow: () => ipcRenderer.invoke('cloud:sync-now'),
  },
  cloudAdmin: {
    status: () => ipcRenderer.invoke('cloudAdmin:status'),
    connect: (input) => ipcRenderer.invoke('cloudAdmin:connect', input),
    disconnect: () => ipcRenderer.invoke('cloudAdmin:disconnect'),
    unlock: (pin) => ipcRenderer.invoke('cloudAdmin:unlock', pin),
    lock: () => ipcRenderer.invoke('cloudAdmin:lock'),
    setPin: (input) => ipcRenderer.invoke('cloudAdmin:setPin', input),
    request: (method, path, body) => ipcRenderer.invoke('cloudAdmin:request', method, path, body),
  },
  onSystemLock: (callback) => {
    const handler = (_: any, reason: any) => callback(reason);
    ipcRenderer.on('app:system-lock', handler);
    return () => {
      ipcRenderer.removeListener('app:system-lock', handler);
    };
  },
  onApprovalsChanged: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('approvals:changed', handler);
    return () => {
      ipcRenderer.removeListener('approvals:changed', handler);
    };
  },
  onStaffChanged: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('staff:changed', handler);
    return () => {
      ipcRenderer.removeListener('staff:changed', handler);
    };
  },
  update: {
    getVersion: () => ipcRenderer.invoke('app:get-version'),
    check: () => ipcRenderer.invoke('app:check-for-updates'),
    install: () => ipcRenderer.invoke('app:install-update'),
    onAvailable: (callback) => {
      const handler = (_: any, version: any) => callback(version);
      ipcRenderer.on('app:update-available', handler);
      return () => {
        ipcRenderer.removeListener('app:update-available', handler);
      };
    },
    onProgress: (callback) => {
      const handler = (_: any, progress: any) => callback(progress);
      ipcRenderer.on('app:update-progress', handler);
      return () => {
        ipcRenderer.removeListener('app:update-progress', handler);
      };
    },
    onReady: (callback) => {
      const handler = () => callback();
      ipcRenderer.on('app:update-ready', handler);
      return () => {
        ipcRenderer.removeListener('app:update-ready', handler);
      };
    },
    onError: (callback) => {
      const handler = (_: any, error: any) => callback(error);
      ipcRenderer.on('app:update-error', handler);
      return () => {
        ipcRenderer.removeListener('app:update-error', handler);
      };
    },
  },
};

try {
  contextBridge.exposeInMainWorld('posApi', posApi);
} catch (error) {
  console.error('Failed to expose posApi in main world:', error);
}

// Whenever network reconnects, check and perform today's automated cloud backup
if (typeof (globalThis as any).window !== 'undefined') {
  (globalThis as any).window.addEventListener('online', () => {
    ipcRenderer.invoke('backup:trigger-daily-check').catch(() => {});
  });
}

