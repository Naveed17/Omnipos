import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/AuthContext';
import { fetchStockLock, verifyStockPin, StockLockConfig, STOCK_LOCK_CHANGED_EVENT } from '@/lib/stockLock';

/**
 * Stock In / Stock Out PIN lock, for the whole app window.
 *
 * Unlocked state lives in memory only, so a restart or reload always starts locked. Once
 * unlocked it locks again when:
 *  - nobody has used the app (key, click, touch, scroll) for the admin's timeout,
 *  - the computer sleeps or Windows is locked (Electron powerMonitor, sent through preload),
 *  - the signed-in user changes or signs out,
 *  - someone presses "Lock now".
 * Everyone is asked for the PIN, admins too: a counter PC is often left signed in as admin.
 */

interface StockLockValue {
  /** Settings have been read from the backend at least once. */
  ready: boolean;
  /** Reading the settings failed (and no earlier copy exists). */
  loadError: string | null;
  config: StockLockConfig;
  /** Lock is on and Stock In / Stock Out need the PIN right now. */
  locked: boolean;
  unlock: (pin: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  lockNow: () => void;
  refresh: () => Promise<void>;
}

const OFF: StockLockConfig = { enabled: false, timeoutMinutes: 15, hasPin: false };

const StockLockContext = createContext<StockLockValue>({
  ready: true,
  loadError: null,
  config: OFF,
  locked: false,
  unlock: async () => ({ ok: true }),
  lockNow: () => {},
  refresh: async () => {},
});

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
const CHECK_EVERY_MS = 5_000;

export function StockLockProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { user } = useAuth();
  const [config, setConfig] = useState<StockLockConfig>(OFF);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const lastActivity = useRef(Date.now());

  const refresh = useCallback(async () => {
    try {
      const next = await fetchStockLock();
      setConfig(next);
      setLoadError(null);
      setReady(true);
    } catch (err: any) {
      setLoadError(err?.message || 'Could not read the stock lock settings.');
    }
  }, []);

  const lockNow = useCallback(() => setUnlocked(false), []);

  const unlock = useCallback(async (pin: string) => {
    const result = await verifyStockPin(pin);
    if (result.ok) {
      lastActivity.current = Date.now();
      setUnlocked(true);
    }
    return result;
  }, []);

  // Settings: on start, after the admin saves them, and retry while the backend is not up yet
  useEffect(() => {
    void refresh();
    const onChanged = () => {
      setUnlocked(false);
      void refresh();
    };
    window.addEventListener(STOCK_LOCK_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(STOCK_LOCK_CHANGED_EVENT, onChanged);
  }, [refresh]);

  useEffect(() => {
    if (!loadError) return;
    const t = window.setTimeout(() => void refresh(), 5_000);
    return () => window.clearTimeout(t);
  }, [loadError, refresh]);

  // Another user signing in (or signing out) never inherits an unlocked screen
  useEffect(() => {
    setUnlocked(false);
  }, [user?.username, user?.role]);

  // Computer asleep or Windows locked
  useEffect(() => {
    const off = window.posApi?.onSystemLock?.(() => setUnlocked(false));
    return () => off?.();
  }, []);

  // Inactivity timeout
  useEffect(() => {
    if (!unlocked || !config.enabled) return;
    lastActivity.current = Date.now();
    const touch = () => {
      lastActivity.current = Date.now();
    };
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, touch, { capture: true, passive: true });
    const timer = window.setInterval(() => {
      if (Date.now() - lastActivity.current >= config.timeoutMinutes * 60_000) setUnlocked(false);
    }, CHECK_EVERY_MS);
    return () => {
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, touch, { capture: true });
      window.clearInterval(timer);
    };
  }, [unlocked, config.enabled, config.timeoutMinutes]);

  const value = useMemo<StockLockValue>(
    () => ({
      ready,
      loadError: ready ? null : loadError,
      config,
      // Until the settings are known, treat the screens as locked (the gate shows a spinner)
      locked: !ready || (config.enabled && !unlocked),
      unlock,
      lockNow,
      refresh,
    }),
    [ready, loadError, config, unlocked, unlock, lockNow, refresh]
  );

  return <StockLockContext.Provider value={value}>{children}</StockLockContext.Provider>;
}

export const useStockLock = (): StockLockValue => useContext(StockLockContext);
