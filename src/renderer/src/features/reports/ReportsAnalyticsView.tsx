import React, { useState, useMemo } from 'react';
import { CustomDateField } from '@/components/ui/CustomDateField';
import {
  makeStyles,
  tokens,
  Card,
  Subtitle1,
  Body1,
  Caption1,
  Badge,
  ProgressBar,
  mergeClasses,
  Button,
  Skeleton,
  SkeletonItem,
} from '@fluentui/react-components';
import {
  ArrowTrendingLines24Regular,
  Money24Regular,
  ShoppingBag24Regular,
  Receipt24Regular,
  ArrowClockwise20Regular,
  BuildingShop24Regular,
  ArrowCounterclockwise24Regular,
  Tag24Regular,
  Calendar20Regular,
  ArrowDownload20Regular,
  CheckmarkCircle20Filled,
  Info16Regular,
} from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { posApi } from '@/lib/api';
import { Product, Order, OrderRefund, StockMovement } from '@shared/types';
import { computeProfitReport } from '@shared/salesReport';
import { formatPKR } from '@/lib/utils';

import { useReportsAnalyticsStyles, useStyles } from './reportsAnalytics.styles';

export type DateFilterType = 'today' | 'yesterday' | 'week' | 'month' | 'last_month' | 'all' | 'custom';

function getDateRange(filter: DateFilterType, customStart?: string, customEnd?: string): { start: Date; end: Date } {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  let start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);

  if (filter === 'yesterday') {
    start.setDate(start.getDate() - 1);
    const yesterdayEnd = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 23, 59, 59, 999);
    return { start, end: yesterdayEnd };
  } else if (filter === 'week') {
    start.setDate(start.getDate() - 6);
  } else if (filter === 'month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  } else if (filter === 'last_month') {
    start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    return { start, end: lastMonthEnd };
  } else if (filter === 'all') {
    start = new Date(2000, 0, 1);
  } else if (filter === 'custom' && customStart) {
    start = new Date(customStart + 'T00:00:00');
    const customEndDate = customEnd ? new Date(customEnd + 'T23:59:59') : end;
    return { start, end: customEndDate };
  }

  return { start, end };
}

