import React, { useState } from 'react';
import { printElement } from '@/lib/printDocument';
import { KEYS, storage } from '@/lib/storage';
import { useNavigate } from 'react-router-dom';
import {
  makeStyles,
  tokens,
  Subtitle2,
  Caption1,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogSurface,
  DialogTitle,
  DialogBody,
  DialogActions,
  DialogContent,
  mergeClasses,
} from '@fluentui/react-components';
import {
  Search20Regular,
  Print20Regular,
  Edit20Regular,
  Delete20Regular,
  Dismiss20Regular,
  PeopleCommunity24Regular,
  Call20Regular,
  BuildingRetail24Regular,
  Add20Regular,
  Checkmark20Regular,
  ArrowCircleDown20Regular,
  Receipt20Regular,
  History20Regular,
} from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { KpiTile } from '@/components/win11';
import type { KhataAging } from '@shared/khataAging';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { posApi } from '@/lib/api';
import { StockMovement } from '@shared/types';
import { formatPKR } from '@/lib/utils';
import { CustomInput, CustomSelect } from '@/components/ui';
import { vendorStorage, Vendor } from './vendorStorage';
import { useAppToast, useConfirmDialog } from '../../context/AppNotificationContext';
import { openGrnModal } from './PurchaseBillModal';
import { VendorLedgerModal } from './VendorLedgerModal';
import { Pager, usePaged } from '@/components/common/Pager';

const PARTY_TYPE_OPTIONS = [
  { value: 'Supplier (Vendor)', label: 'Supplier (Vendor)' },
  { value: 'Wholesale Distributor', label: 'Wholesale Distributor' },
  { value: 'Food & Meat Vendor', label: 'Food & Meat Vendor' },
  { value: 'Bakery Supplier', label: 'Bakery Supplier' },
  { value: 'Packaging & Cartons', label: 'Packaging & Cartons' },
  { value: 'General Party', label: 'General Party' },
];

// Form validation schema with rich 2-row layout
const vendorSchema = z.object({
  name: z.string().min(2, 'Vendor/Business Name is required'),
  contactPerson: z.string().optional(),
  category: z.string().default('Supplier (Vendor)'),
  phone: z.string().optional(),
  address: z.string().optional(),
  openingBalance: z.coerce.number().optional().default(0),
  creditDays: z.coerce.number().min(0).optional().default(30),
});

type VendorFormData = z.infer<typeof vendorSchema>;

const editVendorSchema = z.object({
  id: z.string(),
  name: z.string().min(2, 'Vendor/Business Name is required'),
  contactPerson: z.string().optional(),
  category: z.string().default('Supplier (Vendor)'),
  phone: z.string().optional(),
  address: z.string().optional(),
  openingBalance: z.coerce.number().optional().default(0),
  creditDays: z.coerce.number().min(0).optional().default(30),
});

type EditVendorFormData = z.infer<typeof editVendorSchema>;

import { useVendorsStyles, useStyles } from './vendors.styles';

