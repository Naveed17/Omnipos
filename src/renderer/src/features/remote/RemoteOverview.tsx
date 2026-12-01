import React, { useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Spinner,
  Subtitle2,
  tokens,
} from '@fluentui/react-components';
import { ArrowClockwise20Regular, ChevronLeft20Regular, ChevronRight20Regular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { KpiTile, PageHeader } from '@/components/win11';
import { formatPKR } from '@/lib/utils';
import { DailySummary, RangeSummary, remoteGet, shiftDay, todayLocal } from './remoteApi';
import { timeAgo } from './remoteFormat';

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '24px', boxSizing: 'border-box' },
  kpis: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px' },
  cols: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '12px' },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    padding: '16px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  row: { display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'baseline' },
  muted: { color: tokens.colorNeutralForeground3 },
  dayNav: { display: 'flex', alignItems: 'center', gap: '4px' },
  dayInput: {
    height: '32px',
    padding: '0 8px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
  },
  bars: { display: 'flex', alignItems: 'flex-end', gap: '6px', height: '96px' },
  barCol: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', height: '100%', justifyContent: 'flex-end' },
  bar: { width: '100%', maxWidth: '28px', borderRadius: '4px 4px 0 0', backgroundColor: tokens.colorBrandBackground },
});

const PAY_LABEL: Record<string, string> = { cash: 'Cash', card: 'Card', online: 'Online', khata: 'Khata (credit)', other: 'Other' };

