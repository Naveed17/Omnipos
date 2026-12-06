import React, { useState, useEffect, useCallback } from 'react';
import { Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { FluentSidebar } from '@/components/FluentSidebar';
import { PosCounterView } from '@/features/pos/PosCounterView';
import { KitchenView } from '@/features/kitchen/KitchenView';
import { KhataView } from '@/features/khata/KhataView';
import { InventoryLayout } from '@/features/inventory/InventoryLayout';
import { InventoryDashboardView } from '@/features/inventory/InventoryDashboardView';
import { StockInView } from '@/features/inventory/StockInView';
import { StockOutView } from '@/features/inventory/StockOutView';
import { VendorsView } from '@/features/inventory/VendorsView';
import { StockLedgerView } from '@/features/inventory/StockLedgerView';
import { ExpensesView } from '@/features/expenses/ExpensesView';
import { ReportsAnalyticsView } from '@/features/reports/ReportsAnalyticsView';
import { WebStoreView } from '@/features/web-store/WebStoreView';
import { AdminSettingsView } from '@/features/admin/AdminSettingsView';
import { ActivityLogView } from '@/features/activity/ActivityLogView';
import { ProductsCatalogView } from '@/features/catalog/ProductsCatalogView';
import { CatalogDashboardView } from '@/features/catalog/CatalogDashboardView';
import { CategoriesView } from '@/features/catalog/CategoriesView';
import { AddProductView } from '@/features/catalog/AddProductView';
import { ProductDetailsView } from '@/features/catalog/ProductDetailsView';
import { BarcodeLabelGeneratorView } from '@/features/catalog/BarcodeLabelGeneratorView';
import { QuotationsView } from '@/features/quotations/QuotationsView';
import { CustomersView } from '@/features/customers/CustomersView';
import { OrdersDirectoryView } from '@/features/orders/OrdersDirectoryView';
import { LoginView } from '@/features/auth/LoginView';
import { AuthProvider, useAuth } from '@/features/auth/AuthContext';
import { LicenseModulesProvider, useLicense } from '@/features/auth/LicenseModulesContext';
import { LicensePage } from '@/features/auth/LicensePage';
import { LicenseDisabledOverlay } from '@/features/auth/LicenseDisabledOverlay';
import { RouteAccessGate, getDefaultAccessibleRoute } from '@/components/RouteAccessGate';
import { FastFoodDashboardView } from '@/features/dashboard/FastFoodDashboardView';
import { PendingSalesResync } from '@/components/shell/PendingSalesResync';
import { PurchaseBillModal } from '@/features/inventory/PurchaseBillModal';
import { StockLockProvider, useStockLock } from '@/features/inventory/StockLockContext';
import { StockLockDialog, StockLockGate } from '@/features/inventory/StockLockGate';
import { makeStyles, Spinner, tokens } from '@fluentui/react-components';
import { RemoteAdminApp } from '@/features/remote/RemoteAdminApp';
import { OwnerPcBanner } from '@/features/admin/OwnerPcBanner';
import { AdminConnectView } from '@/features/remote/AdminConnectView';
import { startStaffSync } from '@/features/auth/staffSync';

import { getOrCreateBrowserHwid, getWebLicenseApiBase } from '@/lib/webLicense';
import { resetTenantMeta } from '@/lib/api';
import { isDeviceOrKeyRemovedError } from '@shared/licenseStatus';
import { useKeyboardNavigation } from '@/lib/keyboardNav';

function clearLocalRendererLicense(): void {
  localStorage.removeItem('omnipos_active_key');
  localStorage.removeItem('omnipos_license_key');
  localStorage.removeItem('omnipos_active_schema');
  localStorage.removeItem('omnipos_cached_modules');
  localStorage.removeItem('omnipos_business_profiles');
  localStorage.removeItem('omnipos_user_session');
  document.cookie = 'omnipos_user_session=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;';
  resetTenantMeta();
}

export interface PosLicenseGate {
  state: 'ok' | 'none' | 'blocked';
  reason?: string;
  modules?: Record<string, boolean>;
}

const useStyles = makeStyles({
  shellLayout: {
    display: 'flex',
    width: '100%',
    height: '100%',
    overflow: 'hidden',
  },
  // Windows 11 content "layer": sits on the frame / Mica next to the navigation pane,
  // with a hairline stroke and a rounded top-left corner (like Settings / File Explorer).
  mainContent: {
    flex: 1,
    minWidth: 0,
    height: '100%',
    overflow: 'hidden',
    boxSizing: 'border-box',
    backgroundColor: tokens.colorNeutralBackground2,
    borderTopLeftRadius: '8px',
    borderTopWidth: '1px',
    borderLeftWidth: '1px',
    borderTopStyle: 'solid',
    borderLeftStyle: 'solid',
    borderTopColor: tokens.colorNeutralStroke2,
    borderLeftColor: tokens.colorNeutralStroke2,
  },
  splashContainer: {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '12px',
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
    userSelect: 'none',
  },
  splashLogo: {
    width: '48px',
    height: '48px',
    borderRadius: '8px',
    background: 'linear-gradient(135deg, #FF1E3C 0%, #B30018 100%)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontWeight: 600,
    fontSize: '18px',
    color: '#FFFFFF',
  },
  splashTitle: {
    fontSize: tokens.fontSizeBase500, // Win11 "Subtitle" 20px
    fontWeight: tokens.fontWeightSemibold,
  },
  splashSubtitle: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
  },
});