export function ReportsAnalyticsView(): React.JSX.Element {
  const styles = useReportsAnalyticsStyles();
  const [dateFilter, setDateFilter] = useState<DateFilterType>('today');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  // Queries using posApi with React Query caching across app
  const { data: products = [], isLoading: loadingProducts } = useQuery<Product[]>({
    queryKey: ['products'],
    queryFn: () => posApi.fetchProducts(),
    staleTime: 60_000,
  });

  const { data: orders = [], isLoading: loadingOrders, isFetching: fetchingOrders, refetch } = useQuery<Order[]>({
    queryKey: ['orders'],
    queryFn: () => posApi.fetchOrders(),
    staleTime: 30_000,
  });

  const { data: refunds = [], isLoading: loadingRefunds, isFetching: fetchingRefunds } = useQuery<OrderRefund[]>({
    queryKey: ['refunds'],
    queryFn: () => posApi.fetchRefunds(),
    staleTime: 60_000,
  });

  const { data: allExpenses = [], isLoading: loadingExpenses, isFetching: fetchingExpenses } = useQuery({
    queryKey: ['expenses'],
    queryFn: () => posApi.fetchExpenses(),
    staleTime: 60_000,
  });

  const isInitialLoading = (loadingProducts || loadingOrders) && products.length === 0 && orders.length === 0;

  const { data: movements = [], isFetching: fetchingMovements } = useQuery<StockMovement[]>({
    queryKey: ['stock-movements', 'all'],
    queryFn: () => posApi.fetchStockMovements(),
    staleTime: 60_000,
  });

  const isFetching = fetchingOrders || fetchingRefunds || fetchingExpenses || fetchingMovements;

  // Same arithmetic as the backend's /api/reports/analytics (src/shared/salesReport.ts):
  // settled sales only, returns on their own date, cost of goods from the stock ledger.
  const report = useMemo(() => {
    const { start, end } = getDateRange(dateFilter, customStart, customEnd);
    const r = computeProfitReport({
      orders: orders as any,
      refunds: refunds as any,
      expenses: allExpenses as any,
      products: products as any,
      movements: movements as any,
      start,
      end,
    });
    return { ...r, topSellingItems: r.topProfitItems.map((i) => ({ name: i.name, count: i.quantity, revenue: i.revenue, profit: i.profit })) };
  }, [dateFilter, customStart, customEnd, products, orders, refunds, allExpenses, movements]);

  const grossSales = report?.totalGrossSales || 0;
  const totalDiscounts = report?.totalDiscounts || 0;
  const totalRefunds = report?.totalRefunds || 0;
  const netSales = report?.netSales ?? grossSales - totalRefunds;
  const unitsWithoutCost = report?.unitsWithoutCost || 0;
  const totalCharges = report?.totalCharges || 0;
  const cogs = report?.estimatedCOGS || 0;
  const isRealCostUsed = report?.isRealCostUsed || false;
  const expenses = report?.totalExpenses || 0;
  const netProfit = report?.netProfit || 0;
  const totalOrders = report?.totalOrdersCount || 0;
  const totalRefundsCount = report?.totalRefundsCount || 0;
  const topItems = report?.topSellingItems || [];

  const netMarginPct = netSales > 0 ? Math.round((netProfit / netSales) * 100) : 0;
  const grossMarginPct = netSales > 0 ? Math.round(((netSales - cogs) / netSales) * 100) : 0;

  // Export CSV Handler
  const handleExportCsv = () => {
    const rows = [
      ['Omnipos Financial P&L Report'],
      ['Period', dateFilter.toUpperCase(), customStart ? `From ${customStart} to ${customEnd}` : ''],
      ['Generated At', new Date().toLocaleString()],
      [''],
      ['Metric', 'Amount (PKR)'],
      ['Total Gross Sales', grossSales],
      ['Total Discounts', totalDiscounts],
      ['Sales Returns & Refunds', totalRefunds],
      ['Net Realized Sales', netSales],
      ['Cost of Goods Sold (from stock ledger)', cogs],
      ['Units sold with no cost price', unitsWithoutCost],
      ['Delivery / other charges', totalCharges],
      ['Operational Expenses', expenses],
      ['Net Clean Profit', netProfit],
      ['Net Profit Margin %', `${netMarginPct}%`],
      ['Total Orders Completed', totalOrders],
      [''],
      ['Top Products by Profit', 'Quantity Sold (net of returns)', 'Revenue (PKR)', 'Profit (PKR)'],
      ...topItems.map((item) => [item.name, item.count, item.revenue, item.profit]),
    ];

    // Quote every cell so names with commas or quotes stay in one column
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = rows.map((e) => e.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `Omnipos_PL_Report_${dateFilter}_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className={styles.container}>
      {/* ── Page Header ── */}
      <div className={styles.pageHeader}>
        <div className={styles.headerTitleCol}>
          <Subtitle1 as="h1" className={styles.headerTitle}>
            Reports
          </Subtitle1>
          <Caption1 as="p" className={styles.headerSubtitle}>
            Profit and loss: sales, returns, cost of goods, expenses and margin
          </Caption1>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <Button
            appearance="secondary"
            icon={<ArrowDownload20Regular />}
            onClick={handleExportCsv}
            disabled={isInitialLoading}
            title="Export the summary as a CSV file (opens in Excel)"
          >
            Export CSV
          </Button>
          {isInitialLoading ? (
            <Skeleton animation="wave">
              <SkeletonItem shape="rectangle" style={{ width: '110px', height: '28px', borderRadius: '8px' }} />
            </Skeleton>
          ) : (
            <Badge appearance="tint" color={netProfit >= 0 ? 'success' : 'danger'} size="large">
              {netProfit >= 0 ? `Profitable (${netMarginPct}%)` : `Loss (${netMarginPct}%)`}
            </Badge>
          )}
        </div>
      </div>

      {/* ── Quick Date Range Filter Bar ── */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          padding: '12px 16px',
          backgroundColor: tokens.colorNeutralBackground1,
          borderRadius: '8px',
          border: `1px solid ${tokens.colorNeutralStroke2}`,
          boxShadow: tokens.shadow2,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <Calendar20Regular style={{ color: '#E51937', marginRight: '4px' }} />
          {[
            { key: 'today', label: 'Today' },
            { key: 'yesterday', label: 'Yesterday' },
            { key: 'week', label: 'Last 7 Days' },
            { key: 'month', label: 'This Month' },
            { key: 'last_month', label: 'Last Month' },
            { key: 'all', label: 'All Time' },
            { key: 'custom', label: 'Custom Range' },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setDateFilter(item.key as DateFilterType)}
              style={{
                padding: '5px 12px',
                borderRadius: '6px',
                border: `1px solid ${dateFilter === item.key ? '#E51937' : tokens.colorNeutralStroke2}`,
                backgroundColor: dateFilter === item.key ? 'rgba(229, 25, 55, 0.1)' : 'transparent',
                color: dateFilter === item.key ? '#E51937' : tokens.colorNeutralForeground1,
                fontSize: '12px',
                fontWeight: dateFilter === item.key ? 600 : 400,
                cursor: 'pointer',
                transition: 'all 0.12s ease',
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        {dateFilter === 'custom' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <CustomDateField value={customStart} onChange={setCustomStart} max={customEnd || undefined} aria-label="From date" />
            <span style={{ fontSize: '12px', color: tokens.colorNeutralForeground3 }}>to</span>
            <CustomDateField value={customEnd} onChange={setCustomEnd} min={customStart || undefined} aria-label="To date" />
          </div>
        )}
      </div>

      {/* Subtle Progress Bar on background fetch/recalculation */}
      {isFetching && (
        <div style={{ height: '3px', marginTop: '6px', marginBottom: '2px', borderRadius: '2px', overflow: 'hidden' }}>
          <ProgressBar thickness="medium" color="brand" />
        </div>
      )}

      {/* P&L Statement Grid */}
      <div className={styles.pnlGrid} style={{ opacity: isFetching ? 0.75 : 1, transition: 'opacity 0.2s ease' }}>
        <div className={styles.metricCard}>
          <div className={styles.metricHeader}>
            <ShoppingBag24Regular className={styles.salesIcon} />
            <Caption1 className={styles.metricLabel}>Gross sales</Caption1>
          </div>
          {isInitialLoading ? (
            <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
              <SkeletonItem shape="rectangle" style={{ width: '130px', height: '26px', borderRadius: '4px' }} />
              <SkeletonItem shape="rectangle" style={{ width: '90px', height: '14px', borderRadius: '3px' }} />
            </Skeleton>
          ) : (
            <>
              <Subtitle1 className={styles.salesValue}>{formatPKR(grossSales)}</Subtitle1>
              <Caption1 className={styles.metricSubtext}>From {totalOrders} completed orders</Caption1>
            </>
          )}
        </div>

        <div className={styles.metricCard}>
          <div className={styles.metricHeader}>
            <ArrowCounterclockwise24Regular className={styles.refundIcon} />
            <Caption1 className={styles.metricLabel}>Returns and refunds</Caption1>
          </div>
          {isInitialLoading ? (
            <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
              <SkeletonItem shape="rectangle" style={{ width: '130px', height: '26px', borderRadius: '4px' }} />
              <SkeletonItem shape="rectangle" style={{ width: '90px', height: '14px', borderRadius: '3px' }} />
            </Skeleton>
          ) : (
            <>
              <Subtitle1 className={styles.refundValue}>- {formatPKR(totalRefunds)}</Subtitle1>
              <Caption1 className={styles.metricSubtext}>{totalRefundsCount} processed returns</Caption1>
            </>
          )}
        </div>

        {(totalDiscounts > 0 || isInitialLoading) && (
          <div className={styles.metricCard}>
            <div className={styles.metricHeader}>
              <Tag24Regular className={styles.refundIcon} />
              <Caption1 className={styles.metricLabel}>Discounts</Caption1>
            </div>
            {isInitialLoading ? (
              <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
                <SkeletonItem shape="rectangle" style={{ width: '130px', height: '26px', borderRadius: '4px' }} />
                <SkeletonItem shape="rectangle" style={{ width: '90px', height: '14px', borderRadius: '3px' }} />
              </Skeleton>
            ) : (
              <>
                <Subtitle1 className={styles.refundValue}>- {formatPKR(totalDiscounts)}</Subtitle1>
                <Caption1 className={styles.metricSubtext}>Subtracted from customer gross bills</Caption1>
              </>
            )}
          </div>
        )}

        <div className={styles.metricCard}>
          <div className={styles.metricHeader}>
            <ShoppingBag24Regular className={styles.salesIcon} />
            <Caption1 className={styles.metricLabel}>Net sales</Caption1>
          </div>
          {isInitialLoading ? (
            <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
              <SkeletonItem shape="rectangle" style={{ width: '130px', height: '26px', borderRadius: '4px' }} />
              <SkeletonItem shape="rectangle" style={{ width: '90px', height: '14px', borderRadius: '3px' }} />
            </Skeleton>
          ) : (
            <>
              <Subtitle1 className={styles.salesValue}>{formatPKR(netSales)}</Subtitle1>
              <Caption1 className={styles.metricSubtext}>
                Gross sales − discounts − returns{totalCharges > 0 ? ` (incl. ${formatPKR(totalCharges)} delivery/charges)` : ''}
              </Caption1>
            </>
          )}
        </div>

        <div className={styles.metricCard}>
          <div className={styles.metricHeader}>
            <BuildingShop24Regular className={styles.cogsIcon} />
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <Caption1 className={styles.metricLabel}>Cost of goods (COGS)</Caption1>
              <Badge size="extra-small" appearance="tint" color={isRealCostUsed ? 'success' : 'warning'}>
                {isRealCostUsed ? 'Exact cost' : `${unitsWithoutCost} units no cost`}
              </Badge>
            </div>
          </div>
          {isInitialLoading ? (
            <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
              <SkeletonItem shape="rectangle" style={{ width: '130px', height: '26px', borderRadius: '4px' }} />
              <SkeletonItem shape="rectangle" style={{ width: '90px', height: '14px', borderRadius: '3px' }} />
            </Skeleton>
          ) : (
            <>
              <Subtitle1 className={styles.cogsValue}>- {formatPKR(cogs)}</Subtitle1>
              <Caption1 className={styles.metricSubtext}>
                {isRealCostUsed
                  ? 'Cost recorded on each sale in the stock ledger, less returned items'
                  : `${unitsWithoutCost} sold unit(s) have no cost price — enter their cost; profit is overstated`}
              </Caption1>
            </>
          )}
        </div>

        <div className={styles.metricCard}>
          <div className={styles.metricHeader}>
            <Money24Regular className={styles.expenseIcon} />
            <Caption1 className={styles.metricLabel}>Expenses</Caption1>
          </div>
          {isInitialLoading ? (
            <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
              <SkeletonItem shape="rectangle" style={{ width: '130px', height: '26px', borderRadius: '4px' }} />
              <SkeletonItem shape="rectangle" style={{ width: '90px', height: '14px', borderRadius: '3px' }} />
            </Skeleton>
          ) : (
            <>
              <Subtitle1 className={styles.expenseValue}>- {formatPKR(expenses)}</Subtitle1>
              <Caption1 className={styles.metricSubtext}>Rent, utilities, staff &amp; petty cash</Caption1>
            </>
          )}
        </div>

        <div
          className={mergeClasses(
            styles.metricCard,
            netProfit >= 0 ? styles.netProfitCardSuccess : styles.netProfitCardDanger
          )}
        >
          <div className={styles.metricHeader}>
            <ArrowTrendingLines24Regular
              className={netProfit >= 0 ? styles.netProfitIconSuccess : styles.netProfitIconDanger}
            />
            <Caption1 className={netProfit >= 0 ? styles.netProfitLabelSuccess : styles.netProfitLabelDanger}>
              Net profit
            </Caption1>
          </div>
          {isInitialLoading ? (
            <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
              <SkeletonItem shape="rectangle" style={{ width: '130px', height: '26px', borderRadius: '4px' }} />
              <SkeletonItem shape="rectangle" style={{ width: '90px', height: '14px', borderRadius: '3px' }} />
            </Skeleton>
          ) : (
            <>
              <Subtitle1 className={netProfit >= 0 ? styles.netProfitValueSuccess : styles.netProfitValueDanger}>
                {formatPKR(netProfit)}
              </Subtitle1>
              <Caption1 className={styles.metricSubtext}>
                Net margin <strong>{netMarginPct}%</strong>
              </Caption1>
            </>
          )}
        </div>
      </div>

      {/* Breakdown Cards */}
      <div className={styles.sectionGrid} style={{ opacity: isFetching ? 0.75 : 1, transition: 'opacity 0.2s ease' }}>
        {/* Top Selling Items */}
        <div className={styles.sectionCard}>
          <div className={styles.sectionTitleRow}>
            <Body1 className={styles.sectionTitle}>
              <ArrowTrendingLines24Regular /> Top 5 items by profit
            </Body1>
          </div>

          {isInitialLoading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '12px' }}>
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} animation="wave" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <SkeletonItem shape="rectangle" style={{ width: '150px', height: '16px', borderRadius: '4px' }} />
                    <SkeletonItem shape="rectangle" style={{ width: '100px', height: '12px', borderRadius: '3px' }} />
                  </div>
                  <SkeletonItem shape="rectangle" style={{ width: '64px', height: '24px', borderRadius: '8px' }} />
                </Skeleton>
              ))}
            </div>
          ) : topItems.length === 0 ? (
            <Body1 className={styles.emptyText}>No items sold in this date period.</Body1>
          ) : (
            <div className={styles.rankingList}>
              {topItems.map((item: any, i: number) => (
                <div key={i} className={styles.rankRow}>
                  <div className={styles.rankMetaCol}>
                    <Body1 className={styles.rankItemName}>
                      #{i + 1} {item.name}
                    </Body1>
                    <Caption1 className={styles.rankItemRevenue}>
                      Volume: {formatPKR(item.revenue)} {item.profit > 0 ? `• Profit: ${formatPKR(item.profit)}` : ''}
                    </Caption1>
                  </div>
                  <Badge appearance="filled" color="brand" size="large">
                    {item.count} Sold
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Financial Flow Ratio */}
        <div className={styles.sectionCard}>
          <div className={styles.sectionTitleRow}>
            <Body1 className={styles.sectionTitle}>
              <Receipt24Regular /> Profit margin
            </Body1>
          </div>

          {isInitialLoading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginTop: '16px' }}>
              <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <SkeletonItem shape="rectangle" style={{ width: '160px', height: '14px', borderRadius: '4px' }} />
                  <SkeletonItem shape="rectangle" style={{ width: '40px', height: '14px', borderRadius: '4px' }} />
                </div>
                <SkeletonItem shape="rectangle" style={{ width: '100%', height: '8px', borderRadius: '4px' }} />
              </Skeleton>
              <Skeleton animation="wave" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <SkeletonItem shape="rectangle" style={{ width: '180px', height: '14px', borderRadius: '4px' }} />
                  <SkeletonItem shape="rectangle" style={{ width: '40px', height: '14px', borderRadius: '4px' }} />
                </div>
                <SkeletonItem shape="rectangle" style={{ width: '100%', height: '8px', borderRadius: '4px' }} />
              </Skeleton>
            </div>
          ) : (
            <div className={styles.ratioStack}>
              <div>
                <div className={styles.ratioHeaderRow}>
                  <Caption1 className={styles.ratioLabel}>Gross Margin (Sales vs COGS)</Caption1>
                  <Caption1 className={styles.ratioValueDefault}>{grossMarginPct}%</Caption1>
                </div>
                <ProgressBar
                  value={netSales > 0 ? Math.min(1, Math.max(0, (netSales - cogs) / netSales)) : 0}
                  color="brand"
                />
              </div>

              <div>
                <div className={styles.ratioHeaderRow}>
                  <Caption1 className={styles.ratioLabel}>Net Profit Margin (Final Take Home)</Caption1>
                  <Caption1 className={netProfit >= 0 ? styles.ratioValueSuccess : styles.ratioValueDanger}>
                    {netMarginPct}%
                  </Caption1>
                </div>
                <ProgressBar
                  value={netSales > 0 ? Math.min(1, Math.max(0, netProfit / netSales)) : 0}
                  color={netProfit >= 0 ? 'success' : 'error'}
                />
              </div>

              <div className={styles.formulaBox}>
                <Caption1 className={styles.formulaText}>
                  Formula: Net Profit = Net Sales ({formatPKR(netSales)}) - COGS ({formatPKR(cogs)}) - Expenses ({formatPKR(expenses)}).
                </Caption1>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
