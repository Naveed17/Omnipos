import { PageHeader } from '@/components/win11';
import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  makeStyles,
  mergeClasses,
  tokens,
  Button,
  Switch,
  Caption1,
  Caption2,
  Body1,
  Body2,
  Subtitle1,
  Text,
  Label,
  Dialog,
  DialogSurface,
  DialogTitle,
  DialogBody,
  DialogActions,
  DialogContent,
  Divider,
  Badge,
  Avatar,
  ProgressBar,
  Spinner,
  Textarea,
  Checkbox,
} from '@fluentui/react-components';
import { useAppToast, useConfirmDialog } from '../../context/AppNotificationContext';
import { useUpdate } from '../../context/UpdateContext';
import { RELEASES_URL } from '@shared/releaseRepo';
import {
  BuildingShop24Regular,
  Print24Regular,
  MoneySettings24Regular,
  Save20Regular,
  Key20Regular,
  Checkmark20Filled,
  CheckmarkCircle20Filled,
  Info16Regular,
  ShieldCheckmark20Regular,
  PeopleCommunity24Regular,
  PersonAdd20Regular,
  Edit20Regular,
  Delete20Regular,
  LockClosed20Regular,
  Checkmark20Regular,
  Dismiss20Regular,
  Database24Regular,
  Database20Regular,
  ArrowDownload20Regular,
  ArrowUpload20Regular,
  ArrowSync20Regular,
  FolderOpen20Regular,
  Warning20Regular,
  ArrowClockwise20Regular,
  DocumentTableSearch20Regular,
  Location20Regular,
  Open20Regular,
  Star20Filled,
  GridKanban20Regular,
} from '@fluentui/react-icons';
import { posApi } from '@/lib/api';
import { clearAllLocalData } from '@/lib/offlineDb';
import { storage, KEYS } from '@/lib/storage';
import { CustomInput, CustomSelect } from '@/components/ui';
import { generateQrDataUrl } from '@/lib/qrCode';
import { getEffectiveGoogleQrUrl, buildGoogleUrls, isGoogleShortLink } from '@/lib/googleMapsUrl';
import { printTestReceipt, printSampleReceipt, printTestEdgesPage, generateSampleReceiptHtml } from '@/lib/receiptPrinter';
import { ReceiptLogoHeader, ReceiptLogoBottom } from '@/components/common/ReceiptLogoHeader';
import type { InvoiceLayoutItem } from '@/lib/invoiceReceipt';
import { InvoiceLayoutEditor } from './InvoiceLayoutEditor';
import {
  userStorage,
  AppUser,
  UserPermissionKey,
  ALL_PERMISSIONS,
} from '@/features/auth/userStorage';

export interface StoreSettings {
  storeName: string;
  phone: string;
  address: string;
  headerNote: string;
  footerNote: string;
  paperWidth: '80mm' | '58mm';
  printerPrintWidth?: string;
  printerShiftRight?: string;
  printerSpaceTop?: string;
  printerExtraBottom?: string;
  receiptCopies?: number;
  autoPrintOnSale?: boolean;
  autoCut: boolean;
  drawerKick: boolean;
  currency: string;
  taxPercent: number;
  paymentQrTitle?: string;
  paymentQrNumber?: string;
  paymentQrType?: 'easypaisa' | 'jazzcash' | 'raast' | 'bank' | 'upi' | 'custom';
  paymentQrImage?: string;
  showPaymentQrOnInvoice?: boolean;
  receiptLanguage?: 'english' | 'urdu' | 'bilingual';
  storeNameUrdu?: string;
  headerNoteUrdu?: string;
  footerNoteUrdu?: string;
  googleMapsUrl?: string;
  googleReviewUrl?: string;
  showGoogleMapQrOnReceipt?: boolean;
  googleQrAction?: 'review' | 'map';
  receiptPrinterName?: string;
  kotPrinterName?: string;
  silentPrint?: boolean;
  /** Customer receipt layout: 'classic' (item lines) or 'invoice' (Sr / Product / Qty / Price / Disc / Amt table) */
  receiptDesign?: 'classic' | 'invoice';
  /** Drug sale / trade license number printed under the phone (invoice design) */
  licenseNo?: string;
  /** Counter / POS code printed as "Pos: …" (invoice design); empty = the cashier's name */
  posCounterName?: string;
  /** Store logo printed at the top of the receipt (PNG data URL, resized on upload) */
  receiptLogo?: string;
  receiptLogoSize?: 'small' | 'medium' | 'large';
  /** Where the logo prints: above the name, between name and address, beside the text, or at the bottom */
  receiptLogoPosition?: 'top' | 'middle' | 'left' | 'right' | 'bottom';
  /** Logo only: leave the store name out (the logo already shows it) */
  receiptLogoOnly?: boolean;
  /** Invoice design: order and visibility of its sections (Printer and billing → Invoice layout) */
  invoiceLayout?: InvoiceLayoutItem[];
}

