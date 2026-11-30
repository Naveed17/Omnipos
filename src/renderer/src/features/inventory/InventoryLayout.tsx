import React, { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { vendorStorage } from './vendorStorage';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  makeStyles,
  tokens,
  Subtitle1,
  Caption1,
  Button,
} from '@fluentui/react-components';
import {
  ArrowCircleUp20Regular,
  Add20Regular,
  Receipt20Regular,
  ClipboardCheckmark20Regular,
  Food20Regular,
  AlertUrgent20Regular,
  Cart20Regular,
  BoxMultipleArrowRight20Regular,
  LockClosed20Regular,
} from '@fluentui/react-icons';
import { openGrnModal } from './PurchaseBillModal';
import { StockCountDialog } from './StockCountDialog';
import { RecipeDialog } from './RecipeDialog';
import { StockAlertLimitsDialog } from './StockAlertLimitsDialog';
import { SaleEntryDialog } from './SaleEntryDialog';
import { BulkStockOutDialog, BulkStockOutPreset } from './BulkStockOutDialog';
import { loadLowStockDefault } from '@/lib/stockStatus';
import { useLicense } from '@/features/auth/LicenseModulesContext';
import { useAuth } from '@/features/auth/AuthContext';
import { PageHeader } from '@/components/win11';
import { useStockLock } from './StockLockContext';

const useStyles = makeStyles({
  layoutContainer: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    width: '100%',
    backgroundColor: tokens.colorNeutralBackground2,
    boxSizing: 'border-box',
    overflow: 'hidden',
  },

  headerWrap: {
    paddingLeft: '32px',
    paddingRight: '32px',
    flexShrink: 0,
  },
  viewTopBar: {
    padding: '18px 28px',
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.colorNeutralStroke1,
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexShrink: 0,
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.04)',
  },

  contentArea: {
    flex: 1,
    minHeight: 0,
    padding: '0 32px 32px',
    boxSizing: 'border-box',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },

  headerLeft: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  headerTitle: {
    fontWeight: 600,
    fontSize: '20px',
    color: tokens.colorNeutralForeground1,
    margin: 0,
  },
  headerSubtitle: {
    color: tokens.colorNeutralForeground2,
  },
  headerActions: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
  },
  arrowUpIcon: {
    color: tokens.colorStatusDangerForeground1,
  },
  stockOutBtn: {
    borderRadius: '8px',
    fontWeight: 600,
    fontSize: '13px',
    borderTopWidth: '1px',
    borderBottomWidth: '1px',
    borderLeftWidth: '1px',
    borderRightWidth: '1px',
    borderTopStyle: 'solid',
    borderBottomStyle: 'solid',
    borderLeftStyle: 'solid',
    borderRightStyle: 'solid',
    borderTopColor: tokens.colorNeutralStroke1,
    borderBottomColor: tokens.colorNeutralStroke1,
    borderLeftColor: tokens.colorNeutralStroke1,
    borderRightColor: tokens.colorNeutralStroke1,
  },
  stockInBtn: {
    backgroundColor: tokens.colorBrandBackground,
    color: '#FFFFFF',
    borderRadius: '8px',
    fontWeight: 600,
    fontSize: '13px',
    borderTopStyle: 'none',
    borderBottomStyle: 'none',
    borderLeftStyle: 'none',
    borderRightStyle: 'none',
    boxShadow: 'none',
  },
});

const pageMeta: Record<string, { title: string; subtitle: string }> = {
  '/inventory': {
    title: 'Inventory',
    subtitle: 'Reorder, expiring stock, losses, purchases and what is owed to suppliers',
  },
  '/inventory/dashboard': {
    title: 'Inventory',
    subtitle: 'Reorder, expiring stock, losses, purchases and what is owed to suppliers',
  },
  '/inventory/stock-in': {
    title: 'Stock in',
    subtitle: 'Receive stock against an invoice and review deliveries',
  },
  '/inventory/stock-out': {
    title: 'Stock out',
    subtitle: 'Record damage, waste and usage, and review deductions',
  },
  '/inventory/vendors': {
    title: 'Vendors',
    subtitle: 'Suppliers, contacts and amounts payable',
  },
  '/inventory/ledger': {
    title: 'Stock ledger',
    subtitle: 'Every stock movement in and out, newest first',
  },
};