function ProtectedShellLayout(): React.JSX.Element {
  const styles = useStyles();
  const { isAuthenticated } = useAuth();
  const [isGlobalGrnOpen, setIsGlobalGrnOpen] = useState(false);
  const [globalGrnVendorId, setGlobalGrnVendorId] = useState<string | undefined>();

  useEffect(() => {
    const handleOpenGrn = (e: any) => {
      setGlobalGrnVendorId(e.detail?.vendorId);
      setIsGlobalGrnOpen(true);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // Universal F8 or Alt+G to open GRN (Receive Delivery) popup from anywhere in the app
      if (e.key === 'F8' || (e.altKey && e.key.toLowerCase() === 'g')) {
        e.preventDefault();
        setIsGlobalGrnOpen((prev) => !prev);
      }
    };

    window.addEventListener('omnipos:open-grn' as any, handleOpenGrn);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('omnipos:open-grn' as any, handleOpenGrn);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return (
    <StockLockProvider>
      <div className={styles.shellLayout}>
        <PendingSalesResync />
        <FluentSidebar />
        <main className={styles.mainContent} style={{ display: 'flex', flexDirection: 'column' }}>
          <OwnerPcBanner />
          <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
            <Outlet />
          </div>
        </main>
        <GlobalReceiveDelivery
          isOpen={isGlobalGrnOpen}
          vendorId={globalGrnVendorId}
          onClose={() => {
            setIsGlobalGrnOpen(false);
            setGlobalGrnVendorId(undefined);
          }}
        />
      </div>
    </StockLockProvider>
  );
}

/**
 * Receive delivery (GRN), opened from anywhere (F8 / Alt+G), behind the stock PIN lock. Once
 * unlocked for this opening, the bill stays mounted under the PIN dialog if the lock comes back,
 * so nothing typed is lost.
 */
function GlobalReceiveDelivery({ isOpen, vendorId, onClose }: { isOpen: boolean; vendorId?: string; onClose: () => void }): React.JSX.Element {
  const { locked } = useStockLock();
  const [unlockedOnce, setUnlockedOnce] = useState(false);
  useEffect(() => {
    if (!isOpen) setUnlockedOnce(false);
    else if (!locked) setUnlockedOnce(true);
  }, [isOpen, locked]);
  return (
    <>
      <PurchaseBillModal
        isOpen={isOpen && (unlockedOnce || !locked)}
        obscured={locked}
        onClose={onClose}
        initialVendorId={vendorId}
      />
      <StockLockDialog open={isOpen && locked} onCancel={onClose} />
    </>
  );
}

function RootRedirect(): React.JSX.Element {
  const { modules } = useLicense();
  const { hasPermission } = useAuth();
  return <Navigate to={getDefaultAccessibleRoute(modules, hasPermission)} replace />;
}

type CloudAdminStatus = Awaited<ReturnType<NonNullable<Window['posApi']>['cloudAdmin']['status']>>;

/**
 * A PC connected as the owner's admin PC opens the remote console (no POS, no terminal license
 * seat); every other PC runs the POS as before.
 */
/**
 * The separate admin console is switched off: the owner's PC will run the same Omnipos as the
 * till, kept in sync, with the owner approving the till's changes. The console code stays until
 * that replaces it.
 */
const ADMIN_CONSOLE_ENABLED = false;

export default function App(): React.JSX.Element {
  // Arrow keys move between controls, Enter moves to the next field (every screen).
  useKeyboardNavigation();
  const cloudAdmin = ADMIN_CONSOLE_ENABLED && typeof window !== 'undefined' ? window.posApi?.cloudAdmin : undefined;
  const [admin, setAdmin] = useState<CloudAdminStatus | null | undefined>(cloudAdmin ? undefined : null);
  const [connecting, setConnecting] = useState(false);

  const loadAdmin = useCallback(async () => {
    if (!cloudAdmin) return;
    try {
      setAdmin(await cloudAdmin.status());
    } catch {
      setAdmin(null);
    }
  }, [cloudAdmin]);

  useEffect(() => {
    void loadAdmin();
  }, [loadAdmin]);

  if (admin === undefined) return <></>;
  if (admin?.connected) {
    return (
      <RemoteAdminApp
        status={admin}
        onDisconnected={() => {
          setConnecting(false);
          void loadAdmin();
        }}
      />
    );
  }
  if (connecting) {
    return (
      <AdminConnectView
        onBack={() => setConnecting(false)}
        onConnected={() => {
          setConnecting(false);
          void loadAdmin();
        }}
      />
    );
  }
  return <PosApp onAdminConnect={cloudAdmin ? () => setConnecting(true) : undefined} />;
}

function PosApp({ onAdminConnect }: { onAdminConnect?: () => void }): React.JSX.Element {
  const styles = useStyles();
  const [gate, setGate] = useState<PosLicenseGate | null>(null);
  const [checking, setChecking] = useState(false);

  const refreshGate = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setChecking(true);
    try {
      if (window.posApi?.license?.gate) {
        const next = await window.posApi.license.gate();
        if (next.state === 'none') {
          clearLocalRendererLicense();
        }
        setGate(next);
        if (next.state === 'ok') {
          if ((next as any).businessProfiles) {
            localStorage.setItem('omnipos_business_profiles', JSON.stringify((next as any).businessProfiles));
          }
          if (window.posApi?.getLicenseMeta) {
            try {
              const meta = await window.posApi.getLicenseMeta();
              if (meta?.key) localStorage.setItem('omnipos_active_key', meta.key);
              if (meta?.schemaId) localStorage.setItem('omnipos_active_schema', meta.schemaId);
            } catch {
              /* ignore */
            }
          }
        }
      } else {
        // WEB BROWSER MODE (e.g. running on http://localhost:5174)
        const savedKey = localStorage.getItem('omnipos_active_key');
        if (!savedKey) {
          // No license key saved -> Must show LicensePage activation screen!
          setGate({ state: 'none' });
          return;
        }

        const hwid = getOrCreateBrowserHwid();
        const apiBase = getWebLicenseApiBase();

        try {
          const res = await fetch(`${apiBase}/license/validate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: savedKey, hwid }),
          });

          if (res.status >= 500) {
            throw new Error(`Server temporary error: ${res.status}`);
          }

          const data = await res.json().catch(() => ({}));
          if (!data.valid || !res.ok) {
            if (isDeviceOrKeyRemovedError(res.status, data.code, data.error)) {
              // Key removed or device unlinked -> clear previous local key and show Add Key screen
              clearLocalRendererLicense();
              setGate({
                state: 'none',
                reason: String(data.error || '').trim() || undefined,
              });
            } else {
              setGate({
                state: 'blocked',
                reason: data.error || 'This license has been suspended by the administrator.',
              });
            }
          } else {
            if (data.schemaId) {
              localStorage.setItem('omnipos_active_schema', data.schemaId);
            }
            if (data.modules) {
              localStorage.setItem('omnipos_cached_modules', JSON.stringify(data.modules));
            }
            if (data.businessProfiles) {
              localStorage.setItem('omnipos_business_profiles', JSON.stringify(data.businessProfiles));
            }
            setGate({ state: 'ok', modules: data.modules });
          }
        } catch {
          // Network offline resilience
          setGate((prev) => prev ?? { state: 'ok' });
        }
      }
    } catch {
      setGate((prev: PosLicenseGate | null) => prev ?? { state: 'none' });
    } finally {
      if (!opts?.silent) setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refreshGate();
  }, [refreshGate]);

  // Staff accounts: keep this PC's list and the database copy (shared with the owner) in step
  useEffect(() => {
    if (gate?.state === 'ok') startStaffSync();
  }, [gate?.state]);

  // Global F5 and Ctrl+R window refresh listener across all routes
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        window.location.reload();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  // Live polling: if blocked, check every 10 seconds. If ok, periodic check every 30s.
  useEffect(() => {
    if (gate?.state !== 'blocked' && gate?.state !== 'ok') return;
    const intervalMs = gate.state === 'blocked' ? 10_000 : 30_000;
    const timerId = window.setInterval(() => {
      void refreshGate({ silent: true });
    }, intervalMs);

    return () => window.clearInterval(timerId);
  }, [gate?.state, refreshGate]);

  // Splash Loader while checking terminal license status
  if (gate === null) {
    return (
      <div className={styles.splashContainer}>
        <div className={styles.splashLogo}>O</div>
        <div className={styles.splashTitle}>Omnipos</div>
        <Spinner size="tiny" />
        <div className={styles.splashSubtitle}>Checking license…</div>
      </div>
    );
  }

  // Not activated yet -> Show License Page
  if (gate.state === 'none') {
    return <LicensePage initialNotice={gate.reason} onActivated={() => void refreshGate()} onAdminConnect={onAdminConnect} />;
  }

  // License blocked / disabled from backend -> Show Disabled Overlay
  if (gate.state === 'blocked') {
    return (
      <LicenseDisabledOverlay
        reason={gate.reason || 'Terminal license disabled by administrator.'}
        checking={checking}
        onCheck={() => void refreshGate()}
      />
    );
  }

  // License Active & Verified -> Run full OmniPos application
  return (
    <LicenseModulesProvider>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginView />} />
          <Route element={<ProtectedShellLayout />}>
            <Route path="/" element={<RootRedirect />} />

            {/* Executive Analytics Dashboard */}
            <Route
              path="/dashboard"
              element={
                <RouteAccessGate>
                  <FastFoodDashboardView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/dashboard/fastfood"
              element={
                <RouteAccessGate>
                  <FastFoodDashboardView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/dashboard/omnimart"
              element={
                <RouteAccessGate>
                  <FastFoodDashboardView />
                </RouteAccessGate>
              }
            />

            {/* Fast Food POS */}
            <Route
              path="/pos/fastfood"
              element={
                <RouteAccessGate moduleKey="fastfood">
                  <PosCounterView module="fastfood" />
                </RouteAccessGate>
              }
            />

            {/* Omnimart POS */}
            <Route
              path="/pos/omnimart"
              element={
                <RouteAccessGate moduleKey="omnimart">
                  <PosCounterView module="minimart" />
                </RouteAccessGate>
              }
            />
            <Route path="/pos/minimart" element={<Navigate to="/pos/omnimart" replace />} />

            <Route path="/pos/paint" element={<Navigate to="/pos/omnimart" replace />} />

            {/* Bills & Invoices Directory */}
            <Route
              path="/orders"
              element={
                <RouteAccessGate>
                  <OrdersDirectoryView />
                </RouteAccessGate>
              }
            />
            <Route path="/bills" element={<Navigate to="/orders" replace />} />

            {/* Kitchen Display KDS */}
            <Route
              path="/kitchen"
              element={
                <RouteAccessGate moduleKey="kitchen">
                  <KitchenView />
                </RouteAccessGate>
              }
            />

            {/* Khata Ledger */}
            <Route
              path="/khata"
              element={
                <RouteAccessGate moduleKey="khata">
                  <KhataView />
                </RouteAccessGate>
              }
            />

            {/* Customers & Returns Directory */}
            <Route
              path="/customers"
              element={
                <RouteAccessGate moduleKey="khata">
                  <CustomersView />
                </RouteAccessGate>
              }
            />

            {/* ── Inventory Hub Routes (5 Sub-routes) ── */}
            <Route
              path="/inventory"
              element={
                <RouteAccessGate moduleKey="inventory">
                  <InventoryLayout />
                </RouteAccessGate>
              }
            >
              <Route index element={<InventoryDashboardView />} />
              <Route path="dashboard" element={<InventoryDashboardView />} />
              <Route
                path="stock-in"
                element={
                  <StockLockGate screen="Stock In">
                    <StockInView />
                  </StockLockGate>
                }
              />
              <Route
                path="stock-out"
                element={
                  <StockLockGate screen="Stock Out">
                    <StockOutView />
                  </StockLockGate>
                }
              />
              <Route path="vendors" element={<VendorsView />} />
              <Route path="ledger" element={<StockLedgerView />} />
            </Route>

            {/* Expenses */}
            <Route
              path="/expenses"
              element={
                <RouteAccessGate moduleKey="expenses">
                  <ExpensesView />
                </RouteAccessGate>
              }
            />

            {/* Reports */}
            <Route
              path="/reports"
              element={
                <RouteAccessGate moduleKey="reports">
                  <ReportsAnalyticsView />
                </RouteAccessGate>
              }
            />

            {/* Products & Catalog */}
            <Route
              path="/catalog"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <CatalogDashboardView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/fastfood"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <ProductsCatalogView initialTab="fastfood" />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/omnimart"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <ProductsCatalogView initialTab="minimart" />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/categories"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <CategoriesView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/new"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <AddProductView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/edit/:id"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <AddProductView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/products/edit/:id"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <AddProductView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/products/:id"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <ProductDetailsView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/product/:id"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <ProductDetailsView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/details/:id"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <ProductDetailsView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/products/:id"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <ProductDetailsView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/product-details/:id"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <ProductDetailsView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/product-details"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <ProductDetailsView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/catalog/barcode-labels"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <BarcodeLabelGeneratorView />
                </RouteAccessGate>
              }
            />
            <Route
              path="/quotations"
              element={
                <RouteAccessGate moduleKey="catalog">
                  <QuotationsView />
                </RouteAccessGate>
              }
            />

            {/* Web Store */}
            <Route
              path="/web-store"
              element={
                <RouteAccessGate moduleKey="webStore">
                  <WebStoreView />
                </RouteAccessGate>
              }
            />

            {/* Activity log: who did what (admins) */}
            <Route
              path="/activity-log"
              element={
                <RouteAccessGate moduleKey="admin">
                  <ActivityLogView />
                </RouteAccessGate>
              }
            />

            {/* Admin Settings */}
            <Route
              path="/admin"
              element={
                <RouteAccessGate moduleKey="admin">
                  <AdminSettingsView />
                </RouteAccessGate>
              }
            />

            <Route path="*" element={<Navigate to="/pos/fastfood" replace />} />
          </Route>
        </Routes>
      </AuthProvider>
    </LicenseModulesProvider>
  );
}