export function RemoteOverview(): React.JSX.Element {
  const styles = useStyles();
  const [day, setDay] = useState(todayLocal());
  const isToday = day === todayLocal();

  const daily = useQuery({
    queryKey: ['remote', 'daily', day],
    queryFn: () => remoteGet<DailySummary>(`/admin/summary/daily?date=${day}`),
    refetchInterval: isToday ? 60_000 : false,
  });
  const week = useQuery({
    queryKey: ['remote', 'range', day],
    queryFn: () => remoteGet<RangeSummary>(`/admin/summary/range?from=${shiftDay(day, -6)}&to=${day}`),
  });

  const d = daily.data;
  const r = d?.report;
  const max = Math.max(1, ...(week.data?.days || []).map((x) => x.netSales));
  const tillStale = d?.till?.lastPushAt ? Date.now() - new Date(d.till.lastPushAt).getTime() > 30 * 60_000 : true;

  return (
    <div className={styles.page}>
      <PageHeader
        title="Overview"
        subtitle={isToday ? 'Today at your shop, as the cashier PC reports it' : `Day report for ${day}`}
        actions={
          <div className={styles.dayNav}>
            <Button appearance="subtle" icon={<ChevronLeft20Regular />} aria-label="Previous day" onClick={() => setDay(shiftDay(day, -1))} />
            <input
              type="date"
              className={styles.dayInput}
              value={day}
              max={todayLocal()}
              onChange={(e) => e.target.value && setDay(e.target.value)}
              aria-label="Day"
            />
            <Button
              appearance="subtle"
              icon={<ChevronRight20Regular />}
              aria-label="Next day"
              disabled={isToday}
              onClick={() => setDay(shiftDay(day, 1))}
            />
            <Button icon={<ArrowClockwise20Regular />} onClick={() => void daily.refetch()} disabled={daily.isFetching}>
              Refresh
            </Button>
          </div>
        }
      />

      {daily.isError && (
        <MessageBar intent="error">
          <MessageBarBody>{(daily.error as Error).message}</MessageBarBody>
        </MessageBar>
      )}

      {d && (
        <MessageBar intent={!d.till ? 'warning' : tillStale && isToday ? 'warning' : 'info'}>
          <MessageBarBody>
            {!d.till
              ? 'No cashier PC is connected yet. Turn on Online sync on the cashier PC (Settings → Backup).'
              : `Cashier PC "${d.till.name}" last sent data ${timeAgo(d.till.lastPushAt)}.`}
            {d.pendingCommands > 0 && ` ${d.pendingCommands} change(s) waiting for the cashier PC.`}
          </MessageBarBody>
        </MessageBar>
      )}

      {daily.isLoading ? (
        <Spinner label="Loading…" />
      ) : (
        <>
          <div className={styles.kpis}>
            <KpiTile label="Net sales" value={formatPKR(r?.netSales ?? 0)} footer={`${r?.totalOrdersCount ?? 0} bills`} />
            <KpiTile
              label="Gross profit"
              value={formatPKR(r?.grossProfit ?? 0)}
              tone={(r?.grossProfit ?? 0) < 0 ? 'danger' : 'success'}
              footer={r && !r.isRealCostUsed ? 'Some items have no cost — profit is estimated' : 'Sales minus cost of goods'}
            />
            <KpiTile label="Expenses" value={formatPKR(r?.totalExpenses ?? 0)} />
            <KpiTile
              label="Net profit"
              value={formatPKR(r?.netProfit ?? 0)}
              tone={(r?.netProfit ?? 0) < 0 ? 'danger' : 'neutral'}
              footer={`Returns ${formatPKR(r?.totalRefunds ?? 0)}`}
            />
          </div>

          {!r && <Body1 className={styles.muted}>No report from the cashier PC for this day yet.</Body1>}

          <div className={styles.cols}>
            <section className={styles.panel}>
              <Subtitle2>Payments</Subtitle2>
              {Object.entries(r?.paymentBreakdown || {})
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className={styles.row}>
                    <Body1>{PAY_LABEL[k] || k}</Body1>
                    <Body1>{formatPKR(v)}</Body1>
                  </div>
                ))}
              {d?.drawer && (
                <>
                  <div className={styles.row}>
                    <Caption1 className={styles.muted}>Cash drawer ({d.drawer.status || 'open'})</Caption1>
                    <Caption1 className={styles.muted}>
                      Opening {formatPKR(d.drawer.openingFloat ?? 0)}
                      {d.drawer.closingCash != null ? ` · Closed with ${formatPKR(d.drawer.closingCash)}` : ''}
                    </Caption1>
                  </div>
                </>
              )}
            </section>

            <section className={styles.panel}>
              <Subtitle2>Top selling</Subtitle2>
              {(r?.topSellingItems || []).slice(0, 6).map((it) => (
                <div key={it.key} className={styles.row}>
                  <Body1>{it.name}</Body1>
                  <Caption1 className={styles.muted}>
                    {it.quantity} sold · {formatPKR(it.revenue)}
                  </Caption1>
                </div>
              ))}
              {!r?.topSellingItems?.length && <Caption1 className={styles.muted}>No sales.</Caption1>}
            </section>

            <section className={styles.panel}>
              <Subtitle2>Low stock</Subtitle2>
              {(d?.stockAlerts || []).slice(0, 8).map((a) => (
                <div key={a.productId} className={styles.row}>
                  <Body1>{a.productName}</Body1>
                  <Badge appearance="tint" color={a.level === 'out' ? 'danger' : 'warning'}>
                    {a.level === 'out' ? 'Out of stock' : `${a.stockAtAlert} left`}
                  </Badge>
                </div>
              ))}
              {!d?.stockAlerts?.length && <Caption1 className={styles.muted}>No low-stock alerts.</Caption1>}
            </section>
          </div>

          <section className={styles.panel}>
            <div className={styles.row}>
              <Subtitle2>Last 7 days</Subtitle2>
              <Caption1 className={styles.muted}>
                Net sales {formatPKR(week.data?.total.netSales ?? 0)} · Net profit {formatPKR(week.data?.total.netProfit ?? 0)}
              </Caption1>
            </div>
            <div className={styles.bars} aria-label="Net sales per day">
              {Array.from({ length: 7 }, (_, i) => shiftDay(day, i - 6)).map((date) => {
                const v = week.data?.days.find((x) => x.date === date)?.netSales ?? 0;
                return (
                  <div key={date} className={styles.barCol} title={`${date}: ${formatPKR(v)}`}>
                    <div className={styles.bar} style={{ height: `${Math.max(2, (v / max) * 80)}px`, opacity: date === day ? 1 : 0.55 }} />
                    <Caption1 className={styles.muted}>{date.slice(8)}</Caption1>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