export function VendorsView(): React.JSX.Element {
  const styles = useVendorsStyles();
  const navigate = useNavigate();
  const { notifySuccess, notifyWarning } = useAppToast();
  const confirmModal = useConfirmDialog();
  const [vendors, setVendors] = useState<Vendor[]>(() => vendorStorage.getVendors());
  // Payables aging (unpaid bills by age, overdue past each supplier's credit days)
  const { data: aging = {}, refetch: refetchAging } = useQuery<Record<string, KhataAging>>({
    queryKey: ['vendor-aging'],
    queryFn: () => vendorStorage.fetchAging(),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const agingTotals = Object.values(aging).reduce(
    (t, a) => ({
      d0_30: t.d0_30 + a.buckets.d0_30,
      d31_60: t.d31_60 + a.buckets.d31_60,
      d61_90: t.d61_90 + a.buckets.d61_90,
      d90p: t.d90p + a.buckets.d90p,
      overdue: t.overdue + a.overdueAmount,
      overdueCount: t.overdueCount + (a.overdue ? 1 : 0),
    }),
    { d0_30: 0, d31_60: 0, d61_90: 0, d90p: 0, overdue: 0, overdueCount: 0 }
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Right Drawer State for Edit
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [editingVendor, setEditingVendor] = useState<Vendor | null>(null);

  // Print Modal State
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [printingVendor, setPrintingVendor] = useState<Vendor | null>(null);

  // Vendor Ledger Modal States
  const [isLedgerModalOpen, setIsLedgerModalOpen] = useState(false);
  const [ledgerVendor, setLedgerVendor] = useState<Vendor | null>(null);

  // Fetch Stock Movements: Offline-First Cache (<5ms)
  const { data: movements = [] } = useQuery<StockMovement[]>({
    queryKey: ['stock-movements'],
    queryFn: () => posApi.fetchStockMovements(),
  });

  // Form for Adding new Vendor
  const form = useForm<VendorFormData>({
    resolver: zodResolver(vendorSchema) as any,
    defaultValues: {
      name: '',
      contactPerson: '',
      category: 'Supplier (Vendor)',
      phone: '',
      address: '',
      openingBalance: 0,
    },
  });

  // Form for Editing existing Vendor
  const editForm = useForm<EditVendorFormData>({
    resolver: zodResolver(editVendorSchema) as any,
    defaultValues: {
      id: '',
      name: '',
      contactPerson: '',
      category: 'Supplier (Vendor)',
      phone: '',
      address: '',
      openingBalance: 0,
    },
  });

  const onSave = (data: VendorFormData) => {
    // One active supplier per name (purchases and returns also find suppliers by name)
    const dup = vendorStorage.getVendors().find((v) => (v.name || '').trim().toLowerCase() === data.name.trim().toLowerCase());
    if (dup) {
      notifyWarning(`A supplier named "${dup.name}" already exists.`);
      return;
    }
    const created = vendorStorage.saveVendor({
      name: data.name,
      companyName: data.name,
      contactPerson: data.contactPerson || '',
      category: data.category,
      phone: data.phone || '',
      address: data.address || '',
      openingBalance: data.openingBalance || 0,
      creditDays: data.creditDays ?? 30,
    });

    setVendors(vendorStorage.getVendors());
    form.reset({
      name: '',
      contactPerson: '',
      category: 'Supplier (Vendor)',
      phone: '',
      address: '',
      openingBalance: 0,
    });
  };

  const onUpdate = (data: EditVendorFormData) => {
    const dup = vendorStorage
      .getVendors()
      .find((v) => v.id !== data.id && (v.name || '').trim().toLowerCase() === data.name.trim().toLowerCase());
    if (dup) {
      notifyWarning(`A supplier named "${dup.name}" already exists.`);
      return;
    }
    vendorStorage.saveVendor({
      id: data.id,
      name: data.name,
      companyName: data.name,
      contactPerson: data.contactPerson || '',
      category: data.category,
      phone: data.phone || '',
      address: data.address || '',
      openingBalance: data.openingBalance || 0,
      creditDays: data.creditDays ?? 30,
    });

    setVendors(vendorStorage.getVendors());
    setIsDrawerOpen(false);
    setEditingVendor(null);
    // A changed opening balance is posted to the ledger by the backend: refresh from it
    void vendorStorage.syncWithServer().then(() => setVendors(vendorStorage.getVendors()));
  };

  const handleOpenEdit = (v: Vendor) => {
    setEditingVendor(v);
    editForm.reset({
      id: v.id,
      name: v.name || v.companyName || '',
      contactPerson: v.contactPerson || '',
      category: v.category || 'Supplier (Vendor)',
      phone: v.phone || '',
      address: v.address || '',
      openingBalance: v.openingBalance || 0,
      creditDays: v.creditDays ?? 30,
    });
    setIsDrawerOpen(true);
  };

  const handleOpenPrint = (v: Vendor) => {
    setPrintingVendor(v);
    setIsPrintModalOpen(true);
  };

  const handleDelete = async (id: string) => {
    const v = vendors.find((x) => x.id === id);
    if (v && Math.abs(vendorStorage.getBalance(v)) >= 0.01) {
      notifyWarning(`${v.name} still has a balance of ${formatPKR(vendorStorage.getBalance(v))}. Settle it before removing the supplier.`);
      return;
    }
    const ok = await confirmModal({
      title: 'Remove supplier',
      message:
        'A supplier with purchases or payments on record is archived: hidden from lists, with its ledger and bills kept. A supplier with no history is deleted.',
      confirmLabel: 'Remove supplier',
      intent: 'danger',
    });
    if (ok) {
      try {
        const { archived } = await vendorStorage.removeVendor(id);
        setVendors(vendorStorage.getVendors());
        notifySuccess(archived ? 'Supplier archived. Its ledger and bills are kept.' : 'Supplier deleted.');
      } catch (err: any) {
        notifyWarning(err?.message || 'Could not remove the supplier');
      }
    }
  };

  const filteredVendors = vendors.filter((v) => {
    const q = searchQuery.toLowerCase();
    return (
      !searchQuery ||
      v.name.toLowerCase().includes(q) ||
      (v.companyName && v.companyName.toLowerCase().includes(q)) ||
      (v.phone && v.phone.toLowerCase().includes(q)) ||
      (v.category && v.category.toLowerCase().includes(q)) ||
      (v.address && v.address.toLowerCase().includes(q))
    );
  });

  const {
    pageItems: pagedVendors,
    page,
    setPage,
    pageCount,
    total,
    from,
    to,
    pageSize,
    setPageSize,
  } = usePaged(filteredVendors, 25, searchQuery);

  const isAllSelected = filteredVendors.length > 0 && selectedIds.length === filteredVendors.length;

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredVendors.map((v) => v.id));
    }
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className={styles.container}>
      {/* ── CARD 1: Add New Vendor / Party Inline Form ───────────────── */}
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <Subtitle2 className={styles.directoryTitle}>
            Add New Vendor / Party
          </Subtitle2>
        </div>

        <form onSubmit={form.handleSubmit(onSave)} className={styles.cardForm}>
          {/* Row 1: Identification & Classification */}
          <div className={styles.row1}>
            {/* Field 1: VENDOR / PERSON NAME */}
            <Controller
              name="name"
              control={form.control}
              render={({ field }) => (
                <CustomInput
                  label="Vendor / Business Name"
                  required
                  placeholder="Enter vendor or business name..."
                  value={field.value || ''}
                  onChange={field.onChange}
                  error={form.formState.errors.name?.message}
                />
              )}
            />

            {/* Field 2: PARTY TYPE */}
            <Controller
              name="category"
              control={form.control}
              render={({ field }) => (
                <CustomSelect
                  label="Party Type"
                  required
                  placeholder="Select Party Type"
                  value={field.value || 'Supplier (Vendor)'}
                  onChange={field.onChange}
                  options={PARTY_TYPE_OPTIONS}
                />
              )}
            />

            {/* Field 3: CONTACT PERSON / REP */}
            <Controller
              name="contactPerson"
              control={form.control}
              render={({ field }) => (
                <CustomInput
                  label="Contact Person / Rep"
                  placeholder="e.g. Sales manager, rep name..."
                  value={field.value || ''}
                  onChange={field.onChange}
                />
              )}
            />
          </div>

          {/* Row 2: Contact, Address Note & Submit Action */}
          <div className={styles.row2}>
            {/* Field 4: PHONE NUMBER */}
            <Controller
              name="phone"
              control={form.control}
              render={({ field }) => (
                <CustomInput
                  label="Phone Number"
                  placeholder="0300-1234567"
                  value={field.value || ''}
                  onChange={field.onChange}
                />
              )}
            />

            {/* Field 5: OPENING BALANCE */}
            <Controller
              name="openingBalance"
              control={form.control}
              render={({ field }) => (
                <CustomInput
                  label="Opening Balance (PKR)"
                  type="number"
                  placeholder="0"
                  value={field.value !== undefined ? String(field.value) : '0'}
                  onChange={(e) => field.onChange(Number(e.target.value) || 0)}
                  error={form.formState.errors.openingBalance?.message}
                />
              )}
            />

            {/* Credit terms */}
            <Controller
              name="creditDays"
              control={form.control}
              render={({ field }) => (
                <CustomInput
                  label="Credit days"
                  type="number"
                  placeholder="30"
                  value={field.value !== undefined ? String(field.value) : '30'}
                  onChange={(e) => field.onChange(e.target.value === '' ? 30 : Number(e.target.value))}
                />
              )}
            />

            {/* Field 6: COMPANY / ADDRESS NOTE */}
            <Controller
              name="address"
              control={form.control}
              render={({ field }) => (
                <CustomInput
                  label="Company / Address Note"
                  placeholder="Shop #, Market, Area, City or note..."
                  value={field.value || ''}
                  onChange={field.onChange}
                />
              )}
            />

            {/* Save Button */}
            <div>
              <button type="submit" className={styles.saveBtn}>
                <Add20Regular className={styles.saveBtnIcon} />
                <span>Save Vendor / Supplier</span>
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* ── CARD 2: Vendors & Suppliers Directory (Logs Table) ───────── */}
      <div className={styles.card}>
        <div className={styles.cardHeader} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Subtitle2 className={styles.directoryTitle}>
            Vendors &amp; Suppliers Directory
          </Subtitle2>
          <Button
            appearance="primary"
            icon={<Receipt20Regular />}
            onClick={() => {
              openGrnModal(undefined);
            }}
            style={{
              backgroundColor: '#0078D4',
              color: '#FFFFFF',
              fontWeight: 600,
              borderRadius: '8px',
              fontSize: '13px',
              boxShadow: '0 2px 6px rgba(0, 120, 212, 0.25)',
            }}
          >
            + New Purchase Bill (Kharidari)
          </Button>
        </div>

        {/* Payables aging */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 12 }}>
          <KpiTile label="Owed 0–30 days" value={formatPKR(agingTotals.d0_30)} />
          <KpiTile label="31–60 days" value={formatPKR(agingTotals.d31_60)} tone={agingTotals.d31_60 > 0 ? 'warning' : 'neutral'} />
          <KpiTile label="61–90 days" value={formatPKR(agingTotals.d61_90)} tone={agingTotals.d61_90 > 0 ? 'warning' : 'neutral'} />
          <KpiTile label="90+ days" value={formatPKR(agingTotals.d90p)} tone={agingTotals.d90p > 0 ? 'danger' : 'neutral'} />
          <KpiTile
            label="Overdue"
            value={formatPKR(agingTotals.overdue)}
            tone={agingTotals.overdue > 0 ? 'danger' : 'success'}
            footer={<span>{agingTotals.overdueCount} supplier{agingTotals.overdueCount === 1 ? '' : 's'} past their credit days</span>}
          />
        </div>

        {/* Filter Bar */}
        <div className={styles.filterBar}>
          <div className={styles.searchBoxContainer}>
            <CustomInput
              placeholder="Search Vendors by Name, Phone, Address, Category..."
              leftIcon={<Search20Regular />}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <Caption1 className={styles.totalCountCaption}>
            Total {filteredVendors.length} Vendor Records
          </Caption1>
        </div>

        {/* Table */}
        <div className={styles.tableWrapper}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th className={mergeClasses(styles.th, styles.thSelect)}>
                  <Checkbox checked={isAllSelected} onChange={toggleSelectAll} />
                </th>
                <th className={styles.th}>VENDOR / PERSON NAME</th>
                <th className={styles.th}>PARTY TYPE</th>
                <th className={styles.th}>PHONE NUMBER</th>
                <th className={styles.th}>COMPANY / ADDRESS NOTE</th>
                <th className={mergeClasses(styles.th, styles.thRight)}>BALANCE</th>
                <th className={styles.th}>REGISTERED DATE</th>
                <th className={mergeClasses(styles.th, styles.thCenter)}>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {filteredVendors.length === 0 ? (
                <tr>
                  <td colSpan={8} className={styles.emptyTd}>
                    No vendor or supplier records found.
                  </td>
                </tr>
              ) : (
                pagedVendors.map((v) => {
                  const isChecked = selectedIds.includes(v.id);
                  const dt = new Date(v.createdAt || Date.now());

                  return (
                    <tr key={v.id} className={styles.tableRow}>
                      <td className={mergeClasses(styles.td, styles.tdCenter)}>
                        <Checkbox checked={isChecked} onChange={() => toggleSelectRow(v.id)} />
                      </td>
                      <td className={styles.td}>
                        <div className={styles.vendorNameCol}>
                          <span className={styles.vendorNameText}>
                            {v.name}
                          </span>
                          {v.contactPerson && (
                            <span className={styles.vendorRepText}>
                              Rep: {v.contactPerson}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className={styles.td}>
                        <Badge appearance="tint" color="brand" className={styles.badgeBold}>
                          {v.category || 'Supplier (Vendor)'}
                        </Badge>
                      </td>
                      <td className={styles.td}>
                        <span className={styles.phoneText}>
                          {v.phone || '—'}
                        </span>
                      </td>
                      <td className={styles.td}>
                        <span className={styles.secondaryText}>
                          {v.address || '—'}
                        </span>
                      </td>
                      <td className={mergeClasses(styles.td, vendorStorage.getBalance(v) > 0 ? styles.tdBalanceDebit : styles.tdBalanceCredit)}>
                        {formatPKR(vendorStorage.getBalance(v))}
                        {aging[v.id]?.overdue && (
                          <div>
                            <Badge appearance="tint" color="danger" size="small">
                              Overdue {formatPKR(aging[v.id].overdueAmount)} · {aging[v.id].daysOutstanding}d
                            </Badge>
                          </div>
                        )}
                      </td>
                      <td className={styles.td}>
                        <span className={styles.secondaryText}>
                          {dt.toLocaleDateString()}
                        </span>
                      </td>
                      <td className={mergeClasses(styles.td, styles.tdCenter)}>
                        {/* ── ACTION ICONS: Purchase Bill, Ledger, Stock In Shortcut, Print, Edit, Delete ── */}
                        <div className={styles.actionBtnsRow}>
                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<Receipt20Regular style={{ color: '#0078D4' }} />}
                            onClick={() => {
                              openGrnModal(v.id);
                            }}
                            className={styles.actionBtnStockIn}
                            title="New Purchase Bill (Kharidari Invoice)"
                            aria-label="New Purchase Bill"
                          />

                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<History20Regular style={{ color: '#8764B8' }} />}
                            onClick={() => {
                              setLedgerVendor(v);
                              setIsLedgerModalOpen(true);
                            }}
                            className={styles.actionBtnPrint}
                            title="View Account Ledger & Record Payment"
                            aria-label="View Vendor Ledger"
                          />

                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<ArrowCircleDown20Regular className={styles.iconStockIn} />}
                            onClick={() => navigate('/inventory/stock-in', { state: { vendorName: v.companyName || v.name, vendorId: v.id } })}
                            className={styles.actionBtnStockIn}
                            title="Record Stock In from this Vendor"
                            aria-label="Record Stock In from this Vendor"
                          />

                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<Print20Regular className={styles.iconPrint} />}
                            onClick={() => handleOpenPrint(v)}
                            className={styles.actionBtnPrint}
                            title="Print Vendor Slip / Statement"
                            aria-label="Print Vendor Slip / Statement"
                          />

                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<Edit20Regular className={styles.iconEdit} />}
                            onClick={() => handleOpenEdit(v)}
                            className={styles.actionBtnEdit}
                            title="Edit Vendor (Right Drawer)"
                            aria-label="Edit Vendor (Right Drawer)"
                          />

                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<Delete20Regular className={styles.iconDelete} />}
                            onClick={() => handleDelete(v.id)}
                            className={styles.actionBtnDelete}
                            title="Delete Vendor"
                            aria-label="Delete Vendor"
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div style={{ padding: '4px 12px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1 }}>
          <Pager
            page={page}
            pageCount={pageCount}
            setPage={setPage}
            total={total}
            from={from}
            to={to}
            pageSize={pageSize}
            onPageSizeChange={setPageSize}
            noun="vendors"
          />
        </div>
      </div>

      {/* ── RIGHT-SIDE SLIDE-OVER DRAWER FOR EDITING VENDOR ─────────── */}
      {isDrawerOpen && (
        <div className={styles.drawerOverlay} onClick={() => setIsDrawerOpen(false)}>
          <div className={styles.drawerPanel} onClick={(e) => e.stopPropagation()}>
            <div className={styles.drawerHeader}>
              <div className={styles.drawerHeaderLeft}>
                <Edit20Regular className={styles.iconEdit} />
                <Subtitle2 className={styles.drawerTitle}>
                  Edit Vendor / Supplier
                </Subtitle2>
              </div>
              <Button
                appearance="subtle"
                icon={<Dismiss20Regular />}
                onClick={() => setIsDrawerOpen(false)}
                className={styles.drawerCloseBtn}
              />
            </div>

            <form onSubmit={editForm.handleSubmit(onUpdate)} className={styles.drawerForm}>
              <div className={styles.drawerBody}>
                {/* VENDOR NAME */}
                <Controller
                  name="name"
                  control={editForm.control}
                  render={({ field }) => (
                    <CustomInput
                      label="Vendor / Business Name"
                      required
                      placeholder="Vendor name..."
                      value={field.value || ''}
                      onChange={field.onChange}
                      error={editForm.formState.errors.name?.message}
                    />
                  )}
                />

                {/* PARTY TYPE */}
                <Controller
                  name="category"
                  control={editForm.control}
                  render={({ field }) => (
                    <CustomSelect
                      label="Party Type"
                      required
                      placeholder="Select Party Type"
                      value={field.value || 'Supplier (Vendor)'}
                      onChange={field.onChange}
                      options={PARTY_TYPE_OPTIONS}
                    />
                  )}
                />

                {/* CONTACT PERSON */}
                <Controller
                  name="contactPerson"
                  control={editForm.control}
                  render={({ field }) => (
                    <CustomInput
                      label="Contact Person / Rep"
                      placeholder="Contact person..."
                      value={field.value || ''}
                      onChange={field.onChange}
                    />
                  )}
                />

                {/* PHONE */}
                <Controller
                  name="phone"
                  control={editForm.control}
                  render={({ field }) => (
                    <CustomInput
                      label="Phone Number"
                      placeholder="Phone number..."
                      value={field.value || ''}
                      onChange={field.onChange}
                    />
                  )}
                />

                {/* ADDRESS */}
                <Controller
                  name="address"
                  control={editForm.control}
                  render={({ field }) => (
                    <CustomInput
                      label="Company / Address Note"
                      placeholder="Address..."
                      value={field.value || ''}
                      onChange={field.onChange}
                    />
                  )}
                />

                {/* OPENING / PAYABLE BALANCE */}
                <Controller
                  name="openingBalance"
                  control={editForm.control}
                  render={({ field }) => (
                    <CustomInput
                      label="Opening Balance (PKR)"
                      type="number"
                      placeholder="0"
                      value={field.value !== undefined ? String(field.value) : '0'}
                      onChange={(e) => field.onChange(Number(e.target.value) || 0)}
                      error={editForm.formState.errors.openingBalance?.message}
                    />
                  )}
                />

                <Controller
                  name="creditDays"
                  control={editForm.control}
                  render={({ field }) => (
                    <CustomInput
                      label="Credit days"
                      type="number"
                      placeholder="30"
                      value={field.value !== undefined ? String(field.value) : '30'}
                      onChange={(e) => field.onChange(e.target.value === '' ? 30 : Number(e.target.value))}
                    />
                  )}
                />
              </div>

              <div className={styles.drawerFooter}>
                <Button appearance="secondary" onClick={() => setIsDrawerOpen(false)}>
                  Cancel
                </Button>
                <Button
                  appearance="primary"
                  type="submit"
                  icon={<Checkmark20Regular />}
                  className={styles.drawerSaveBtn}
                >
                  Save Changes
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── PRINT VENDOR STATEMENT MODAL ────────────────────────────── */}
      <Dialog open={isPrintModalOpen} onOpenChange={(_, d) => setIsPrintModalOpen(d.open)}>
        <DialogSurface className={styles.printModalSurface}>
          <div className={styles.printModalHeader}>
            <DialogTitle className={styles.printModalTitle}>
              Vendor Account Statement
            </DialogTitle>
            <Button
              appearance="subtle"
              icon={<Dismiss20Regular />}
              onClick={() => setIsPrintModalOpen(false)}
              className={styles.printModalCloseBtn}
            />
          </div>

          <DialogBody>
            <DialogContent>
              {printingVendor && (
                <div
                  id="printable-vendor-slip"
                  className={styles.slipContainer}
                >
                  <div className={styles.slipHeader}>
                    <div className={styles.slipStoreTitle}>
                      {String(storage.getItem<any>(KEYS.storeSettings, {})?.storeName || 'My Store').toUpperCase()}
                    </div>
                    <div>VENDOR / SUPPLIER STATEMENT</div>
                    <div className={styles.slipDateText}>
                      Date: {new Date().toLocaleDateString()} {new Date().toLocaleTimeString()}
                    </div>
                  </div>

                  <div className={styles.slipSection}>
                    <div className={styles.slipRowBetween}>
                      <span className={styles.slipBoldLabel}>Vendor:</span>
                      <span>{printingVendor.name}</span>
                    </div>
                    <div className={styles.slipRowBetween}>
                      <span className={styles.slipBoldLabel}>Type:</span>
                      <span>{printingVendor.category || 'Supplier'}</span>
                    </div>
                    {printingVendor.contactPerson && (
                      <div className={styles.slipRowBetween}>
                        <span className={styles.slipBoldLabel}>Contact Rep:</span>
                        <span>{printingVendor.contactPerson}</span>
                      </div>
                    )}
                    {printingVendor.phone && (
                      <div className={styles.slipRowBetween}>
                        <span className={styles.slipBoldLabel}>Phone:</span>
                        <span>{printingVendor.phone}</span>
                      </div>
                    )}
                    {printingVendor.address && (
                      <div className={styles.slipRowBetween}>
                        <span className={styles.slipBoldLabel}>Address:</span>
                        <span>{printingVendor.address}</span>
                      </div>
                    )}
                  </div>

                  {/* Itemized Stock In Invoices for this Vendor */}
                  {(() => {
                    const vendorMovements = movements.filter(
                      (m) =>
                        m.type === 'in' &&
                        ((m.reason && m.reason.toLowerCase() === (printingVendor.companyName || printingVendor.name).toLowerCase()) ||
                          (m.note && m.note.toLowerCase().includes(printingVendor.name.toLowerCase())))
                    );
                    if (vendorMovements.length === 0) return null;
                    return (
                      <div className={styles.slipInvoicesBox}>
                        <div className={styles.slipInvoicesHeader}>
                          Recent Invoices Received ({vendorMovements.length}):
                        </div>
                        {vendorMovements.slice(0, 5).map((m, idx) => (
                          <div key={idx} className={styles.slipInvoiceRow}>
                            <span>{new Date(m.date).toLocaleDateString()} • {m.productName} ({m.quantity}x)</span>
                            <span className={styles.slipInvoiceCost}>{formatPKR((m.quantity || 0) * (m.unitCost || 0))}</span>
                          </div>
                        ))}
                      </div>
                    );
                  })()}

                  <div className={styles.slipBalanceBox}>
                    <div className={styles.slipBalanceRow}>
                      <span>CURRENT BALANCE:</span>
                      <span>{formatPKR(vendorStorage.getBalance(printingVendor))}</span>
                    </div>
                  </div>

                  <div className={styles.slipFooterSignature}>
                    Authorized Signature: __________________
                  </div>
                </div>
              )}
            </DialogContent>

            <DialogActions className={styles.printModalActions}>
              <Button
                appearance="secondary"
                onClick={() => setIsPrintModalOpen(false)}
                className={styles.printModalCloseActionBtn}
              >
                Close
              </Button>
              <Button
                appearance="primary"
                icon={<Print20Regular />}
                onClick={() => void printElement('printable-vendor-slip', 'Supplier Statement')}
                className={styles.printModalConfirmBtn}
              >
                Print Statement
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      {/* ── VENDOR ACCOUNT LEDGER MODAL (Khata & Payments) ── */}
      <VendorLedgerModal
        isOpen={isLedgerModalOpen}
        onClose={() => setIsLedgerModalOpen(false)}
        vendor={ledgerVendor}
        aging={ledgerVendor ? aging[ledgerVendor.id] ?? null : null}
        onVendorUpdated={() => {
          setVendors(vendorStorage.getVendors());
          void refetchAging();
        }}
      />
    </div>
  );
}
