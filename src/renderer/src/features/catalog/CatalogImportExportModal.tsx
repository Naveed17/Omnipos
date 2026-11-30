import React, { useState, useMemo, useRef } from 'react';
import {
  Dialog,
  DialogSurface,
  DialogTitle,
  DialogBody,
  DialogContent,
  DialogActions,
  Button,
  Badge,
  Checkbox,
  RadioGroup,
  Radio,
  Caption1,
  Body1,
  Spinner,
  makeStyles,
  tokens,
  shorthands,
} from '@fluentui/react-components';
import {
  ArrowDownload20Regular,
  ArrowUpload20Regular,
  DocumentTable20Regular,
  Code20Regular,
  CheckmarkCircle20Regular,
  Dismiss20Regular,
} from '@fluentui/react-icons';
import { useQueryClient } from '@tanstack/react-query';
import type { Category, Product } from '@shared/types';
import { posApi } from '@/lib/api';
import { formatPKR } from '@/lib/utils';
import { useAppToast } from '@/context/AppNotificationContext';
import {
  exportCatalogToJson,
  exportCatalogToCsv,
  downloadSampleCatalogCsv,
  parseCatalogFile,
} from '@/lib/catalogPortability';

const useStyles = makeStyles({
  surface: {
    maxWidth: '640px',
    width: '94vw',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    marginBottom: '16px',
  },
  sectionLabel: {
    fontWeight: 600,
    fontSize: '12.5px',
    color: tokens.colorNeutralForeground2,
    textTransform: 'uppercase',
    letterSpacing: '0.4px',
  },
  optionGrid: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '10px',
  },
  optionCard: {
    padding: '12px 14px',
    borderRadius: '8px',
    ...shorthands.border('1px', 'solid', tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground1,
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    textAlign: 'left',
  },
  optionCardActive: {
    ...shorthands.border('1.5px', 'solid', '#E51937'),
    backgroundColor: tokens.colorStatusDangerBackground1,
  },
  optionTitleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontWeight: 600,
    fontSize: '13px',
    color: tokens.colorNeutralForeground1,
  },
  dropZone: {
    padding: '24px 16px',
    borderRadius: '8px',
    ...shorthands.border('1.5px', 'dashed', tokens.colorNeutralStroke1),
    backgroundColor: tokens.colorNeutralBackground2,
    textAlign: 'center',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '8px',
  },
  statsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
    alignItems: 'center',
  },
  previewTableWrap: {
    maxHeight: '220px',
    overflowY: 'auto',
    ...shorthands.border('1px', 'solid', tokens.colorNeutralStroke2),
    borderRadius: '6px',
  },
  previewTable: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '12px',
  },
  previewTh: {
    textAlign: 'left',
    padding: '7px 10px',
    backgroundColor: tokens.colorNeutralBackground3,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    fontWeight: 600,
    position: 'sticky',
    top: 0,
  },
  previewTd: {
    padding: '6px 10px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  optionsBox: {
    padding: '12px',
    borderRadius: '8px',
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border('1px', 'solid', tokens.colorNeutralStroke2),
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
});

export interface CatalogImportExportModalProps {
  mode: 'export' | 'import' | null;
  onClose: () => void;
  allProducts: Product[];
  filteredProducts: Product[];
  categories: Category[];
  scopeLabel: string;
}