export function InventoryLayout(): React.JSX.Element {
  const styles = useStyles();
  const location = useLocation();
  const navigate = useNavigate();

  const isStockInPage = location.pathname === '/inventory/stock-in';
  const isStockOutPage = location.pathname === '/inventory/stock-out';
  const meta = pageMeta[location.pathname] || pageMeta['/inventory/dashboard'];
  const [isStockCountOpen, setIsStockCountOpen] = useState(false);
  const [isRecipeOpen, setIsRecipeOpen] = useState(false);
  const [isAlertLimitsOpen, setIsAlertLimitsOpen] = useState(false);
  const [isSaleEntryOpen, setIsSaleEntryOpen] = useState(false);
  const [isBulkOutOpen, setIsBulkOutOpen] = useState(false);
  const [bulkPreset, setBulkPreset] = useState<BulkStockOutPreset | null>(null);
  // e.g. "Write off expired" on the Inventory Dashboard
  useEffect(() => {
    const preset = (location.state as any)?.bulkPreset as BulkStockOutPreset | undefined;
    if (!preset) return;
    setBulkPreset(preset);
    setIsBulkOutOpen(true);
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state]);
  const { can } = useLicense();
  const hasFastFood = can('fastfood');
  // Stock counts and recipes change stock levels directly: "Stock Corrections" permission only
  const { hasPermission } = useAuth();
  const canAdjust = hasPermission('stock_adjust');
  // Stock In / Stock Out PIN lock: stock-out dialogs wait for the PIN like the screen does
  const { locked: stockLocked, config: stockLock, lockNow } = useStockLock();
  const queryClient = useQueryClient();
  // Bumped after vendors / ledger / bills are refreshed from the database so the
  // current screen re-reads the synchronous vendor cache.
  const [vendorDataVersion, setVendorDataVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // Store-wide low-stock alert default lives in the backend settings
    loadLowStockDefault().then(() => {
      if (!cancelled) queryClient.invalidateQueries({ queryKey: ['inventory-dashboard'] });
    });
    vendorStorage.syncWithServer().then((refreshed) => {
      if (cancelled || !refreshed) return;
      setVendorDataVersion((v) => v + 1);
      queryClient.invalidateQueries({ queryKey: ['inventory-dashboard'] });
    });
    return () => {
      cancelled = true;
    };
  }, [queryClient]);

  return (
    <div className={styles.layoutContainer}>
      {/* ── Page header (Windows 11) ── */}
      <div className={styles.headerWrap}>
        <PageHeader
          title={meta.title}
          subtitle={meta.subtitle}
          actions={
            <>
              {stockLock.enabled && !stockLocked && (
                <Button appearance="subtle" icon={<LockClosed20Regular />} onClick={lockNow} title="Lock Stock In and Stock Out now">
                  Lock now
                </Button>
              )}
              <Button appearance="secondary" icon={<Receipt20Regular />} onClick={() => openGrnModal()} title="Receive delivery (GRN) (F8)">
                Receive delivery (GRN) (F8)
              </Button>
              {isStockOutPage && (
                <>
                  <Button appearance="secondary" icon={<Cart20Regular />} onClick={() => setIsSaleEntryOpen(true)} disabled={stockLocked}>
                    Sale entry
                  </Button>
                  <Button appearance="secondary" icon={<BoxMultipleArrowRight20Regular />} onClick={() => setIsBulkOutOpen(true)} disabled={stockLocked}>
                    Bulk stock out
                  </Button>
                </>
              )}
              <Button appearance="secondary" icon={<AlertUrgent20Regular />} onClick={() => setIsAlertLimitsOpen(true)}>
                Alert limits
              </Button>
              {canAdjust && (
                <Button appearance="secondary" icon={<ClipboardCheckmark20Regular />} onClick={() => setIsStockCountOpen(true)}>
                  Stock count
                </Button>
              )}
              {hasFastFood && canAdjust && (
                <Button appearance="secondary" icon={<Food20Regular />} onClick={() => setIsRecipeOpen(true)}>
                  Recipes
                </Button>
              )}
              {!isStockOutPage && (
                <Button appearance="secondary" icon={<ArrowCircleUp20Regular />} onClick={() => navigate('/inventory/stock-out')}>
                  Stock out
                </Button>
              )}
              {!isStockInPage && (
                <Button appearance="primary" icon={<Add20Regular />} onClick={() => navigate('/inventory/stock-in')}>
                  Record stock in
                </Button>
              )}
            </>
          }
        />
      </div>

      {/* ── Main Dynamic Content Area ── */}
      <div className={styles.contentArea}>
        <Outlet key={vendorDataVersion} />
      </div>

      {/* ── Sale entry (no POS terminal) & bulk stock out ── */}
      <SaleEntryDialog isOpen={isSaleEntryOpen && !stockLocked} onClose={() => setIsSaleEntryOpen(false)} />
      <BulkStockOutDialog
        isOpen={isBulkOutOpen && !stockLocked}
        preset={bulkPreset}
        onClose={() => {
          setIsBulkOutOpen(false);
          setBulkPreset(null);
        }}
      />

      {/* ── Low stock alert limits ── */}
      <StockAlertLimitsDialog isOpen={isAlertLimitsOpen} onClose={() => setIsAlertLimitsOpen(false)} />

      {/* ── Recipes / ingredient deduction ── */}
      <RecipeDialog isOpen={isRecipeOpen} onClose={() => setIsRecipeOpen(false)} />

      {/* ── Physical Stock Count ── */}
      <StockCountDialog isOpen={isStockCountOpen} onClose={() => setIsStockCountOpen(false)} />
    </div>
  );
}