/** Reads an image file, puts it on white (thermal paper has no transparency) and caps it at 480 px wide. */
function readLogoFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Not an image'));
      img.onload = () => {
        const scale = Math.min(1, 480 / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(String(reader.result));
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/png'));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

const defaultSettings: StoreSettings = {
  storeName: 'Omnipos Restaurant & Cafe',
  phone: '',
  address: '',
  headerNote: 'Order Fresh • Eat Fresh',
  footerNote: 'Thank you for your visit! Goods once sold are not refundable.',
  paperWidth: '80mm',
  printerPrintWidth: 'auto',
  printerShiftRight: '0mm',
  printerSpaceTop: '0mm',
  printerExtraBottom: '0mm',
  receiptCopies: 1,
  autoPrintOnSale: true,
  autoCut: true,
  drawerKick: true,
  currency: 'PKR',
  taxPercent: 0,
  paymentQrTitle: 'Omnipos Store',
  paymentQrNumber: '',
  paymentQrType: 'raast',
  paymentQrImage: '',
  showPaymentQrOnInvoice: true,
  receiptLanguage: 'english',
  storeNameUrdu: '',
  headerNoteUrdu: 'تازہ اور معیاری اشیاء کی ضمانت',
  footerNoteUrdu: 'تشریف آوری کا شکریہ! خریدا ہوا مال واپس یا تبدیل نہیں ہو سکتا۔',
  googleMapsUrl: '',
  googleReviewUrl: '',
  showGoogleMapQrOnReceipt: false,
  googleQrAction: 'review',
  receiptPrinterName: '',
  kotPrinterName: '',
  silentPrint: true,
  receiptDesign: 'classic',
  licenseNo: '',
  posCounterName: '',
};

const ROLE_OPTIONS = [
  { value: 'cashier', label: 'Counter Cashier (Restricted Permissions)' },
  { value: 'admin', label: 'Store Manager (Full Admin Access)' },
];

import { useAdminSettingsStyles, useStyles } from './adminSettings.styles';
import { StockLockSettingsCard } from './StockLockSettingsCard';
import { CloudSyncSettingsCard } from './CloudSyncSettingsCard';
import { readTileSize, writeTileSize, type TileSize } from '@/features/pos/catalog/TileBoard';

export function AdminSettingsView(): React.JSX.Element {
  const styles = useAdminSettingsStyles();
  const { notifySuccess, notifyWarning, notifyError } = useAppToast();
  const confirmModal = useConfirmDialog();
  const [settings, setSettings] = useState<StoreSettings>(() =>
    storage.getItem<StoreSettings>(KEYS.storeSettings, defaultSettings)
  );
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [googleQrPreview, setGoogleQrPreview] = useState<string>('');
  const logoInputRef = React.useRef<HTMLInputElement>(null);

  useEffect(() => {
    const effectiveUrl = getEffectiveGoogleQrUrl(settings);
    if (effectiveUrl && effectiveUrl.trim()) {
      generateQrDataUrl(effectiveUrl.trim(), { width: 140, margin: 1 })
        .then((url) => setGoogleQrPreview(url))
        .catch(() => setGoogleQrPreview(''));
    } else {
      setGoogleQrPreview('');
    }
  }, [settings.googleMapsUrl, settings.googleReviewUrl, settings.googleQrAction]);
  const [printTestMsg, setPrintTestMsg] = useState('');
  const [installedPrinters, setInstalledPrinters] = useState<Array<{ name: string; isDefault?: boolean }>>([]);
  const [loadingPrinters, setLoadingPrinters] = useState(false);

  const fetchPrinters = async () => {
    setLoadingPrinters(true);
    try {
      const list = await posApi.getPrinters();
      setInstalledPrinters(list || []);
    } catch (err) {
      console.warn('[AdminSettings] Failed to fetch printers:', err);
    } finally {
      setLoadingPrinters(false);
    }
  };

  useEffect(() => {
    fetchPrinters();
  }, []);
  const [isLicenseOpen, setIsLicenseOpen] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const [cloudUrl, setCloudUrl] = useState('https://omni-server-seven.vercel.app');
  const [licenseMsg, setLicenseMsg] = useState('');

  const location = useLocation();

  // ── Auto Updater State ──
  const {
    currentVersion,
    progress: downloadProgress,
    progressInfo,
    isChecking,
    isDownloading,
    isReady: isUpdateReady,
    error: updateError,
    checkForUpdates,
    installUpdate,
    formatSpeed,
  } = useUpdate();

  const [updateCheckStatus, setUpdateCheckStatus] = useState<'idle' | 'checking' | 'available' | 'latest' | 'error'>('idle');

  const handleManualCheckUpdate = async () => {
    try {
      setUpdateCheckStatus('checking');
      const res = await checkForUpdates();
      if (res === 'available' || (typeof res === 'object' && res?.updateInfo)) {
        setUpdateCheckStatus('available');
        notifySuccess('New update found! Downloading installer in background...');
      } else if (typeof res === 'object' && (res as any)?.devMode) {
        setUpdateCheckStatus('latest');
        if ((res as any).updateAvailable) {
          notifyWarning((res as any).message || 'A newer release exists on GitHub.');
        } else {
          notifySuccess((res as any).message || `App is aligned with GitHub release (${(res as any).latestVersion}).`);
        }
      } else if (res === 'latest') {
        setUpdateCheckStatus('latest');
        notifySuccess(`You are already running the latest version (v${currentVersion}).`);
      } else if (typeof res === 'object' && (res as any)?.disabled) {
        setUpdateCheckStatus('idle');
        notifyWarning((res as any).error || 'Updates are available only in Windows Desktop application.');
      } else if (typeof res === 'object' && res?.error) {
        setUpdateCheckStatus('error');
        notifyError(`Update check failed: ${res.error}`);
      } else {
        setUpdateCheckStatus('latest');
        notifySuccess(`App is up to date (v${currentVersion}).`);
      }
    } catch (err: any) {
      setUpdateCheckStatus('error');
      notifyError(err?.message || 'Error occurred while checking updates.');
    } finally {
      setTimeout(() => {
        setUpdateCheckStatus((curr) => (curr === 'checking' ? 'idle' : curr));
      }, 4000);
    }
  };

  // POS tile board size (Touch layout card)
  const [tileSize, setTileSize] = useState<TileSize>(readTileSize);

  // ── Tab State ──
  const [activeTab, setActiveTab] = useState<'staff' | 'profile' | 'hardware' | 'backup' | 'updates'>(() => {
    return (location.state as any)?.tab || 'staff';
  });

  useEffect(() => {
    if ((location.state as any)?.tab) {
      setActiveTab((location.state as any).tab);
    }
  }, [location.state]);

  // ── Database Backup State ──
  const [backupStatus, setBackupStatus] = useState<{
    dbPath: string;
    dbSize: number;
    lastBackup?: string | null;
    lastBackupPath?: string | null;
    lastBackupSize?: number | null;
    isElectron: boolean;
  } | null>(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isRestoreConfirmOpen, setIsRestoreConfirmOpen] = useState(false);

  // ── Reset sales data (test / practice sales) ──
  const queryClient = useQueryClient();
  const defaultResetOpts = { restoreStock: true, expenses: true, khata: true, activityLog: true };
  const [isSalesResetOpen, setIsSalesResetOpen] = useState(false);
  const [salesResetConfirm, setSalesResetConfirm] = useState('');
  const [salesResetBusy, setSalesResetBusy] = useState(false);
  const [salesResetOpts, setSalesResetOpts] = useState(defaultResetOpts);
  const openSalesReset = () => {
    setSalesResetConfirm('');
    setSalesResetOpts(defaultResetOpts);
    setIsSalesResetOpen(true);
  };
  const handleSalesReset = async () => {
    setSalesResetBusy(true);
    setBackupMsg(null);
    try {
      const r = await posApi.resetSalesData(salesResetOpts);
      setIsSalesResetOpen(false);
      const parts = [
        `${r.orders} bills`,
        r.refunds ? `${r.refunds} returns` : null,
        salesResetOpts.expenses ? `${r.expenses} expenses` : null,
        salesResetOpts.khata ? `${r.khataEntries} khata entries` : null,
        r.drawerDays ? `${r.drawerDays} cash drawer days` : null,
      ].filter(Boolean);
      setBackupMsg({
        type: 'success',
        text:
          `Sales data reset: ${parts.join(', ')} cleared.` +
          (salesResetOpts.restoreStock ? ` Sold stock returned to ${r.productsRestocked} items.` : ' Stock kept as it is.') +
          (r.backupPath ? ` A backup was saved first: ${r.backupPath}` : ''),
      });
      await queryClient.invalidateQueries();
      await refreshBackupStatus();
    } catch (err: any) {
      setIsSalesResetOpen(false);
      setBackupMsg({ type: 'error', text: err?.message || 'Reset failed.' });
    } finally {
      setSalesResetBusy(false);
    }
  };

  const refreshBackupStatus = async () => {
    try {
      const status = await posApi.getBackupStatus();
      setBackupStatus(status);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    refreshBackupStatus();
  }, []);

  const handleCreateDbBackup = async (promptDialog: boolean = true) => {
    setBackupLoading(true);
    setBackupMsg(null);
    try {
      const res = await posApi.createBackup(promptDialog);
      if (res.ok && res.path) {
        setBackupMsg({
          type: 'success',
          text: `Database backup created successfully: ${res.path}`,
        });
        await refreshBackupStatus();
      } else if (!res.cancelled) {
        setBackupMsg({ type: 'error', text: res.error || 'Failed to create backup.' });
      }
    } catch (err: any) {
      setBackupMsg({ type: 'error', text: err.message || 'Backup failed.' });
    } finally {
      setBackupLoading(false);
    }
  };

  const handleExportJsonArchive = async () => {
    setBackupLoading(true);
    setBackupMsg(null);
    try {
      const res = await posApi.exportJsonBackup();
      if (res.ok && res.path) {
        setBackupMsg({
          type: 'success',
          text: `Complete JSON archive exported: ${res.path}`,
        });
      } else if (!res.cancelled) {
        setBackupMsg({ type: 'error', text: res.error || 'Failed to export JSON.' });
      }
    } catch (err: any) {
      setBackupMsg({ type: 'error', text: err.message || 'JSON export failed.' });
    } finally {
      setBackupLoading(false);
    }
  };

  const handleExecuteRestore = async () => {
    setIsRestoreConfirmOpen(false);
    setBackupLoading(true);
    setBackupMsg(null);
    try {
      const res = await posApi.restoreBackup();
      if (res.ok) {
        setBackupMsg({
          type: 'success',
          text: res.message || 'Database restored successfully! Please restart or reload the app.',
        });
        await refreshBackupStatus();
        if (backupStatus?.isElectron) {
          await clearAllLocalData();
        }
        setTimeout(() => {
          window.location.reload();
        }, 1500);
      } else if (!res.cancelled) {
        setBackupMsg({ type: 'error', text: res.error || 'Failed to restore database.' });
      }
    } catch (err: any) {
      setBackupMsg({ type: 'error', text: err.message || 'Restore failed.' });
    } finally {
      setBackupLoading(false);
    }
  };

  // ── User Management State ──
  const [users, setUsers] = useState<AppUser[]>(() => userStorage.getUsers());
  const [isAddUserOpen, setIsAddUserOpen] = useState(false);
  const [isEditUserOpen, setIsEditUserOpen] = useState(false);
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<AppUser | null>(null);

  // Add User Form Fields
  const [formUsername, setFormUsername] = useState('');
  const [formName, setFormName] = useState('');
  const [formRole, setFormRole] = useState<'admin' | 'cashier'>('cashier');
  const [formPassword, setFormPassword] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formPermissions, setFormPermissions] = useState<UserPermissionKey[]>([
    'pos_fastfood',
    'pos_omnimart',
  ]);
  const [userError, setUserError] = useState('');

  // Password Change Fields
  const [changePassNew, setChangePassNew] = useState('');
  const [changePassConfirm, setChangePassConfirm] = useState('');
  const [changePassError, setChangePassError] = useState('');
  const [changePassSuccess, setChangePassSuccess] = useState(false);

  const handleSave = () => {
    storage.setItem(KEYS.storeSettings, settings);
    setSaveSuccess(true);
    setTimeout(() => setSaveSuccess(false), 3000);
  };

  const handleTestPrint = async (targetType: 'receipt' | 'kot' = 'receipt') => {
    const printerLabel =
      targetType === 'receipt'
        ? settings.receiptPrinterName || 'Auto-Detected Thermal'
        : settings.kotPrinterName || settings.receiptPrinterName || 'Auto-Detected KOT';

    setPrintTestMsg(`Sending test print to ${printerLabel}…`);
    try {
      const success = await printTestReceipt(settings, targetType);
      if (success) {
        setPrintTestMsg(`✓ Test print sent to ${printerLabel}!`);
      } else {
        setPrintTestMsg(`⚠ Print failed. Check printer connection or Windows driver.`);
      }
    } catch (err: any) {
      setPrintTestMsg(`❌ Error: ${err?.message || 'Print dispatch failed'}`);
    }
    setTimeout(() => setPrintTestMsg(''), 6000);
  };

  const handlePrintSampleReceipt = async () => {
    const printerLabel = settings.receiptPrinterName || 'Windows Default Thermal Printer';
    setPrintTestMsg(`Printing sample receipt to ${printerLabel}…`);
    try {
      const success = await printSampleReceipt(settings);
      if (success) {
        setPrintTestMsg(`✓ Sample receipt sent to ${printerLabel}!`);
      } else {
        setPrintTestMsg(`⚠ Print failed. Check printer connection or Windows driver.`);
      }
    } catch (err: any) {
      setPrintTestMsg(`❌ Error: ${err?.message || 'Print dispatch failed'}`);
    }
    setTimeout(() => setPrintTestMsg(''), 6000);
  };

  const handlePrintTestEdges = async () => {
    const printerLabel = settings.receiptPrinterName || 'Windows Default Thermal Printer';
    setPrintTestMsg(`Printing edge calibration page to ${printerLabel}…`);
    try {
      const success = await printTestEdgesPage(settings);
      if (success) {
        setPrintTestMsg(`✓ Edge calibration page sent to ${printerLabel}!`);
      } else {
        setPrintTestMsg(`⚠ Print failed. Check printer connection or Windows driver.`);
      }
    } catch (err: any) {
      setPrintTestMsg(`❌ Error: ${err?.message || 'Print dispatch failed'}`);
    }
    setTimeout(() => setPrintTestMsg(''), 6000);
  };

  const handleOpenGoogleBusinessRegistration = () => {
    window.open('https://business.google.com/create', '_blank');
  };

  /** A Google Maps "Share" link (maps.app.goo.gl) is turned into the full place link it opens. */
  const resolveGoogleShareLink = React.useCallback(async (raw: string): Promise<string> => {
    const api = (window as any).posApi;
    if (!api?.resolveGoogleLink || !isGoogleShortLink(raw)) return raw;
    const res = await api.resolveGoogleLink(raw.trim());
    return res?.ok && res.url ? res.url : raw;
  }, []);

  React.useEffect(() => {
    const raw = settings.googleMapsUrl || '';
    if (!isGoogleShortLink(raw)) return;
    const t = setTimeout(() => {
      void resolveGoogleShareLink(raw).then((full) => {
        if (full !== raw) setSettings((s) => (s.googleMapsUrl === raw ? { ...s, googleMapsUrl: full } : s));
      });
    }, 500);
    return () => clearTimeout(t);
  }, [settings.googleMapsUrl, resolveGoogleShareLink]);

  const handleTestGoogleMapsUrl = async () => {
    let current = settings;
    const raw = settings.googleMapsUrl || '';
    if (isGoogleShortLink(raw)) {
      const full = await resolveGoogleShareLink(raw);
      if (full === raw) {
        notifyWarning('The short Google Maps link could not be opened. Check the internet, or paste the full link from the browser address bar.');
      } else {
        current = { ...settings, googleMapsUrl: full };
        setSettings(current);
      }
    }
    const effectiveUrl = getEffectiveGoogleQrUrl(current);
    if (!effectiveUrl) {
      notifyWarning('Please enter a Google Maps or Review URL first.');
      return;
    }
    window.open(effectiveUrl, '_blank');
  };

  const handleActivateLicense = async () => {
    if (typeof window !== 'undefined' && (window as any).posApi?.activateLicense) {
      const res = await (window as any).posApi.activateLicense(licenseKey, cloudUrl);
      setLicenseMsg(res.ok ? `Activated. Schema: ${res.schemaId}` : `Failed: ${res.error}`);
    }
  };

  // ── User Management Handlers ──
  const handleOpenAddUser = () => {
    setFormUsername('');
    setFormName('');
    setFormRole('cashier');
    setFormPassword('');
    setFormPhone('');
    setFormPermissions(['pos_fastfood', 'pos_omnimart']);
    setUserError('');
    setIsAddUserOpen(true);
  };

  const handleSaveNewUser = (e: React.FormEvent) => {
    e.preventDefault();
    setUserError('');

    if (!formUsername.trim()) {
      setUserError('Username is required.');
      return;
    }
    if (!formName.trim()) {
      setUserError('Full Name is required.');
      return;
    }
    if (!formPassword.trim() || formPassword.length < 4) {
      setUserError('Password must be at least 4 characters.');
      return;
    }
    if (formRole === 'cashier' && formPermissions.length === 0) {
      setUserError('Please grant at least one module permission to this cashier.');
      return;
    }

    try {
      userStorage.createUser({
        username: formUsername,
        name: formName,
        role: formRole,
        password: formPassword,
        permissions: formPermissions,
        phone: formPhone,
        isActive: true,
      });
      setUsers(userStorage.getUsers());
      setIsAddUserOpen(false);
    } catch (err: any) {
      setUserError(err.message || 'Failed to create user');
    }
  };

  const handleOpenEditUser = (u: AppUser) => {
    setSelectedUser(u);
    setFormName(u.name);
    setFormRole(u.role);
    setFormPhone(u.phone || '');
    setFormPermissions([...u.permissions]);
    setUserError('');
    setIsEditUserOpen(true);
  };

  const handleSaveEditUser = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser) return;
    setUserError('');

    try {
      userStorage.updateUser(selectedUser.id, {
        name: formName,
        role: formRole,
        phone: formPhone,
        permissions: formPermissions,
      });
      setUsers(userStorage.getUsers());
      setIsEditUserOpen(false);
    } catch (err: any) {
      setUserError(err.message || 'Failed to update user');
    }
  };

  const handleOpenChangePassword = (u: AppUser) => {
    setSelectedUser(u);
    setChangePassNew('');
    setChangePassConfirm('');
    setChangePassError('');
    setChangePassSuccess(false);
    setIsChangePasswordOpen(true);
  };

  const handleSaveChangePassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser) return;
    setChangePassError('');

    if (!changePassNew.trim() || changePassNew.length < 4) {
      setChangePassError('New password must be at least 4 characters.');
      return;
    }
    if (changePassNew !== changePassConfirm) {
      setChangePassError('Passwords do not match.');
      return;
    }

    const ok = userStorage.changePassword(selectedUser.id, changePassNew);
    if (ok) {
      setChangePassSuccess(true);
      setUsers(userStorage.getUsers());
      setTimeout(() => {
        setIsChangePasswordOpen(false);
      }, 1200);
    } else {
      setChangePassError('Failed to change password.');
    }
  };

  const handleDeleteUser = async (u: AppUser) => {
    if (u.username === 'admin') {
      notifyWarning('The primary Store Administrator account cannot be deleted.');
      return;
    }
    const ok = await confirmModal({
      title: 'Delete User Account',
      message: `Are you sure you want to delete user "${u.username}" (${u.name})? This user will no longer be able to log in.`,
      confirmLabel: 'Delete User',
      intent: 'danger',
    });
    if (ok) {
      try {
        userStorage.deleteUser(u.id);
        setUsers(userStorage.getUsers());
        notifySuccess(`User "${u.username}" deleted successfully.`);
      } catch (err: any) {
        notifyError(err.message || 'Failed to delete user');
      }
    }
  };

  const handleToggleUserStatus = (u: AppUser) => {
    try {
      userStorage.updateUser(u.id, { isActive: !u.isActive });
      setUsers(userStorage.getUsers());
      notifySuccess(`User "${u.username}" status updated.`);
    } catch (err: any) {
      notifyError(err.message || 'Failed to update user status');
    }
  };

  return (
    <div className={styles.container}>
      {/* ── Page header (Windows 11): one accent command per tab ── */}
      <PageHeader
        title="Settings"
        subtitle="Staff, store details, receipts, printers, backups and updates"
        actions={
          activeTab === 'staff' ? (
            <Button appearance="primary" icon={<PersonAdd20Regular />} onClick={handleOpenAddUser}>
              Add staff
            </Button>
          ) : activeTab === 'updates' ? null : (
            <Button
              appearance="primary"
              icon={saveSuccess ? <Checkmark20Filled /> : <Save20Regular />}
              onClick={handleSave}
            >
              {saveSuccess ? 'Saved' : 'Save changes'}
            </Button>
          )
        }
      />

      {/* ── Settings body: section list on the left, content on the right (Windows 11 Settings) ── */}
      <div className={styles.settingsBody}>
      {/* ── Section list ─────────────────────────────────── */}
      <nav className={styles.tabNavContainer} aria-label="Settings sections">
        <button
          type="button"
          onClick={() => setActiveTab('staff')}
          aria-current={activeTab === 'staff' ? 'page' : undefined}
          className={mergeClasses(styles.tabButton, activeTab === 'staff' && styles.tabButtonActive)}
        >
          <PeopleCommunity24Regular className={mergeClasses(styles.tabIcon, activeTab === 'staff' && styles.tabIconActive)} />
          <span>Staff</span>
          <Badge
            appearance="tint"
            color="brand"
            className={activeTab === 'staff' ? styles.tabBadgeActive : styles.tabBadge}
          >
            {users.length} {users.length === 1 ? 'user' : 'users'}
          </Badge>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('profile')}
          aria-current={activeTab === 'profile' ? 'page' : undefined}
          className={mergeClasses(styles.tabButton, activeTab === 'profile' && styles.tabButtonActive)}
        >
          <BuildingShop24Regular className={mergeClasses(styles.tabIcon, activeTab === 'profile' && styles.tabIconActive)} />
          <span>Store profile</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('hardware')}
          aria-current={activeTab === 'hardware' ? 'page' : undefined}
          className={mergeClasses(styles.tabButton, activeTab === 'hardware' && styles.tabButtonActive)}
        >
          <Print24Regular className={mergeClasses(styles.tabIcon, activeTab === 'hardware' && styles.tabIconActive)} />
          <span>Printer and billing</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('backup')}
          aria-current={activeTab === 'backup' ? 'page' : undefined}
          className={mergeClasses(styles.tabButton, activeTab === 'backup' && styles.tabButtonActive)}
        >
          <Database24Regular className={mergeClasses(styles.tabIcon, activeTab === 'backup' && styles.tabIconActive)} />
          <span>Backup</span>
          <Badge
            appearance="tint"
            color="success"
            className={activeTab === 'backup' ? styles.tabBadgeActive : styles.tabBadge}
          >
            SQLite WAL
          </Badge>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('updates')}
          aria-current={activeTab === 'updates' ? 'page' : undefined}
          className={mergeClasses(styles.tabButton, activeTab === 'updates' && styles.tabButtonActive)}
        >
          <ArrowSync20Regular className={mergeClasses(styles.tabIcon, activeTab === 'updates' && styles.tabIconActive)} />
          <span>Updates</span>
          {isUpdateReady ? (
            <Badge appearance="filled" color="success">
              Ready
            </Badge>
          ) : isDownloading ? (
            <Badge appearance="tint" color="brand">
              Downloading
            </Badge>
          ) : (
            <Badge
              appearance="tint"
              color="brand"
              className={activeTab === 'updates' ? styles.tabBadgeActive : styles.tabBadge}
            >
              v{currentVersion}
            </Badge>
          )}
        </button>
      </nav>

      <div className={styles.settingsContent}>
      {/* ── TAB 1: Staff, Cashiers & Permissions Management (Full Width) ── */}
      {activeTab === 'staff' && (
        <div className={styles.card}>
          <div className={mergeClasses(styles.cardHeader, styles.cardHeaderBetween)}>
            <div className={styles.headerFlex}>
              <div className={mergeClasses(styles.cardIconBox, styles.cardIconBoxRed)}>
                <PeopleCommunity24Regular className={styles.icon20} />
              </div>
              <div className={styles.headerTextCol}>
                <div className={styles.headerTitleRow}>
                  <Body1 className={styles.headerTitle}>
                    Staff and permissions
                  </Body1>
                  <Badge appearance="tint" color="brand" className={styles.headerBadge}>
                    {users.length} {users.length === 1 ? 'user' : 'users'}
                  </Badge>
                </div>
                <Caption1 className={styles.headerSubtitle}>
                  Create cashier logins, set module access permissions, and manage staff passwords
                </Caption1>
              </div>
            </div>

          </div>

          <div className={styles.tableWrapper}>
            <table className={styles.userTable}>
              <thead>
                <tr>
                  <th className={styles.th}>Staff Member</th>
                  <th className={styles.th}>Username</th>
                  <th className={styles.th}>Role</th>
                  <th className={styles.th}>Status</th>
                  <th className={styles.th}>Allowed Modules</th>
                  <th className={mergeClasses(styles.th, styles.thRight)}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className={styles.tableRow}>
                    <td className={styles.td}>
                      <div className={styles.userCell}>
                        <Avatar name={u.name} size={32} color={u.role === 'admin' ? 'brand' : 'colorful'} />
                        <div>
                          <span className={styles.userName}>
                            {u.name}
                          </span>
                          {u.phone && (
                            <span className={styles.userPhone}>
                              {u.phone}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className={styles.td}>
                      <span className={styles.usernamePill}>
                        {u.username}
                      </span>
                    </td>

                    <td className={styles.td}>
                      <Badge
                        appearance="tint"
                        color={u.role === 'admin' ? 'danger' : 'informative'}
                        className={styles.roleBadge}
                      >
                        {u.role}
                      </Badge>
                    </td>

                    <td className={styles.td}>
                      <button
                        type="button"
                        onClick={() => handleToggleUserStatus(u)}
                        className={styles.statusToggleBtn}
                        title="Click to toggle status"
                      >
                        <span className={u.isActive ? styles.statusDotActive : styles.statusDotInactive} />
                        <span className={u.isActive ? styles.statusTextActive : styles.statusTextInactive}>
                          {u.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </button>
                    </td>

                    <td className={styles.td}>
                      {u.role === 'admin' ? (
                        <Badge appearance="outline" color="success">
                          Full Access (All Modules)
                        </Badge>
                      ) : (
                        <div className={styles.permissionsBadgeRow}>
                          <Badge appearance="tint" color="brand" className={styles.permissionsCountBadge}>
                            {u.permissions.length} Allowed
                          </Badge>
                          <span className={styles.permissionsListText}>
                            ({u.permissions.map((p) => p.replace('pos_', '').toUpperCase()).join(', ')})
                          </span>
                        </div>
                      )}
                    </td>

                    <td className={mergeClasses(styles.td, styles.tdRight)}>
                      <div className={styles.actionBtnsRow}>
                        <Button
                          size="small"
                          appearance="subtle"
                          icon={<Key20Regular />}
                          onClick={() => handleOpenChangePassword(u)}
                          title="Change Password"
                          aria-label="Change Password"
                        />

                        <Button
                          size="small"
                          appearance="subtle"
                          icon={<Edit20Regular />}
                          onClick={() => handleOpenEditUser(u)}
                          title="Edit Permissions"
                          aria-label="Edit Permissions"
                        />

                        {u.username !== 'admin' && (
                          <Button
                            size="small"
                            appearance="subtle"
                            icon={<Delete20Regular className={styles.deleteIcon} />}
                            onClick={() => handleDeleteUser(u)}
                            title="Delete Cashier"
                            aria-label="Delete Cashier"
                          />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Stock In / Stock Out PIN lock (saved on its own, not with Save changes) */}
      {activeTab === 'staff' && <StockLockSettingsCard />}

      {/* ── TAB 2: Store Profile & Receipts ── */}
      {activeTab === 'profile' && (
        <div className={styles.grid}>
          {/* CARD 1: Store Profile & Receipt Branding (wide card, fields in two columns) */}
          <div className={mergeClasses(styles.card, styles.cardWide)}>
            <div className={styles.cardHeader}>
              <div className={styles.cardIconBox}>
                <BuildingShop24Regular className={styles.icon20} />
              </div>
              <div className={styles.headerTextCol}>
                <Body1 className={styles.headerTitle}>
                  Store profile
                </Body1>
                <Caption1 className={styles.headerSubtitle}>
                  Appears at the top of every customer receipt
                </Caption1>
              </div>
            </div>

            <div className={styles.cardBody}>
              <div className={styles.fieldGrid}>
              <CustomInput
                label="Store / Restaurant Name"
                value={settings.storeName}
                onChange={(e) => setSettings({ ...settings, storeName: e.target.value })}
                placeholder="e.g. Omnipos Fast Food"
              />

              <CustomInput
                label="Contact Phone Number"
                value={settings.phone}
                onChange={(e) => setSettings({ ...settings, phone: e.target.value })}
                placeholder="+92 300 1234567"
              />

              <CustomInput
                label="Store Address"
                value={settings.address}
                onChange={(e) => setSettings({ ...settings, address: e.target.value })}
                placeholder="Shop #12, Commercial Area"
              />

              <CustomInput
                label="Receipt Header Slogan"
                value={settings.headerNote}
                onChange={(e) => setSettings({ ...settings, headerNote: e.target.value })}
                placeholder="Order Fresh • Eat Fresh"
              />

              <CustomInput
                label="License No (optional)"
                value={settings.licenseNo || ''}
                onChange={(e) => setSettings({ ...settings, licenseNo: e.target.value })}
                placeholder="e.g. 05-352-0105-125113P"
              />

              <CustomInput
                label="POS / counter code (optional)"
                value={settings.posCounterName || ''}
                onChange={(e) => setSettings({ ...settings, posCounterName: e.target.value })}
                placeholder="e.g. SRV"
              />
              </div>
              <Divider style={{ margin: '14px 0 12px 0' }} />

              {/* Store logo: on receipts, invoices and the other printed documents */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '16px' }}>
                <Label style={{ fontSize: '13px', fontWeight: 600 }}>Store logo (optional)</Label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  {settings.receiptLogo && (
                    <img
                      src={settings.receiptLogo}
                      alt="Store logo"
                      style={{ width: '64px', height: '64px', objectFit: 'contain', border: '1px solid #E2E8F0', borderRadius: '6px', background: '#FFFFFF' }}
                    />
                  )}
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/bmp,image/gif"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      try {
                        const dataUrl = await readLogoFile(file);
                        setSettings((prev) => ({ ...prev, receiptLogo: dataUrl }));
                      } catch {
                        notifyError('Could not read this image. Try a PNG or JPG file.');
                      }
                    }}
                  />
                  <Button size="small" onClick={() => logoInputRef.current?.click()}>
                    {settings.receiptLogo ? 'Change logo' : 'Upload logo'}
                  </Button>
                  {settings.receiptLogo && (
                    <>
                      <div style={{ minWidth: '150px' }}>
                        <CustomSelect
                          label="Logo size"
                          value={settings.receiptLogoSize || 'medium'}
                          onChange={(val) => setSettings({ ...settings, receiptLogoSize: val as 'small' | 'medium' | 'large' })}
                          options={[
                            { value: 'small', label: 'Small' },
                            { value: 'medium', label: 'Medium' },
                            { value: 'large', label: 'Large' },
                          ]}
                        />
                      </div>
                      <Button size="small" appearance="subtle" onClick={() => setSettings({ ...settings, receiptLogo: '' })}>
                        Remove logo
                      </Button>
                    </>
                  )}
                </div>
                {settings.receiptLogo && (
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: '16px', flexWrap: 'wrap', marginTop: '4px' }}>
                    <div style={{ minWidth: '260px', flex: 1 }}>
                      <CustomSelect
                        label="Logo position"
                        value={settings.receiptLogoPosition || 'top'}
                        onChange={(val) => setSettings({ ...settings, receiptLogoPosition: val as StoreSettings['receiptLogoPosition'] })}
                        options={[
                          { value: 'top', label: 'Top: logo, then store name' },
                          { value: 'middle', label: 'Under the store name' },
                          { value: 'left', label: 'Left of the store name' },
                          { value: 'right', label: 'Right of the store name' },
                          { value: 'bottom', label: 'Bottom: under the footer lines' },
                        ]}
                      />
                    </div>
                    <Switch
                      label="Logo only (hide store name)"
                      checked={!!settings.receiptLogoOnly}
                      onChange={(_, d) => setSettings({ ...settings, receiptLogoOnly: d.checked })}
                    />
                  </div>
                )}
                <Caption1 style={{ color: 'rgba(128, 128, 128, 0.85)' }}>
                  Choose where the logo prints and whether the store name prints with it. A black and white logo prints clearest on thermal paper.
                </Caption1>
              </div>
              <Caption1 style={{ display: 'block', color: 'rgba(128, 128, 128, 0.85)' }}>
                Receipt design, footer lines, print language and paper are in Printer and billing.
              </Caption1>

            </div>
          </div>

          {/* CARD: Digital Payment & Scan-to-Pay QR Code */}
          <div className={styles.card}>
            <div className={styles.cardHeader}>
              <div className={styles.cardIconBox}>
                <MoneySettings24Regular className={styles.icon20} />
              </div>
              <div className={styles.headerTextCol}>
                <Body1 className={styles.headerTitle}>
                  Scan-to-pay QR code
                </Body1>
                <Caption1 className={styles.headerSubtitle}>
                  Print Raast / EasyPaisa / JazzCash / Bank QR code on customer bills
                </Caption1>
              </div>
            </div>

            <div className={styles.cardBody}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <Body2 style={{ fontWeight: 600 }}>Print Payment QR on Invoices</Body2>
                <Switch
                  checked={settings.showPaymentQrOnInvoice ?? true}
                  onChange={(_, data) => setSettings({ ...settings, showPaymentQrOnInvoice: data.checked })}
                />
              </div>

              <CustomSelect
                label="Payment Provider / Gateway"
                value={settings.paymentQrType || 'raast'}
                onChange={(val) => setSettings({ ...settings, paymentQrType: val as any })}
                options={[
                  { value: 'raast', label: 'Raast (Instant Interbank Transfer)' },
                  { value: 'easypaisa', label: 'EasyPaisa Mobile Account' },
                  { value: 'jazzcash', label: 'JazzCash Mobile Account' },
                  { value: 'bank', label: 'Commercial Bank Account (IBAN)' },
                  { value: 'custom', label: 'Custom UPI / QR' },
                ]}
              />

              <CustomInput
                label="Account Title (Beneficiary Name)"
                value={settings.paymentQrTitle || ''}
                onChange={(e) => setSettings({ ...settings, paymentQrTitle: e.target.value })}
                placeholder="e.g. Omnipos Retail / Ahmed Khan"
              />

              <CustomInput
                label="Account / Phone / IBAN Number"
                value={settings.paymentQrNumber || ''}
                onChange={(e) => setSettings({ ...settings, paymentQrNumber: e.target.value })}
                placeholder="e.g. 0300 1234567 or PK36MEZN000..."
              />

              <div>
                <Label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: '4px' }}>
                  Custom QR Image (Optional)
                </Label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      const reader = new FileReader();
                      reader.onload = (evt) => {
                        setSettings({ ...settings, paymentQrImage: evt.target?.result as string });
                      };
                      reader.readAsDataURL(file);
                    }
                  }}
                  style={{ fontSize: '12px' }}
                />
                {settings.paymentQrImage && (
                  <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <img
                      src={settings.paymentQrImage}
                      alt="Payment QR"
                      style={{ width: '60px', height: '60px', objectFit: 'contain', border: '1px solid #ccc', borderRadius: '6px' }}
                    />
                    <Button
                      size="small"
                      appearance="subtle"
                      onClick={() => setSettings({ ...settings, paymentQrImage: '' })}
                    >
                      Remove Image
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* CARD: Google Business Profile & Google Maps */}
          <div className={styles.card}>
            <div className={styles.cardHeader}>
              <div className={styles.cardIconBox} style={{ background: '#EEF2FF', color: '#4F46E5' }}>
                <Location20Regular className={styles.icon20} />
              </div>
              <div className={styles.headerTextCol}>
                <Body1 className={styles.headerTitle}>Google Business Profile &amp; Maps</Body1>
                <Caption1 className={styles.headerSubtitle}>
                  List your business on Google Maps &amp; print Google Review QR codes on customer receipts
                </Caption1>
              </div>
            </div>

            <div className={styles.cardBody}>
              {/* Step 1: Guided Onboarding Callout Banner */}
              <div
                style={{
                  padding: '14px 16px',
                  backgroundColor: tokens.colorNeutralBackground2,
                  border: '1px solid #E2E8F0',
                  borderRadius: '8px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '12px',
                }}
              >
                <div style={{ maxWidth: '460px' }}>
                  <Text weight="bold" size={300} style={{ color: tokens.colorNeutralForeground1, display: 'block' }}>
                    List your business on Google Maps
                  </Text>
                  <Caption1 style={{ color: tokens.colorNeutralForeground2, display: 'block', marginTop: '4px', lineHeight: '1.4' }}>
                    Apni dukan ko Google Maps par muft register karein taakay naye local customers aap ko easily find kar sakein aur receipts par QR code scan kar ke 5-star Google review de sakein.
                  </Caption1>
                </div>
                <Button
                  appearance="secondary"
                  icon={<Open20Regular />}
                  onClick={handleOpenGoogleBusinessRegistration}
                >
                  Register on Google Maps
                </Button>
              </div>

              <Divider style={{ margin: '14px 0 10px 0' }} />

              {/* Toggle: Print Google QR on Receipts */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <div>
                  <Body2 style={{ fontWeight: 600, color: tokens.colorNeutralForeground1 }}>Print Google Review / Maps QR on Receipts</Body2>
                  <Caption1 style={{ color: tokens.colorNeutralForeground2, display: 'block' }}>
                    Customers can scan this QR from thermal bill or invoice to leave a review or view location
                  </Caption1>
                </div>
                <Switch
                  checked={settings.showGoogleMapQrOnReceipt ?? false}
                  onChange={(_, data) => setSettings({ ...settings, showGoogleMapQrOnReceipt: data.checked })}
                />
              </div>

              {/* Google Maps URL Input */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end' }}>
                  <div style={{ flex: 1 }}>
                    <CustomInput
                      label="Google Maps / Shop Location Link (URL)"
                      value={settings.googleMapsUrl || ''}
                      onChange={(e) => setSettings({ ...settings, googleMapsUrl: e.target.value })}
                      placeholder="e.g. https://maps.app.goo.gl/... or https://www.google.com/maps/place/..."
                    />
                  </div>
                  <Button
                    appearance="outline"
                    onClick={handleTestGoogleMapsUrl}
                    disabled={!settings.googleMapsUrl?.trim() && !settings.googleReviewUrl?.trim()}
                    style={{ height: '36px', marginBottom: '1px', whiteSpace: 'nowrap' }}
                  >
                    {settings.googleQrAction === 'map' ? 'Test Location Link' : 'Test Review Modal'}
                  </Button>
                </div>
                <Caption2 style={{ color: tokens.colorNeutralForeground2 }}>
                  Tip: Google Maps app ya browser mein apni shop open kar ke &quot;Share&quot; link yahan paste karein.
                </Caption2>
              </div>

              {/* QR Code Action Type Selector */}
              <CustomSelect
                label="QR Code Purpose on Receipts"
                value={settings.googleQrAction || 'review'}
                onChange={(val) => setSettings({ ...settings, googleQrAction: val as any })}
                options={[
                  { value: 'review', label: 'Rate & Review us on Google (Direct 5-Star Review Modal)' },
                  { value: 'map', label: 'Locate us on Google Maps (Store Navigation & Directions)' },
                ]}
              />

              {/* Optional Custom Review Link Override */}
              {settings.googleQrAction === 'review' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '2px' }}>
                  <CustomInput
                    label="Direct Google Review Link (Optional Override)"
                    value={settings.googleReviewUrl || ''}
                    onChange={(e) => setSettings({ ...settings, googleReviewUrl: e.target.value })}
                    placeholder="e.g. https://search.google.com/local/writereview?placeid=... or https://g.page/r/.../review"
                  />
                  <Caption2 style={{ color: tokens.colorNeutralForeground2 }}>
                    Agar Google Business Profile ka direct &quot;Ask for reviews&quot; link hai to yahan paste karein. Khali chhorne par Google Maps link se direct review modal generate hoga.
                  </Caption2>
                </div>
              )}

              {/* Live Preview Box */}
              {(settings.googleMapsUrl || settings.googleReviewUrl) && googleQrPreview && (
                <div
                  style={{
                    marginTop: '10px',
                    padding: '14px',
                    background: tokens.colorNeutralBackground2,
                    borderRadius: '8px',
                    border: '1px dashed #CBD5E1',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '16px',
                  }}
                >
                  <img
                    src={googleQrPreview}
                    alt="Google QR Preview"
                    style={{
                      width: '84px',
                      height: '84px',
                      background: '#FFF',
                      padding: '4px',
                      borderRadius: '6px',
                      border: '1px solid #E2E8F0',
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                      <Badge appearance="tint" color="success">
                        Live Receipt QR Preview
                      </Badge>
                      <Badge appearance="outline" color={settings.googleQrAction === 'map' ? 'brand' : 'warning'}>
                        {settings.googleQrAction === 'map' ? 'Action: Store Location' : 'Action: 5-Star Review Modal'}
                      </Badge>
                    </div>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: tokens.colorNeutralForeground1 }}>
                      {settings.googleQrAction === 'map'
                        ? 'Locate us on Google Maps (Directions & Navigation)'
                        : 'Rate & Review us on Google (Direct 5-Star Review Dialog)'}
                    </div>
                    <div style={{ fontSize: '11px', color: tokens.colorNeutralForeground2, marginTop: '3px' }}>
                      {settings.googleQrAction === 'map'
                        ? 'Customer thermal receipt ya invoice se scan kare ga to seedha aap ki dukan ka Google Map navigation open hoga.'
                        : 'Customer thermal receipt ya invoice se scan kare ga to seedha 5-Star review write modal pop-up open hoga.'}
                    </div>
                    <div
                      style={{
                        fontSize: '10.5px',
                        color: tokens.colorBrandForeground1,
                        marginTop: '6px',
                        fontFamily: 'monospace',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        background: 'rgba(0,0,0,0.04)',
                        padding: '3px 6px',
                        borderRadius: '4px',
                      }}
                      title={getEffectiveGoogleQrUrl(settings)}
                    >
                      Target: {getEffectiveGoogleQrUrl(settings)}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* CARD: Touch layout (POS tile board size) */}
          <div className={styles.card}>
            <div className={styles.cardHeader}>
              <div className={styles.cardIconBox}>
                <GridKanban20Regular className={styles.icon20} />
              </div>
              <div className={styles.headerTextCol}>
                <Body1 className={styles.headerTitle}>Touch layout</Body1>
                <Caption1 className={styles.headerSubtitle}>
                  Size of the category and item tiles on the POS tile board
                </Caption1>
              </div>
            </div>
            <div className={styles.cardBody}>
              <div
                role="radiogroup"
                aria-label="Tile size"
                style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}
              >
                {(
                  [
                    ['S', 'Small', 'More tiles, 6 per row'],
                    ['M', 'Medium', 'Default, 5 per row'],
                    ['L', 'Large', 'Big touch targets, 4 per row'],
                  ] as [TileSize, string, string][]
                ).map(([key, label, hint]) => {
                  const active = tileSize === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        setTileSize(key);
                        writeTileSize(key);
                      }}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        gap: '2px',
                        padding: '10px 12px',
                        borderRadius: '6px',
                        border: active ? '2px solid currentColor' : '1px solid rgba(128,128,128,0.35)',
                        background: 'transparent',
                        color: 'inherit',
                        font: 'inherit',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ fontSize: '14px', fontWeight: 600 }}>
                        {key} · {label}
                      </span>
                      <span style={{ fontSize: '12px', opacity: 0.7 }}>{hint}</span>
                    </button>
                  );
                })}
              </div>
              <Caption1 style={{ display: 'block', marginTop: '8px', opacity: 0.75 }}>
                Applies at once on this computer. On a narrow window the board uses fewer columns automatically.
              </Caption1>
            </div>
          </div>

          {/* Database Engine Info */}
          <div className={styles.card}>
            <div className={styles.cardHeader}>
              <div className={styles.cardIconBox}>
                <ShieldCheckmark20Regular className={styles.icon20} />
              </div>
              <div className={styles.headerTextCol}>
                <Body1 className={styles.headerTitle}>
                  Database
                </Body1>
                <Caption1 className={styles.headerSubtitle}>
                  Local storage resilience and cloud synchronization
                </Caption1>
              </div>
            </div>

            <div className={styles.cardBody}>
              <div className={styles.engineCard}>
                <Body2 className={styles.engineTitle}>
                  SQLite WAL (Write-Ahead Logging) Mode Active
                </Body2>
                <Caption1 className={styles.engineSubtitle}>
                  All store preferences, orders, products, inventory transactions, and staff accounts are committed locally to SQLite instantly with zero network latency.
                </Caption1>
                <div className={styles.engineStatusRow}>
                  <span className={styles.engineDot} />
                  <span className={styles.engineReadyText}>
                    Local Database Healthy &amp; Ready
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 3: Hardware, Thermal Printer & Taxes ── */}
      {activeTab === 'hardware' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Main 2-Column Section: Printer Settings (Left) & Live Receipt Preview (Right) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1.4fr) minmax(320px, 380px)',
              gap: '20px',
              alignItems: 'start',
            }}
          >
            {/* LEFT CARD: Printer Configuration (exact reference design) */}
            <div className={styles.card} style={{ padding: '24px' }}>
              {/* Header */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px' }}>
                <Print24Regular style={{ fontSize: '22px' }} />
                <span style={{ fontSize: '18px', fontWeight: 700 }}>Printer</span>
              </div>
              <div style={{ fontSize: '13px', color: 'rgba(128, 128, 128, 0.9)', marginBottom: '20px' }}>
                Receipts print straight to this printer, with no print dialog.
              </div>

              {/* Receipt printer selector */}
              <div style={{ marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: '8px' }}>
                  <div style={{ flex: 1 }}>
                    <CustomSelect
                      label="Receipt printer"
                      value={settings.receiptPrinterName || ''}
                      onChange={(val) => setSettings({ ...settings, receiptPrinterName: val })}
                      options={[
                        { value: '', label: 'Windows default printer' },
                        ...installedPrinters.map((p) => ({
                          value: p.name,
                          label: `${p.name}${p.isDefault ? ' [System Default]' : ''}`,
                        })),
                      ]}
                    />
                  </div>
                  <Button
                    appearance="subtle"
                    icon={<ArrowClockwise20Regular />}
                    onClick={fetchPrinters}
                    title="Refresh Printer List"
                    disabled={loadingPrinters}
                  />
                </div>
                <div style={{ fontSize: '11.5px', color: 'rgba(128, 128, 128, 0.85)', marginTop: '4px' }}>
                  {(() => {
                    const roll = settings.paperWidth === '58mm' ? '58 x 210' : '80 x 210';
                    const printable =
                      settings.printerPrintWidth && settings.printerPrintWidth !== 'auto'
                        ? settings.printerPrintWidth
                        : settings.paperWidth === '58mm'
                          ? '48 mm'
                          : '72.1 mm';
                    return `Windows driver: Thermal Paper(${roll}), prints ${printable}. Receipts print at full size.`;
                  })()}
                </div>
              </div>

              {/* Receipt design: classic item lines, or the pharmacy-style invoice table */}
              <div style={{ marginBottom: '16px' }}>
                <CustomSelect
                  label="Receipt design"
                  value={settings.receiptDesign || 'classic'}
                  onChange={(val) => setSettings({ ...settings, receiptDesign: val as 'classic' | 'invoice' })}
                  options={[
                    { value: 'classic', label: 'Classic (item lines)' },
                    { value: 'invoice', label: 'Invoice (Sr / Product / Qty / Price / Disc / Amt table)' },
                  ]}
                />
                {settings.receiptDesign === 'invoice' && settings.receiptLanguage === 'urdu' && (
                  <div style={{ fontSize: '11.5px', color: 'rgba(128, 128, 128, 0.85)', marginTop: '4px' }}>
                    Urdu receipts keep the classic layout. Choose English or Bilingual to print the invoice.
                  </div>
                )}
              </div>

              {/* Invoice design: drag sections into any order, hide the ones not wanted */}
              {settings.receiptDesign === 'invoice' && settings.receiptLanguage !== 'urdu' && (
                <InvoiceLayoutEditor
                  value={settings.invoiceLayout}
                  onChange={(next) => setSettings((prev) => ({ ...prev, invoiceLayout: next }))}
                />
              )}

              {/* Footer lines: one per row, printed at the bottom of the receipt */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <Label htmlFor="receipt-footer-note" style={{ fontSize: '13px', fontWeight: 600 }}>
                    Receipt footer lines
                  </Label>
                  <Button
                    size="small"
                    appearance="subtle"
                    onClick={() =>
                      setSettings({
                        ...settings,
                        footerNote: [
                          'Fridge items are not returnable.',
                          'Medicine & Non-Medicines Items are returnable within 3 days with receipt.',
                          'Thanks for your visit.',
                        ].join('\n'),
                      })
                    }
                  >
                    Use pharmacy lines
                  </Button>
                </div>
                <Textarea
                  id="receipt-footer-note"
                  value={settings.footerNote}
                  onChange={(_, d) => setSettings({ ...settings, footerNote: d.value })}
                  placeholder={'Fridge items are not returnable.\nThanks for your visit.'}
                  resize="vertical"
                  rows={4}
                />
                <Caption1 style={{ color: 'rgba(128, 128, 128, 0.85)' }}>
                  Write each line on its own row; it prints the same way at the bottom of the receipt. Save changes to keep it.
                </Caption1>
              </div>

              {/* Receipt print language (and the Urdu text it prints) */}
              <div style={{ marginBottom: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                <Text weight="semibold" size={300}>Receipt Print Language / رسید کی زبان</Text>
                {settings.receiptLanguage && settings.receiptLanguage !== 'english' && (
                  <Badge appearance="tint" color="success">
                    {settings.receiptLanguage === 'urdu' ? 'اردو رسید فعال ہے' : 'Bilingual Active'}
                  </Badge>
                )}
              </div>

              <CustomSelect
                label="Thermal Print Language"
                value={settings.receiptLanguage || 'english'}
                onChange={(val) => setSettings({ ...settings, receiptLanguage: val as any })}
                options={[
                  { value: 'english', label: 'English (Standard LTR Receipt)' },
                  { value: 'urdu', label: 'اردو (Full Urdu Receipt - RTL)' },
                  { value: 'bilingual', label: 'Bilingual (English + اردو دونوں)' },
                ]}
              />

              {(settings.receiptLanguage === 'urdu' || settings.receiptLanguage === 'bilingual') && (
                <div style={{ marginTop: '12px', padding: '12px', background: tokens.colorNeutralBackground2, borderRadius: '8px', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <Text weight="semibold" size={200} style={{ color: tokens.colorNeutralForeground2 }}>
                    اردو رسید کے لیے اضافی معلومات (اختیاری):
                  </Text>

                  <div className={styles.fieldGrid}>
                  <CustomInput
                    label="دکان کا نام (اردو میں)"
                    value={settings.storeNameUrdu || ''}
                    onChange={(e) => setSettings({ ...settings, storeNameUrdu: e.target.value })}
                    placeholder="مثلاً: المدینہ سپر مارٹ اینڈ کیفے"
                  />

                  <CustomInput
                    label="اردو ہیڈر سلوگن (Header Slogan)"
                    value={settings.headerNoteUrdu || ''}
                    onChange={(e) => setSettings({ ...settings, headerNoteUrdu: e.target.value })}
                    placeholder="مثلاً: تازہ اور معیاری اشیاء کی ضمانت"
                  />

                  <CustomInput
                    label="اردو فوٹر پالیسی نوٹ (Footer Note)"
                    value={settings.footerNoteUrdu || ''}
                    onChange={(e) => setSettings({ ...settings, footerNoteUrdu: e.target.value })}
                    placeholder="مثلاً: تشریف آوری کا شکریہ! خریدا ہوا مال واپس نہیں ہو سکتا۔"
                  />
                  </div>
                </div>
              )}
              </div>

              {/* Row 1: Paper roll & Print width (this computer) */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
                <div>
                  <CustomSelect
                    label="Paper roll"
                    value={settings.paperWidth || '80mm'}
                    onChange={(val) => setSettings({ ...settings, paperWidth: val as '80mm' | '58mm' })}
                    options={[
                      { value: '80mm', label: '80 mm roll' },
                      { value: '58mm', label: '58 mm roll' },
                    ]}
                  />
                </div>
                <div>
                  <CustomSelect
                    label="Print width (this computer)"
                    value={settings.printerPrintWidth || 'auto'}
                    onChange={(val) => setSettings({ ...settings, printerPrintWidth: val })}
                    options={[
                      { value: 'auto', label: 'Auto (72 mm, or what the printer prints)' },
                      { value: '80mm', label: '80 mm' },
                      { value: '72mm', label: '72 mm' },
                      { value: '68mm', label: '68 mm' },
                      { value: '58mm', label: '58 mm' },
                      { value: '48mm', label: '48 mm' },
                      { value: '44mm', label: '44 mm' },
                    ]}
                  />
                </div>
              </div>

              {/* Row 2: Shift right (this computer) & Space at top (this computer) */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
                <div>
                  <CustomSelect
                    label="Shift right (this computer)"
                    value={settings.printerShiftRight || '0mm'}
                    onChange={(val) => setSettings({ ...settings, printerShiftRight: val })}
                    options={[
                      { value: '0mm', label: 'None' },
                      { value: '1mm', label: '1 mm' },
                      { value: '2mm', label: '2 mm' },
                      { value: '3mm', label: '3 mm' },
                      { value: '4mm', label: '4 mm' },
                      { value: '5mm', label: '5 mm' },
                      { value: '-1mm', label: '-1 mm' },
                      { value: '-2mm', label: '-2 mm' },
                    ]}
                  />
                </div>
                <div>
                  <CustomSelect
                    label="Space at top (this computer)"
                    value={settings.printerSpaceTop || '0mm'}
                    onChange={(val) => setSettings({ ...settings, printerSpaceTop: val })}
                    options={[
                      { value: '0mm', label: 'None' },
                      { value: '2mm', label: '2 mm' },
                      { value: '4mm', label: '4 mm' },
                      { value: '6mm', label: '6 mm' },
                      { value: '8mm', label: '8 mm' },
                      { value: '10mm', label: '10 mm' },
                    ]}
                  />
                </div>
              </div>

              {/* Row 3: Extra paper at bottom (this computer) */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '12px' }}>
                <div>
                  <CustomSelect
                    label="Extra paper at bottom (this computer)"
                    value={settings.printerExtraBottom || '0mm'}
                    onChange={(val) => setSettings({ ...settings, printerExtraBottom: val })}
                    options={[
                      { value: '0mm', label: 'None (usual)' },
                      { value: '5mm', label: '5 mm' },
                      { value: '10mm', label: '10 mm' },
                      { value: '15mm', label: '15 mm' },
                      { value: '20mm', label: '20 mm' },
                      { value: '25mm', label: '25 mm' },
                      { value: '30mm', label: '30 mm' },
                    ]}
                  />
                </div>
                <div />
              </div>

              {/* Help / Guidance paragraph */}
              <div style={{ fontSize: '11.5px', color: 'rgba(128, 128, 128, 0.85)', lineHeight: 1.5, marginBottom: '20px' }}>
                Text cut on the right: choose a smaller width. Cut on the left: shift right. First line too close to the top: add space at top. Last line cut by the cutter, or you want a longer slip: add paper at the bottom. Print the test page to check. These are saved for this computer's printer only.
              </div>

              {/* Copies after each sale */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '20px' }}>
                <div>
                  <CustomSelect
                    label="Copies after each sale"
                    value={String(settings.receiptCopies || 1)}
                    onChange={(val) => setSettings({ ...settings, receiptCopies: parseInt(val, 10) || 1 })}
                    options={[
                      { value: '1', label: '1 copy' },
                      { value: '2', label: '2 copies' },
                      { value: '3', label: '3 copies' },
                    ]}
                  />
                </div>
                <div />
              </div>

              {/* Print automatically switch */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '12px 0',
                  borderTop: '1px solid rgba(128,128,128,0.15)',
                  borderBottom: '1px solid rgba(128,128,128,0.15)',
                  marginBottom: '20px',
                }}
              >
                <div>
                  <div style={{ fontSize: '13.5px', fontWeight: 600 }}>Print automatically after each sale</div>
                  <div style={{ fontSize: '12px', color: 'rgba(128, 128, 128, 0.85)', marginTop: '2px' }}>
                    Off: print from POS with the printer button (Print last bill).
                  </div>
                </div>
                <Switch
                  checked={settings.autoPrintOnSale !== false}
                  onChange={(_, d) => setSettings({ ...settings, autoPrintOnSale: d.checked })}
                />
              </div>

              {/* Hardware options: Auto cut & Cash Drawer */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '20px' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid rgba(128,128,128,0.2)',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Auto Paper Cut</div>
                    <div style={{ fontSize: '10.5px', color: 'rgba(128,128,128,0.8)' }}>Full cut after bill</div>
                  </div>
                  <Switch
                    checked={settings.autoCut}
                    onChange={(_, d) => setSettings({ ...settings, autoCut: d.checked })}
                  />
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid rgba(128,128,128,0.2)',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Kick Cash Drawer</div>
                    <div style={{ fontSize: '10.5px', color: 'rgba(128,128,128,0.8)' }}>24V pulse on checkout</div>
                  </div>
                  <Switch
                    checked={settings.drawerKick}
                    onChange={(_, d) => setSettings({ ...settings, drawerKick: d.checked })}
                  />
                </div>
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <Button
                  appearance="secondary"
                  onClick={handlePrintSampleReceipt}
                  style={{ padding: '8px 18px', fontWeight: 600 }}
                >
                  Print sample receipt
                </Button>
                <Button
                  appearance="secondary"
                  onClick={handlePrintTestEdges}
                  style={{ padding: '8px 18px', fontWeight: 600 }}
                >
                  Test page (edges)
                </Button>
                {printTestMsg && (
                  <Caption1
                    style={{
                      color: printTestMsg.startsWith('✓')
                        ? '#107C41'
                        : printTestMsg.startsWith('❌')
                          ? '#D13438'
                          : '#0078D4',
                      fontWeight: 600,
                    }}
                  >
                    {printTestMsg}
                  </Caption1>
                )}
              </div>
            </div>

            {/* RIGHT CARD: Live Receipt Preview (matching reference screenshot) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: '13px', fontWeight: 600, color: 'rgba(128, 128, 128, 0.9)' }}>
                Preview ({settings.paperWidth === '58mm' ? '58 mm roll' : '80 mm roll'})
              </div>
              {settings.receiptDesign === 'invoice' && settings.receiptLanguage !== 'urdu' && (
                <iframe
                  title="Invoice receipt preview"
                  srcDoc={generateSampleReceiptHtml(settings, googleQrPreview)}
                  tabIndex={-1}
                  style={{
                    width: settings.paperWidth === '58mm' ? '230px' : '310px',
                    height: '640px',
                    border: '1px solid #E2E8F0',
                    borderRadius: '8px',
                    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.08)',
                    background: '#FFFFFF',
                    padding: '14px 10px',
                    boxSizing: 'content-box',
                  }}
                />
              )}
              <div
                style={{
                  display: settings.receiptDesign === 'invoice' && settings.receiptLanguage !== 'urdu' ? 'none' : undefined,
                  backgroundColor: '#FFFFFF',
                  color: '#000000',
                  borderRadius: '8px',
                  border: '1px solid #E2E8F0',
                  boxShadow: '0 4px 12px rgba(0, 0, 0, 0.08)',
                  padding: '24px 22px',
                  width: '100%',
                  maxWidth: settings.paperWidth === '58mm' ? '280px' : '360px',
                  fontFamily: 'Arial, "Segoe UI", Tahoma, sans-serif',
                  boxSizing: 'border-box',
                }}
              >
                {/* Store Name & Info */}
                <div style={{ textAlign: 'center', marginBottom: '8px' }}>
                  <ReceiptLogoHeader
                    settings={settings}
                    name={
                      <>
                        <div style={{ fontSize: '17px', fontWeight: 900, color: '#000000', letterSpacing: '0.2px' }}>
                          {settings.storeName || 'Al-Jannat Sweets & Bakers'}
                        </div>
                        {settings.storeNameUrdu && (
                          <div
                            style={{
                              fontSize: '15px',
                              fontWeight: 800,
                              color: '#000000',
                              fontFamily: 'Urdu Typesetting, Tahoma, sans-serif',
                              marginTop: '2px',
                            }}
                          >
                            {settings.storeNameUrdu}
                          </div>
                        )}
                      </>
                    }
                    rest={
                      <>
                        {settings.address && (
                          <div style={{ fontSize: '11px', color: '#111111', fontWeight: 600, marginTop: '3px' }}>
                            {settings.address}
                          </div>
                        )}
                        {settings.phone && (
                          <div style={{ fontSize: '11px', color: '#111111', fontWeight: 600 }}>
                            {settings.phone}
                          </div>
                        )}
                      </>
                    }
                  />
                </div>

                <div style={{ borderBottom: '1px dashed #666', margin: '8px 0' }} />

                {/* Bill Meta */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '11px',
                    fontWeight: 700,
                    color: '#000',
                  }}
                >
                  <span>Bill #I-0123</span>
                  <span style={{ fontWeight: 800 }}>PAID</span>
                </div>
                <div style={{ fontSize: '10px', color: '#444', fontWeight: 600, marginTop: '2px' }}>
                  24-Nov-2026, 11:05 am
                </div>

                <div style={{ borderBottom: '1px dashed #666', margin: '8px 0' }} />

                {/* Sample Items */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12px', color: '#000' }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                      <span>Gulab Jamun (1/2 Kg)</span>
                      <span>600</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#444' }}>
                      <span>1 × 600</span>
                      <span
                        style={{
                          fontFamily: 'Urdu Typesetting, Tahoma, sans-serif',
                          fontSize: '12px',
                          color: '#000',
                          fontWeight: 700,
                        }}
                      >
                        گلاب جامن
                      </span>
                    </div>
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                      <span>Cake Rusk</span>
                      <span>450</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#444' }}>
                      <span>500 g × 900</span>
                      <span
                        style={{
                          fontFamily: 'Urdu Typesetting, Tahoma, sans-serif',
                          fontSize: '12px',
                          color: '#000',
                          fontWeight: 700,
                        }}
                      >
                        کیک رس
                      </span>
                    </div>
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                      <span>Coca-Cola 500ml</span>
                      <span>240</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#444' }}>
                      <span>2 × 120</span>
                      <span />
                    </div>
                  </div>
                </div>

                <div style={{ borderBottom: '1px dashed #666', margin: '8px 0' }} />

                {/* Totals */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '16px',
                    fontWeight: 900,
                    color: '#000',
                    margin: '4px 0',
                  }}
                >
                  <span>TOTAL</span>
                  <span>Rs. 1,290</span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '11.5px',
                    fontWeight: 700,
                    color: '#000',
                    marginTop: '2px',
                  }}
                >
                  <span>Paid by Cash</span>
                  <span>1,500</span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '11.5px',
                    fontWeight: 700,
                    color: '#000',
                  }}
                >
                  <span>Change</span>
                  <span>210</span>
                </div>

                <div style={{ borderBottom: '1px dashed #666', margin: '8px 0' }} />

                {/* Footer Note */}
                <div
                  style={{
                    textAlign: 'center',
                    fontSize: '11px',
                    fontWeight: 600,
                    color: '#222',
                    marginTop: '6px',
                  }}
                >
                  {settings.footerNote || 'Serving quality with a smile. Thank you!'}
                </div>
                <ReceiptLogoBottom settings={settings} />

                {/* QR Code */}
                {googleQrPreview && (
                  <div style={{ textAlign: 'center', marginTop: '8px' }}>
                    <img
                      src={googleQrPreview}
                      alt="QR Preview"
                      style={{ width: '85px', height: '85px', display: 'block', margin: '0 auto' }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* CARD: Billing, Taxes & Currency (accessible below printer settings) */}
          <div className={styles.card} style={{ maxWidth: '500px' }}>
            <div className={styles.cardHeader}>
              <div className={styles.cardIconBox}>
                <MoneySettings24Regular className={styles.icon20} />
              </div>
              <div className={styles.headerTextCol}>
                <Body1 className={styles.headerTitle}>Currency and tax</Body1>
                <Caption1 className={styles.headerSubtitle}>
                  Currency symbol and tax calculations at checkout
                </Caption1>
              </div>
            </div>

            <div className={styles.cardBody}>
              <CustomInput
                label="Currency Symbol"
                value={settings.currency}
                onChange={(e) => setSettings({ ...settings, currency: e.target.value })}
                placeholder="PKR"
              />

              <div>
                <CustomInput
                  label="Sales Tax / GST Rate (%)"
                  type="number"
                  value={String(settings.taxPercent)}
                  onChange={(e) => setSettings({ ...settings, taxPercent: parseFloat(e.target.value) || 0 })}
                  placeholder="0"
                />
                <Caption2 className={styles.taxHelper}>
                  <Info16Regular className={styles.icon12} />
                  Set to 0 if item prices already include tax
                </Caption2>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 4: Database Backup & Recovery (SQLite & JSON) ── */}
      {activeTab === 'backup' && (
        <div className={styles.tabColumnContainer}>
          <CloudSyncSettingsCard />
          {/* Top Status Card */}
          <div className={styles.card}>
            <div className={mergeClasses(styles.cardHeader, styles.cardHeaderBetween)}>
              <div className={styles.headerFlex}>
                <div className={mergeClasses(styles.cardIconBox, styles.cardIconBoxGreen)}>
                  <Database24Regular className={styles.icon20} />
                </div>
                <div className={styles.headerTextCol}>
                  <div className={styles.headerTitleRow}>
                    <Body1 className={styles.headerTitle}>
                      Local database and backups
                    </Body1>
                    <Badge appearance="tint" color="success">
                      SQLite 3 (WAL Mode Active)
                    </Badge>
                  </div>
                  <Caption1 className={styles.headerSubtitle}>
                    Your business data is stored locally on this machine with immediate atomic writes.
                  </Caption1>
                </div>
              </div>

              <Button
                appearance="outline"
                size="small"
                icon={<ArrowSync20Regular />}
                onClick={refreshBackupStatus}
                className={styles.headerActionBtn}
              >
                Refresh Database Status
              </Button>
            </div>

            <div className={mergeClasses(styles.cardBody, styles.cardBodyGap14)}>
              <div className={styles.dbStatusGrid}>
                <div>
                  <Caption1 className={styles.mutedBlockCaption}>
                    Active Database File:
                  </Caption1>
                  <Text size={300} weight="bold" className={styles.monoBreakText}>
                    {backupStatus?.dbPath || 'Loading...'}
                  </Text>
                </div>

                <div>
                  <Caption1 className={styles.mutedBlockCaption}>
                    Database File Size:
                  </Caption1>
                  <Text size={300} weight="bold" className={styles.blueBoldText}>
                    {backupStatus?.dbSize ? `${(backupStatus.dbSize / (1024 * 1024)).toFixed(2)} MB` : 'Calculating...'}
                  </Text>
                </div>

                <div>
                  <Caption1 className={styles.mutedBlockCaption}>
                    Last Backup Created:
                  </Caption1>
                  <Text size={300} weight="bold" className={backupStatus?.lastBackup ? styles.greenBoldText : styles.mutedBoldText}>
                    {backupStatus?.lastBackup ? new Date(backupStatus.lastBackup).toLocaleString() : 'No backup taken yet'}
                  </Text>
                </div>
              </div>

              {backupMsg && (
                <div className={backupMsg.type === 'success' ? styles.backupSuccessBanner : styles.backupDangerBanner}>
                  {backupMsg.type === 'success' ? <Checkmark20Regular /> : <Warning20Regular />}
                  <span>{backupMsg.text}</span>
                </div>
              )}

              {!backupStatus?.isElectron && (
                <div style={{
                  marginTop: '12px',
                  padding: '12px 16px',
                  backgroundColor: tokens.colorPaletteBlueBackground2,
                  border: '1px solid #BFDBFE',
                  borderRadius: '8px',
                  fontSize: '12.5px',
                  color: '#1E40AF',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px'
                }}>
                  <Info16Regular style={{ fontSize: '18px', flexShrink: 0 }} />
                  <span>
                    <strong>Browser Mode (IndexedDB):</strong> You are currently using the web browser interface. For 100% native offline SQLite backups and restores (<code>.db</code> / <code>.dbbackup</code>), please open the <strong>Omnipos Windows Desktop Application</strong> (run <code>npm run dev:electron</code> or launch Omnipos from Desktop).
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Backup & Restore Action Grid */}
          <div className={styles.backupGrid}>
            {/* Card 1: SQLite Full Backup */}
            <div className={styles.backupActionCard}>
              <div className={styles.cardColGap8}>
                <div className={styles.cardHeaderBetween}>
                  <div className={mergeClasses(styles.cardIconBox, styles.cardIconBoxBlue)}>
                    <ArrowDownload20Regular className={styles.icon20} />
                  </div>
                  <Badge appearance="filled" color="success">Recommended</Badge>
                </div>
                <Body1 className={styles.boldTitle15}>
                  1-Click Full System Backup (.zip)
                </Body1>
                <Caption1 className={styles.mutedTextLineHeight}>
                  Creates a full package (.zip) of your entire POS system, containing both the active SQLite database and all product images/media on disk. Legacy .db format is also supported.
                </Caption1>
              </div>

              <div className={styles.btnStackCol}>
                <Button
                  appearance="primary"
                  icon={<ArrowDownload20Regular />}
                  disabled={backupLoading}
                  onClick={() => handleCreateDbBackup(true)}
                  className={styles.primaryBlueBtn}
                >
                  {backupLoading ? 'Backing up...' : 'Save Full Backup (.zip)'}
                </Button>
                <Button
                  appearance="subtle"
                  size="small"
                  disabled={backupLoading}
                  onClick={() => handleCreateDbBackup(false)}
                >
                  Quick Save to Local Backups Folder
                </Button>
              </div>
            </div>

            {/* Card 2: JSON Archive Export */}
            <div className={styles.backupActionCard}>
              <div className={styles.cardColGap8}>
                <div className={styles.cardHeaderBetween}>
                  <div className={mergeClasses(styles.cardIconBox, styles.cardIconBoxPurple)}>
                    <DocumentTableSearch20Regular className={styles.icon20} />
                  </div>
                  <Badge appearance="tint" color="brand">Universal Archive</Badge>
                </div>
                <Body1 className={styles.boldTitle15}>
                  Export Complete JSON Archive (.json)
                </Body1>
                <Caption1 className={styles.mutedTextLineHeight}>
                  Exports all tables as a readable and portable JSON archive. Useful for custom analytics, third-party audits, or cross-platform migrations.
                </Caption1>
              </div>

              <div className={styles.btnWrapTop10}>
                <Button
                  appearance="outline"
                  icon={<DocumentTableSearch20Regular />}
                  disabled={backupLoading}
                  onClick={handleExportJsonArchive}
                  className={styles.fullWidthMediumBtn}
                >
                  Export Data as JSON (.json)
                </Button>
              </div>
            </div>

            {/* Card 3: Database Restore */}
            <div className={styles.backupActionCard}>
              <div className={styles.cardColGap8}>
                <div className={styles.cardHeaderBetween}>
                  <div className={mergeClasses(styles.cardIconBox, styles.cardIconBoxOrange)}>
                    <ArrowUpload20Regular className={styles.icon20} />
                  </div>
                  <Badge appearance="tint" color="danger">Restore Safeguard</Badge>
                </div>
                <Body1 className={styles.boldTitle15}>
                  Restore System from Backup (.zip / .db)
                </Body1>
                <Caption1 className={styles.mutedTextLineHeight}>
                  Restore from a full backup package (.zip) or database file (.db). Automatically restores all database data and restores all product images.
                </Caption1>
              </div>

              <div className={styles.btnWrapTop10}>
                <Button
                  appearance="outline"
                  icon={<ArrowUpload20Regular />}
                  disabled={backupLoading}
                  onClick={() => setIsRestoreConfirmOpen(true)}
                  className={styles.restoreAmberBtn}
                >
                  Restore System (.zip / .db)...
                </Button>
              </div>
            </div>

            {/* Card 4: Reset sales data (test sales) */}
            <div className={styles.backupActionCard}>
              <div className={styles.cardColGap8}>
                <div className={styles.cardHeaderBetween}>
                  <div className={mergeClasses(styles.cardIconBox, styles.cardIconBoxRed)}>
                    <ArrowClockwise20Regular className={styles.icon20} />
                  </div>
                  <Badge appearance="tint" color="danger">Admin only</Badge>
                </div>
                <Body1 className={styles.boldTitle15}>Reset sales data</Body1>
                <Caption1 className={styles.mutedTextLineHeight}>
                  Start from zero after test sales: clears bills, returns, profit reports, expenses, cash drawer, customer khata
                  balances and the activity log. Items, prices, stock receipts and suppliers stay. A backup is saved first.
                </Caption1>
              </div>

              <div className={styles.btnWrapTop10}>
                <Button
                  appearance="outline"
                  icon={<ArrowClockwise20Regular />}
                  disabled={backupLoading || salesResetBusy}
                  onClick={openSalesReset}
                  className={styles.restoreAmberBtn}
                >
                  Reset sales data...
                </Button>
              </div>
            </div>
          </div>

          {/* Help Tip Banner */}
          <div className={styles.helpTipBanner}>
            <Info16Regular className={styles.blueInfoIcon} />
            <Caption1 className={styles.helpTipText}>
              <strong>Best Practice for Point of Sale Safety:</strong> It is strongly recommended to copy your backup file to an external USB flash drive or cloud-synced folder (such as OneDrive or Google Drive) at least once a week or before updating software.
            </Caption1>
          </div>
        </div>
      )}

      {/* ── TAB 5: Software Updates & GitHub Releases ────────── */}
      {activeTab === 'updates' && (
        <div className={styles.card}>
          <div className={mergeClasses(styles.cardHeader, styles.cardHeaderBetween)}>
            <div className={styles.headerFlex}>
              <div className={mergeClasses(styles.cardIconBox, styles.cardIconBoxRed)}>
                <ArrowDownload20Regular className={styles.icon20} />
              </div>
              <div className={styles.headerTextCol}>
                <div className={styles.headerTitleRow}>
                  <Body1 className={styles.headerTitle}>
                    Software updates
                  </Body1>
                  <Badge appearance="tint" color="brand">
                    v{currentVersion}
                  </Badge>
                </div>
                <Caption1 className={styles.headerSubtitle}>
                  Stay up to date with the latest features, security patches, and performance optimizations
                </Caption1>
              </div>
            </div>

            {isDownloading ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Spinner size="extra-tiny" />
                <Caption1 style={{ color: tokens.colorNeutralForeground2, fontWeight: 600 }}>
                  Downloading update in background…
                </Caption1>
              </div>
            ) : isUpdateReady ? (
              <Badge appearance="filled" color="success">
                Update Ready
              </Badge>
            ) : (
              <Button
                appearance="primary"
                icon={<ArrowSync20Regular />}
                disabled={isChecking}
                onClick={handleManualCheckUpdate}
                className={mergeClasses(styles.primaryRedButton, styles.headerActionBtn)}
              >
                {isChecking ? 'Checking…' : 'Check for Updates'}
              </Button>
            )}
          </div>

          <div className={styles.cardBody}>
            {/* Version & Channel Information Banner */}
            <div className={styles.updateStatusBanner}>
              <div>
                <div style={{ fontWeight: 600, fontSize: '15px', color: tokens.colorNeutralForeground1, marginBottom: '4px' }}>
                  Current Installed Version
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span className={styles.updateVersionTag}>v{currentVersion}</span>
                  <Caption1 style={{ color: tokens.colorNeutralForeground2 }}>
                    Release Channel: <strong>Production (GitHub Releases)</strong>
                  </Caption1>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    fontSize: '13px',
                    fontWeight: 600,
                    color: tokens.colorBrandForeground1,
                    textDecoration: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  View Releases on GitHub ↗
                </a>
              </div>
            </div>

            {/* Downloading State Progress Card */}
            {isDownloading && (
              <div className={styles.updateProgressBarBox}>
                <div className={styles.updateProgressMeta}>
                  <span style={{ fontWeight: 600 }}>
                    {progressInfo.phase === 'starting'
                      ? 'Initializing secure download…'
                      : progressInfo.label
                        ? `Downloading installer: ${progressInfo.label}`
                        : 'Downloading update package…'}
                  </span>
                  <span style={{ fontWeight: 600, color: tokens.colorBrandForeground1 }}>
                    {downloadProgress}%
                  </span>
                </div>
                <ProgressBar
                  value={downloadProgress / 100}
                  color="brand"
                  thickness="large"
                />
                <div className={styles.updateProgressMeta} style={{ fontSize: '11px' }}>
                  <span>
                    Speed: {progressInfo.bytesPerSecond > 0 ? formatSpeed(progressInfo.bytesPerSecond) : 'Connecting…'}
                  </span>
                  <span>Full NSIS Windows installer package</span>
                </div>
              </div>
            )}

            {/* Update Ready Banner */}
            {isUpdateReady && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '16px 20px',
                  borderRadius: tokens.borderRadiusMedium,
                  backgroundColor: tokens.colorStatusSuccessBackground1,
                  border: '1px solid #86EFAC',
                  gap: '16px',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <CheckmarkCircle20Filled style={{ color: tokens.colorStatusSuccessForeground1, fontSize: '24px' }} />
                  <div>
                    <div style={{ fontWeight: 600, color: '#15803D', fontSize: '14px' }}>
                      Update Downloaded &amp; Ready to Apply!
                    </div>
                    <div style={{ fontSize: '12px', color: '#166534', marginTop: '2px' }}>
                      The new software release has been downloaded and verified. Click the button to restart and complete the upgrade.
                    </div>
                  </div>
                </div>

                <Button
                  appearance="primary"
                  icon={<ArrowSync20Regular />}
                  onClick={installUpdate}
                  className={styles.updateInstallBtn}
                >
                  Restart &amp; Install Update
                </Button>
              </div>
            )}

            {/* Error Banner */}
            {updateError && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '14px 18px',
                  borderRadius: tokens.borderRadiusMedium,
                  backgroundColor: tokens.colorStatusDangerBackground1,
                  border: '1px solid #FCA5A5',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', color: tokens.colorStatusDangerForeground1 }}>
                  <Warning20Regular />
                  <span style={{ fontSize: '13px', fontWeight: 600 }}>{updateError}</span>
                </div>
                <Button size="small" appearance="subtle" onClick={handleManualCheckUpdate}>
                  Retry
                </Button>
              </div>
            )}

            {/* Status explanation & information cards */}
            <div className={styles.backupGrid} style={{ marginTop: '8px' }}>
              <div className={styles.backupActionCard}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                    <ArrowSync20Regular style={{ color: tokens.colorBrandForeground1 }} />
                    <Body1 style={{ fontWeight: 600 }}>Automated Background Updates</Body1>
                  </div>
                  <Caption1 style={{ color: tokens.colorNeutralForeground2, lineHeight: 1.6 }}>
                    Omnipos automatically checks for updates silently in the background every 4 hours. When a new release tag is created on GitHub, the installer is staged without interrupting your POS cashier operations.
                  </Caption1>
                </div>
              </div>

              <div className={styles.backupActionCard}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                    <ShieldCheckmark20Regular style={{ color: tokens.colorStatusSuccessForeground1 }} />
                    <Body1 style={{ fontWeight: 600 }}>Data Safety Guarantee</Body1>
                  </div>
                  <Caption1 style={{ color: tokens.colorNeutralForeground2, lineHeight: 1.6 }}>
                    Upgrades will never wipe or reset your SQLite database, local products, sales records, customer khatas, or store configuration. All business records remain completely intact.
                  </Caption1>
                </div>
              </div>
            </div>

            {/* Help Tip Banner */}
            <div className={styles.helpTipBanner}>
              <Info16Regular className={styles.blueInfoIcon} />
              <Caption1 className={styles.helpTipText}>
                <strong>Publishing New Releases:</strong> Bump <code>version</code> in <code>package.json</code>, commit, then push a matching tag (e.g. <code>git tag v1.0.21</code> + <code>git push origin v1.0.21</code>). GitHub Actions builds and publishes <code>Omnipos-Setup.exe</code>, its blockmap and <code>latest.yml</code> to <code>{RELEASES_URL}</code>.
              </Caption1>
            </div>
          </div>
        </div>
      )}
      </div>
      </div>

      {/* ── MODAL: Restore Database Confirmation Dialog ────── */}
      <Dialog open={isRestoreConfirmOpen} onOpenChange={(_, d) => setIsRestoreConfirmOpen(d.open)}>
        <DialogSurface className={styles.dialogSurface460}>
          <DialogBody>
            <DialogTitle>
              <div className={styles.restoreModalHeader}>
                <div className={styles.restoreIconBox}>
                  <ArrowUpload20Regular style={{ fontSize: '20px' }} />
                </div>
                <div className={styles.restoreHeaderTexts}>
                  <span className={styles.restoreModalTitle}>Restore System from Backup</span>
                  <span className={styles.restoreModalSubtitle}>
                    Replace active database &amp; product images from backup archive (.zip / .db)
                  </span>
                </div>
              </div>
            </DialogTitle>

            <DialogContent className={styles.dialogContentCol12}>
              <div className={styles.restoreWarningCard}>
                <div className={styles.restoreWarningCardHeader}>
                  <Warning20Regular style={{ fontSize: '18px' }} />
                  <span>Important: Replacement Warning</span>
                </div>
                <div className={styles.restoreWarningText}>
                  Restoring will overwrite your current SQLite database and product media files with the selected backup file. Any transactions recorded after that backup was created will be permanently replaced.
                </div>
                <div className={styles.restoreFeaturesList}>
                  <div className={styles.restoreFeatureItem}>
                    <CheckmarkCircle20Filled style={{ color: tokens.colorStatusSuccessForeground1, fontSize: 15 }} />
                    <span><strong>Database Tables:</strong> Products, categories, orders, customers &amp; khatas</span>
                  </div>
                  <div className={styles.restoreFeatureItem}>
                    <CheckmarkCircle20Filled style={{ color: tokens.colorStatusSuccessForeground1, fontSize: 15 }} />
                    <span><strong>Media Assets:</strong> All saved product images &amp; menu photos</span>
                  </div>
                </div>
              </div>

              <div className={styles.restoreSafetyBox}>
                <ShieldCheckmark20Regular className={styles.restoreSafetyIcon} />
                <span>
                  <strong>Automated Safety Net:</strong> A pre-restore snapshot of your current database will be saved automatically before replacement begins.
                </span>
              </div>
            </DialogContent>

            <DialogActions className={styles.restoreActionsRow}>
              <Button
                appearance="secondary"
                onClick={() => setIsRestoreConfirmOpen(false)}
                className={styles.restoreCancelBtn}
              >
                Cancel
              </Button>
              <Button
                appearance="primary"
                icon={<ArrowUpload20Regular />}
                className={styles.restoreProceedBtn}
                onClick={handleExecuteRestore}
              >
                Proceed &amp; Choose Backup File (.zip / .db)
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* ── MODAL: Reset sales data ────── */}
      <Dialog open={isSalesResetOpen} onOpenChange={(_, d) => !salesResetBusy && setIsSalesResetOpen(d.open)}>
        <DialogSurface className={styles.dialogSurface460}>
          <DialogBody>
            <DialogTitle>
              <div className={styles.restoreModalHeader}>
                <div className={styles.restoreIconBox}>
                  <ArrowClockwise20Regular style={{ fontSize: '20px' }} />
                </div>
                <div className={styles.restoreHeaderTexts}>
                  <span className={styles.restoreModalTitle}>Reset sales data</span>
                  <span className={styles.restoreModalSubtitle}>For clearing test sales before the shop starts for real</span>
                </div>
              </div>
            </DialogTitle>

            <DialogContent className={styles.dialogContentCol12}>
              <div className={styles.restoreWarningCard}>
                <div className={styles.restoreWarningCardHeader}>
                  <Warning20Regular style={{ fontSize: '18px' }} />
                  <span>These are deleted on this PC and in the cloud</span>
                </div>
                <div className={styles.restoreWarningText}>
                  All bills, sales returns, quotations, kitchen tickets and cash drawer days. Sales, profit and dashboard reports
                  go back to 0.
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <Checkbox
                  checked={salesResetOpts.restoreStock}
                  onChange={(_, d) => setSalesResetOpts((o) => ({ ...o, restoreStock: !!d.checked }))}
                  label="Return the sold items to stock (the test sales did not really take them off the shelf)"
                />
                <Checkbox
                  checked={salesResetOpts.expenses}
                  onChange={(_, d) => setSalesResetOpts((o) => ({ ...o, expenses: !!d.checked }))}
                  label="Clear expenses"
                />
                <Checkbox
                  checked={salesResetOpts.khata}
                  onChange={(_, d) => setSalesResetOpts((o) => ({ ...o, khata: !!d.checked }))}
                  label="Clear customer khata entries (customers stay, balances become 0)"
                />
                <Checkbox
                  checked={salesResetOpts.activityLog}
                  onChange={(_, d) => setSalesResetOpts((o) => ({ ...o, activityLog: !!d.checked }))}
                  label="Clear the activity log"
                />
              </div>

              <div className={styles.restoreSafetyBox}>
                <ShieldCheckmark20Regular className={styles.restoreSafetyIcon} />
                <span>
                  <strong>Kept:</strong> items, prices, categories, stock received, suppliers and their bills, users and settings.
                  A full backup is saved before anything is deleted.
                </span>
              </div>

              <CustomInput
                label='Type RESET to confirm'
                placeholder="RESET"
                value={salesResetConfirm}
                onChange={(e) => setSalesResetConfirm(e.target.value)}
              />
            </DialogContent>

            <DialogActions className={styles.restoreActionsRow}>
              <Button
                appearance="secondary"
                disabled={salesResetBusy}
                onClick={() => setIsSalesResetOpen(false)}
                className={styles.restoreCancelBtn}
              >
                Cancel
              </Button>
              <Button
                appearance="primary"
                icon={salesResetBusy ? <Spinner size="tiny" /> : <ArrowClockwise20Regular />}
                className={styles.restoreProceedBtn}
                disabled={salesResetBusy || salesResetConfirm.trim().toUpperCase() !== 'RESET'}
                onClick={handleSalesReset}
              >
                {salesResetBusy ? 'Resetting...' : 'Reset sales data'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* ── Status Bar (read-only system info) ─────────────── */}
      <div className={styles.statusBar}>
        <div className={styles.statusBarLeft}>
          <ShieldCheckmark20Regular className={styles.statusShieldIcon} />
          <div>
            <Body2 className={styles.statusTitle}>
              Omnipos Counter Edition v{currentVersion}
            </Body2>
            <Caption1 className={styles.statusSubtitle}>
              Status: <span className={styles.statusTerminalActive}>● Terminal Active — Offline-Ready</span>
            </Caption1>
          </div>
        </div>

        <Button
          appearance="subtle"
          size="small"
          icon={<Key20Regular />}
          onClick={() => setIsLicenseOpen(true)}
          className={styles.technicianBtn}
        >
          Technician Access
        </Button>
      </div>

      {/* ── MODAL 1: Add New Staff / Cashier Dialog ────────── */}
      <Dialog open={isAddUserOpen} onOpenChange={(_, d) => setIsAddUserOpen(d.open)}>
        <DialogSurface className={styles.dialogSurfaceLarge}>
          <form onSubmit={handleSaveNewUser}>
            <DialogBody className={styles.dialogBodyNoOverflow}>
              <DialogTitle>Add staff member</DialogTitle>
              <DialogContent className={styles.dialogContentFlex}>
                <Text size={200} className={styles.dialogDescText}>
                  Create login credentials and grant access only to the modules this staff member is allowed to operate.
                </Text>

                <div className={styles.dialogGrid2}>
                  <CustomInput
                    label="Username (Login ID)"
                    required
                    placeholder="e.g. cashier1"
                    value={formUsername}
                    onChange={(e) => setFormUsername(e.target.value)}
                  />

                  <CustomInput
                    label="Staff Full Name"
                    required
                    placeholder="e.g. Ali Raza"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                  />
                </div>

                <div className={styles.dialogGrid2}>
                  <CustomSelect
                    label="Role Classification"
                    required
                    value={formRole}
                    onChange={(val) => setFormRole(val as any)}
                    options={ROLE_OPTIONS}
                  />

                  <CustomInput
                    label="Login Password"
                    required
                    type="password"
                    placeholder="Min 4 characters"
                    value={formPassword}
                    onChange={(e) => setFormPassword(e.target.value)}
                  />
                </div>

                <CustomInput
                  label="Contact Phone Number (Optional)"
                  placeholder="0300-1234567"
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                />

                <Divider />

                {/* Permissions Matrix */}
                <div>
                  <div className={styles.permMatrixHeader}>
                    <Caption1 className={styles.permMatrixTitle}>
                      Granular Module Permissions ({formRole === 'admin' ? 'All Modules Unlocked' : `${formPermissions.length} selected`})
                    </Caption1>

                    {formRole === 'cashier' && (
                      <div className={styles.btnGroup}>
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() => setFormPermissions(ALL_PERMISSIONS.map((p) => p.key))}
                        >
                          Select All
                        </Button>
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() => setFormPermissions(['pos_fastfood', 'pos_omnimart'])}
                        >
                          POS Only
                        </Button>
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() => setFormPermissions([])}
                        >
                          Clear
                        </Button>
                      </div>
                    )}
                  </div>

                  <div className={styles.permissionGrid}>
                    {ALL_PERMISSIONS.map((p) => {
                      const isChecked = formRole === 'admin' || formPermissions.includes(p.key);
                      return (
                        <label
                          key={p.key}
                          className={mergeClasses(
                            styles.permItem,
                            isChecked && styles.permItemActive,
                            formRole === 'admin' && styles.permItemDisabled
                          )}
                        >
                          <input
                            type="checkbox"
                            disabled={formRole === 'admin'}
                            checked={isChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setFormPermissions([...formPermissions, p.key]);
                              } else {
                                setFormPermissions(formPermissions.filter((k) => k !== p.key));
                              }
                            }}
                            className={styles.permCheckbox}
                          />
                          <div className={styles.permTextCol}>
                            <span className={styles.permItemTitle}>
                              {p.label}
                            </span>
                            <span className={styles.permItemDesc}>
                              {p.description}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {userError && (
                  <Caption1 className={styles.formErrorText}>
                    {userError}
                  </Caption1>
                )}
              </DialogContent>

              <DialogActions className={styles.dialogActionsRow}>
                <Button
                  appearance="subtle"
                  onClick={() => setIsAddUserOpen(false)}
                  className={styles.dialogCancelBtn}
                >
                  Cancel
                </Button>
                <Button
                  appearance="primary"
                  type="submit"
                  icon={<Checkmark20Regular />}
                  className={styles.dialogSubmitBtn}
                >
                  Create Staff Account
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>

      {/* ── MODAL 2: Edit Staff & Permissions Dialog ────────── */}
      <Dialog open={isEditUserOpen} onOpenChange={(_, d) => setIsEditUserOpen(d.open)}>
        <DialogSurface className={styles.dialogSurfaceLarge}>
          <form onSubmit={handleSaveEditUser}>
            <DialogBody className={styles.dialogBodyNoOverflow}>
              <DialogTitle>Edit Permissions: {selectedUser?.name}</DialogTitle>
              <DialogContent className={styles.dialogContentFlex}>
                <div className={styles.dialogGrid2}>
                  <CustomInput
                    label="Full Name"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                  />

                  <CustomSelect
                    label="Role"
                    required
                    value={formRole}
                    onChange={(val) => setFormRole(val as any)}
                    options={ROLE_OPTIONS}
                  />
                </div>

                <CustomInput
                  label="Contact Phone"
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                />

                <Divider />

                <div>
                  <div className={styles.permMatrixHeader}>
                    <Caption1 className={styles.permMatrixTitle}>
                      Module Permissions ({formRole === 'admin' ? 'All Modules Unlocked' : `${formPermissions.length} selected`})
                    </Caption1>

                    {formRole === 'cashier' && (
                      <div className={styles.btnGroup}>
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() => setFormPermissions(ALL_PERMISSIONS.map((p) => p.key))}
                        >
                          Select All
                        </Button>
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() => setFormPermissions(['pos_fastfood', 'pos_omnimart'])}
                        >
                          POS Only
                        </Button>
                        <Button
                          size="small"
                          appearance="subtle"
                          onClick={() => setFormPermissions([])}
                        >
                          Clear
                        </Button>
                      </div>
                    )}
                  </div>

                  <div className={styles.permissionGrid}>
                    {ALL_PERMISSIONS.map((p) => {
                      const isChecked = formRole === 'admin' || formPermissions.includes(p.key);
                      return (
                        <label
                          key={p.key}
                          className={mergeClasses(
                            styles.permItem,
                            isChecked && styles.permItemActive,
                            formRole === 'admin' && styles.permItemDisabled
                          )}
                        >
                          <input
                            type="checkbox"
                            disabled={formRole === 'admin'}
                            checked={isChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setFormPermissions([...formPermissions, p.key]);
                              } else {
                                setFormPermissions(formPermissions.filter((k) => k !== p.key));
                              }
                            }}
                            className={styles.permCheckbox}
                          />
                          <div className={styles.permTextCol}>
                            <span className={styles.permItemTitle}>
                              {p.label}
                            </span>
                            <span className={styles.permItemDesc}>
                              {p.description}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {userError && (
                  <Caption1 className={styles.formErrorText}>
                    {userError}
                  </Caption1>
                )}
              </DialogContent>

              <DialogActions className={styles.dialogActionsRow}>
                <Button
                  appearance="subtle"
                  onClick={() => setIsEditUserOpen(false)}
                  className={styles.dialogCancelBtn}
                >
                  Cancel
                </Button>
                <Button
                  appearance="primary"
                  type="submit"
                  icon={<Checkmark20Regular />}
                  className={styles.dialogSubmitBtn}
                >
                  Save Permissions
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>

      {/* ── MODAL 3: Change Staff Password Dialog ──────────── */}
      <Dialog open={isChangePasswordOpen} onOpenChange={(_, d) => setIsChangePasswordOpen(d.open)}>
        <DialogSurface className={styles.dialogSurfaceSmall}>
          <form onSubmit={handleSaveChangePassword}>
            <DialogBody className={styles.dialogBodyNoOverflow}>
              <DialogTitle>Change Password</DialogTitle>
              <DialogContent className={styles.dialogContentFlex}>
                <div className={styles.userBannerRow}>
                  <Avatar name={selectedUser?.name} size={32} />
                  <div>
                    <span className={styles.userBannerName}>
                      {selectedUser?.name}
                    </span>
                    <span className={styles.userBannerMeta}>
                      Username: {selectedUser?.username} • Role: {selectedUser?.role?.toUpperCase()}
                    </span>
                  </div>
                </div>

                <CustomInput
                  label="New Password"
                  required
                  type="password"
                  placeholder="Enter new password (min 4 characters)"
                  value={changePassNew}
                  onChange={(e) => setChangePassNew(e.target.value)}
                />

                <CustomInput
                  label="Confirm New Password"
                  required
                  type="password"
                  placeholder="Re-enter new password"
                  value={changePassConfirm}
                  onChange={(e) => setChangePassConfirm(e.target.value)}
                />

                {changePassError && (
                  <Caption1 className={styles.formErrorText}>
                    {changePassError}
                  </Caption1>
                )}

                {changePassSuccess && (
                  <div className={styles.successRow}>
                    <Checkmark20Filled />
                    <Caption1 className={styles.licenseOkText}>
                      Password updated successfully!
                    </Caption1>
                  </div>
                )}
              </DialogContent>

              <DialogActions className={styles.dialogActionsRow}>
                <Button
                  appearance="subtle"
                  onClick={() => setIsChangePasswordOpen(false)}
                  className={styles.dialogCancelBtn}
                >
                  Cancel
                </Button>
                <Button
                  appearance="primary"
                  type="submit"
                  icon={<LockClosed20Regular />}
                  className={styles.dialogSubmitBtn}
                >
                  Update Password
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>

      {/* ── Technician License Modal ───────────────────────── */}
      <Dialog open={isLicenseOpen} onOpenChange={(_, d) => setIsLicenseOpen(d.open)}>
        <DialogSurface className={styles.dialogSurfaceSmall}>
          <DialogBody>
            <DialogTitle>Technician / Software Activation</DialogTitle>
            <DialogContent>
              <Text as="p" size={200} className={styles.licenseDescText}>
                For software provider or technician use only. Registers this machine with the cloud license server.
              </Text>
              <div className={styles.dialogColGap14}>
                <CustomInput
                  label="License Key"
                  value={licenseKey}
                  onChange={(e) => setLicenseKey(e.target.value)}
                  placeholder="OMNI-XXXX-XXXX-XXXX"
                />
                <CustomInput
                  label="License Server URL"
                  value={cloudUrl}
                  onChange={(e) => setCloudUrl(e.target.value)}
                />
                {licenseMsg && (
                  <Caption1 className={licenseMsg.startsWith('Failed') ? styles.licenseErrText : styles.licenseOkText}>
                    {licenseMsg}
                  </Caption1>
                )}
              </div>
            </DialogContent>
            <DialogActions className={styles.licenseActions}>
              <Button appearance="outline" onClick={() => setIsLicenseOpen(false)}>
                Close
              </Button>
              <Button
                appearance="primary"
                onClick={handleActivateLicense}
                className={styles.saveButton}
              >
                Activate License
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