export function CatalogImportExportModal({
  mode,
  onClose,
  allProducts,
  filteredProducts,
  categories,
  scopeLabel,
}: CatalogImportExportModalProps): React.JSX.Element | null {
  const styles = useStyles();
  const queryClient = useQueryClient();
  const { notifySuccess, notifyError } = useAppToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Export state
  const [exportScope, setExportScope] = useState<'filtered' | 'all'>('filtered');
  const [exportFormat, setExportFormat] = useState<'json' | 'csv'>('json');

  // Import state
  const [parsedData, setParsedData] = useState<{
    fileName: string;
    format: 'json' | 'csv';
    products: Partial<Product>[];
    categories: Partial<Category>[];
  } | null>(null);
  const [resetStock, setResetStock] = useState(true);
  const [duplicateMode, setDuplicateMode] = useState<'skip' | 'update'>('skip');
  const [isImporting, setIsImporting] = useState(false);

  const exportTargetProducts = exportScope === 'filtered' ? filteredProducts : allProducts;

  // Duplicate & missing-category analysis for import preview
  const importAnalysis = useMemo(() => {
    if (!parsedData) return null;
    const existingSkus = new Set(
      allProducts.filter((p) => p.skuCode).map((p) => String(p.skuCode).trim().toLowerCase()),
    );
    const existingBarcodes = new Set(
      allProducts.filter((p) => p.barcode).map((p) => String(p.barcode).trim().toLowerCase()),
    );
    const existingNames = new Set(
      allProducts.map((p) => `${p.module}::${p.name.trim().toLowerCase()}`),
    );
    const existingCatKeys = new Set(
      categories.map((c) => `${c.module}::${c.name.trim().toLowerCase()}`),
    );

    const missingCats = new Set<string>();
    const rows = parsedData.products.map((p) => {
      const mod = p.module === 'fastfood' ? 'fastfood' : 'minimart';
      const skuKey = p.skuCode ? String(p.skuCode).trim().toLowerCase() : '';
      const barKey = p.barcode ? String(p.barcode).trim().toLowerCase() : '';
      const nameKey = `${mod}::${String(p.name || '').trim().toLowerCase()}`;
      const isDup =
        (skuKey && existingSkus.has(skuKey)) ||
        (barKey && existingBarcodes.has(barKey)) ||
        existingNames.has(nameKey);

      if (p.category) {
        const ck = `${mod}::${String(p.category).trim().toLowerCase()}`;
        if (!existingCatKeys.has(ck)) missingCats.add(ck);
      }

      return { ...p, isDuplicate: Boolean(isDup) };
    });

    const dupCount = rows.filter((r) => r.isDuplicate).length;
    const newCount = rows.length - dupCount;
    return { rows, dupCount, newCount, missingCategoriesCount: missingCats.size };
  }, [parsedData, allProducts, categories]);

  const handleClose = () => {
    if (isImporting) return;
    setParsedData(null);
    onClose();
  };

  const handleExport = () => {
    if (exportTargetProducts.length === 0) {
      notifyError('Export karne ke liye koi products mojood nahi hain.');
      return;
    }
    const label = exportScope === 'filtered' ? scopeLabel : 'all';
    if (exportFormat === 'json') {
      exportCatalogToJson(exportTargetProducts, categories, label);
      notifySuccess(`${exportTargetProducts.length} products JSON Catalog Pack mein download ho gaye.`);
    } else {
      exportCatalogToCsv(exportTargetProducts, label);
      notifySuccess(`${exportTargetProducts.length} products Excel CSV file mein download ho gaye.`);
    }
    handleClose();
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = await parseCatalogFile(file);
      setParsedData({
        fileName: file.name,
        format: parsed.format,
        products: parsed.products,
        categories: parsed.categories,
      });
    } catch (err: any) {
      notifyError(err?.message || 'File read karne mein masla aaya.');
    }
  };

  const handleRunImport = async () => {
    if (!parsedData || parsedData.products.length === 0) return;
    setIsImporting(true);
    try {
      const res = await posApi.bulkImportCatalog({
        products: parsedData.products,
        categories: parsedData.categories,
        duplicateMode,
        resetStock,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['products'] }),
        queryClient.invalidateQueries({ queryKey: ['categories'] }),
      ]);
      const parts: string[] = [];
      if (res.created > 0) parts.push(`${res.created} added`);
      if (res.updated > 0) parts.push(`${res.updated} updated`);
      if (res.skipped > 0) parts.push(`${res.skipped} skipped`);
      if (res.categoriesCreated > 0) parts.push(`${res.categoriesCreated} new categories`);
      notifySuccess(`Catalog import complete: ${parts.join(', ') || 'Done'}.`);
      setParsedData(null);
      onClose();
    } catch (err: any) {
      notifyError(err?.message || 'Catalog import failed.');
    } finally {
      setIsImporting(false);
    }
  };

  if (!mode) return null;

  return (
    <Dialog open={!!mode} onOpenChange={(_, d) => { if (!d.open) handleClose(); }}>
      <DialogSurface className={styles.surface}>
        <DialogBody>
          <DialogTitle>
            {mode === 'export' ? 'Export Products Catalog' : 'Import Products Catalog'}
          </DialogTitle>
          <DialogContent>
            {mode === 'export' ? (
              <>
                <div className={styles.section}>
                  <span className={styles.sectionLabel}>1. Select Format</span>
                  <div className={styles.optionGrid}>
                    <button
                      type="button"
                      className={`${styles.optionCard} ${exportFormat === 'json' ? styles.optionCardActive : ''}`}
                      onClick={() => setExportFormat('json')}
                    >
                      <div className={styles.optionTitleRow}>
                        <Code20Regular />
                        <span>JSON Catalog Pack</span>
                      </div>
                      <Caption1>
                        New Omnipos client setup ke liye best. Variants, categories aur full details safe rehti hain.
                      </Caption1>
                    </button>

                    <button
                      type="button"
                      className={`${styles.optionCard} ${exportFormat === 'csv' ? styles.optionCardActive : ''}`}
                      onClick={() => setExportFormat('csv')}
                    >
                      <div className={styles.optionTitleRow}>
                        <DocumentTable20Regular />
                        <span>Excel / CSV Sheet</span>
                      </div>
                      <Caption1>
                        MS Excel mein kholne, prices edit karne ya list print/review karne ke liye best.
                      </Caption1>
                    </button>
                  </div>
                </div>

                <div className={styles.section}>
                  <span className={styles.sectionLabel}>2. Which Products to Download</span>
                  <RadioGroup
                    value={exportScope}
                    onChange={(_, d) => setExportScope(d.value as 'filtered' | 'all')}
                  >
                    <Radio
                      value="filtered"
                      label={`Current View / Filter (${filteredProducts.length} products)`}
                    />
                    <Radio
                      value="all"
                      label={`Entire Store Catalog (${allProducts.length} products)`}
                    />
                  </RadioGroup>
                </div>
              </>
            ) : (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.csv,application/json,text/csv"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handleFileChange(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />

                {!parsedData ? (
                  <div className={styles.section}>
                    <div
                      className={styles.dropZone}
                      onClick={() => fileInputRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        void handleFileChange(e.dataTransfer.files?.[0]);
                      }}
                    >
                      <ArrowUpload20Regular style={{ fontSize: '28px', color: '#E51937' }} />
                      <Body1 style={{ fontWeight: 600 }}>
                        Click to select or drag &amp; drop a .JSON or .CSV file
                      </Body1>
                      <Caption1 style={{ color: tokens.colorNeutralForeground3 }}>
                        Doosre Omnipos system se export kiya hua JSON pack ya Excel CSV file upload karein
                      </Caption1>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<ArrowDownload20Regular />}
                        onClick={downloadSampleCatalogCsv}
                      >
                        Download Sample Excel/CSV Template
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className={styles.section}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div className={styles.statsRow}>
                        <Badge appearance="tint" color="brand">
                          {parsedData.fileName} ({parsedData.format.toUpperCase()})
                        </Badge>
                        <Badge appearance="tint" color="success" icon={<CheckmarkCircle20Regular />}>
                          {importAnalysis?.newCount ?? 0} New
                        </Badge>
                        {(importAnalysis?.dupCount ?? 0) > 0 && (
                          <Badge appearance="tint" color="warning">
                            {importAnalysis?.dupCount} Duplicates
                          </Badge>
                        )}
                        {(importAnalysis?.missingCategoriesCount ?? 0) > 0 && (
                          <Badge appearance="tint" color="informative">
                            +{importAnalysis?.missingCategoriesCount} Auto-Categories
                          </Badge>
                        )}
                      </div>
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<Dismiss20Regular />}
                        onClick={() => setParsedData(null)}
                      >
                        Change File
                      </Button>
                    </div>

                    <div className={styles.previewTableWrap}>
                      <table className={styles.previewTable}>
                        <thead>
                          <tr>
                            <th className={styles.previewTh}>Name</th>
                            <th className={styles.previewTh}>Category</th>
                            <th className={styles.previewTh}>Price</th>
                            <th className={styles.previewTh}>SKU</th>
                            <th className={styles.previewTh}>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(importAnalysis?.rows || []).slice(0, 25).map((r, i) => (
                            <tr key={i}>
                              <td className={styles.previewTd}>{r.name}</td>
                              <td className={styles.previewTd}>{r.category || 'General Items'}</td>
                              <td className={styles.previewTd}>{formatPKR(Number(r.price) || 0)}</td>
                              <td className={styles.previewTd}>{r.skuCode || '-'}</td>
                              <td className={styles.previewTd}>
                                <Badge
                                  size="small"
                                  appearance="tint"
                                  color={r.isDuplicate ? 'warning' : 'success'}
                                >
                                  {r.isDuplicate ? 'Duplicate' : 'New'}
                                </Badge>
                              </td>
                            </tr>
                          ))}
                          {(importAnalysis?.rows.length || 0) > 25 && (
                            <tr>
                              <td colSpan={5} className={styles.previewTd} style={{ textAlign: 'center', color: tokens.colorNeutralForeground3 }}>
                                ...and {(importAnalysis?.rows.length || 0) - 25} more items
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    <div className={styles.optionsBox}>
                      <Checkbox
                        checked={resetStock}
                        onChange={(_, d) => setResetStock(!!d.checked)}
                        label="Reset Opening Stock to 0 (Naye client setup ke liye recommended)"
                      />
                      {(importAnalysis?.dupCount ?? 0) > 0 && (
                        <div>
                          <Caption1 style={{ fontWeight: 600, display: 'block', marginBottom: '4px' }}>
                            Duplicate Items Handling ({importAnalysis?.dupCount} matching SKU / Name):
                          </Caption1>
                          <RadioGroup
                            layout="horizontal"
                            value={duplicateMode}
                            onChange={(_, d) => setDuplicateMode(d.value as 'skip' | 'update')}
                          >
                            <Radio value="skip" label="Skip Duplicates" />
                            <Radio value="update" label="Update Existing Prices & Details" />
                          </RadioGroup>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={handleClose} disabled={isImporting}>
              Cancel
            </Button>
            {mode === 'export' ? (
              <Button
                appearance="primary"
                icon={<ArrowDownload20Regular />}
                onClick={handleExport}
                disabled={exportTargetProducts.length === 0}
              >
                Download {exportFormat.toUpperCase()} ({exportTargetProducts.length})
              </Button>
            ) : (
              <Button
                appearance="primary"
                icon={isImporting ? <Spinner size="tiny" /> : <ArrowUpload20Regular />}
                onClick={handleRunImport}
                disabled={!parsedData || isImporting}
              >
                {isImporting ? 'Importing...' : `Import ${parsedData?.products.length || 0} Items`}
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
