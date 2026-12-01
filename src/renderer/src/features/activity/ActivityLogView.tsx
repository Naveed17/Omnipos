import React, { useMemo, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Dropdown,
  Input,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from '@fluentui/react-components';
import { ArrowClockwise20Regular, ArrowDownload20Regular, Search20Regular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@/components/win11';
import { CustomDateField } from '@/components/ui/CustomDateField';
import { posApi, ActivityLogRow } from '@/lib/api';
import { formatPKR } from '@/lib/utils';

type Period = 'today' | 'yesterday' | 'week' | 'month' | 'all' | 'custom';

const PERIODS: { key: Period; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'Last 7 days' },
  { key: 'month', label: 'Last 30 days' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom' },
];

const PAGE = 100;

function periodRange(p: Period, from: string, to: string): { from?: string; to?: string } {
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
  const endOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
  const now = new Date();
  if (p === 'today') return { from: startOf(now).toISOString(), to: endOf(now).toISOString() };
  if (p === 'yesterday') {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    return { from: startOf(y).toISOString(), to: endOf(y).toISOString() };
  }
  if (p === 'week' || p === 'month') {
    const s = new Date(now);
    s.setDate(s.getDate() - (p === 'week' ? 6 : 29));
    return { from: startOf(s).toISOString(), to: endOf(now).toISOString() };
  }
  if (p === 'custom') {
    return {
      from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
      to: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
    };
  }
  return {};
}

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    padding: '0 24px 24px',
    height: '100%',
    boxSizing: 'border-box',
    overflowY: 'auto',
  },
  filters: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    padding: '12px',
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
  },
  chips: { display: 'flex', gap: '4px', flexWrap: 'wrap' },
  tableWrap: {
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    overflowX: 'auto',
    // Keep full height so the page (not this box) scrolls vertically.
    flexShrink: 0,
  },
  row: { cursor: 'pointer' },
  when: { whiteSpace: 'nowrap', color: tokens.colorNeutralForeground2 },
  summary: { wordBreak: 'break-word' },
  details: {
    margin: 0,
    padding: '10px 12px',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    backgroundColor: tokens.colorNeutralBackground3,
    borderRadius: tokens.borderRadiusMedium,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    maxHeight: '320px',
    overflowY: 'auto',
  },
  footer: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' },
  empty: { padding: '32px', textAlign: 'center', color: tokens.colorNeutralForeground3 },
});

function statusBadge(status: string) {
  if (status === 'refused') return <Badge appearance="tint" color="warning">Refused</Badge>;
  if (status === 'failed') return <Badge appearance="tint" color="danger">Failed</Badge>;
  return <Badge appearance="tint" color="success">Done</Badge>;
}

export function ActivityLogView(): React.JSX.Element {
  const styles = useStyles();
  const [period, setPeriod] = useState<Period>('today');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [user, setUser] = useState('');
  const [entity, setEntity] = useState('');
  const [status, setStatus] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);

  const range = useMemo(() => periodRange(period, customFrom, customTo), [period, customFrom, customTo]);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['activity-log', range, user, entity, status, search, limit],
    queryFn: () => posApi.fetchActivityLog({ ...range, user, entity, status, search, limit }),
    staleTime: 10_000,
  });

  const rows: ActivityLogRow[] = data?.rows || [];
  const total = data?.total || 0;

  const exportCsv = async () => {
    const all = await posApi.fetchActivityLog({ ...range, user, entity, status, search, limit: 1000 });
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      ['Date & time', 'User', 'Role', 'Section', 'Action', 'What happened', 'Amount (PKR)', 'Result', 'Record id'],
      ...all.rows.map((r) => [
        new Date(r.at).toLocaleString(),
        r.userName || '—',
        r.userRole || '',
        r.entity,
        r.action,
        r.summary,
        r.amount ?? '',
        r.status,
        r.entityId || '',
      ]),
    ];
    const csv = lines.map((l) => l.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `Omnipos_Activity_Log_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className={styles.root}>
      <PageHeader
        title="Activity Log"
        subtitle="Who did what and when: sales, returns, stock in / out, price changes, khata, expenses, cash drawer, sign-ins and settings"
        actions={
          <>
            <Button icon={<ArrowClockwise20Regular />} onClick={() => refetch()} disabled={isFetching}>
              Refresh
            </Button>
            <Button icon={<ArrowDownload20Regular />} onClick={exportCsv} disabled={total === 0}>
              Export CSV
            </Button>
          </>
        }
      />

      <div className={styles.filters}>
        <div className={styles.chips}>
          {PERIODS.map((p) => (
            <Button
              key={p.key}
              size="small"
              appearance={period === p.key ? 'primary' : 'subtle'}
              onClick={() => {
                setPeriod(p.key);
                setLimit(PAGE);
              }}
            >
              {p.label}
            </Button>
          ))}
        </div>
        {period === 'custom' && (
          <>
            <CustomDateField value={customFrom} onChange={setCustomFrom} max={customTo || undefined} aria-label="From date" />
            <Caption1>to</Caption1>
            <CustomDateField value={customTo} onChange={setCustomTo} min={customFrom || undefined} aria-label="To date" />
          </>
        )}
        <Dropdown
          placeholder="All users"
          value={user || 'All users'}
          selectedOptions={[user]}
          onOptionSelect={(_e, d) => {
            setUser(d.optionValue || '');
            setLimit(PAGE);
          }}
          style={{ minWidth: '150px' }}
        >
          <Option value="">All users</Option>
          {(data?.users || []).map((u) => (
            <Option key={u} value={u}>
              {u}
            </Option>
          ))}
        </Dropdown>
        <Dropdown
          placeholder="All sections"
          value={entity || 'All sections'}
          selectedOptions={[entity]}
          onOptionSelect={(_e, d) => {
            setEntity(d.optionValue || '');
            setLimit(PAGE);
          }}
          style={{ minWidth: '160px' }}
        >
          <Option value="">All sections</Option>
          {(data?.entities || []).map((e) => (
            <Option key={e} value={e}>
              {e}
            </Option>
          ))}
        </Dropdown>
        <Dropdown
          value={status === 'ok' ? 'Done' : status === 'refused' ? 'Refused' : status === 'failed' ? 'Failed' : 'Any result'}
          selectedOptions={[status]}
          onOptionSelect={(_e, d) => {
            setStatus(d.optionValue || '');
            setLimit(PAGE);
          }}
          style={{ minWidth: '120px' }}
        >
          <Option value="">Any result</Option>
          <Option value="ok">Done</Option>
          <Option value="refused">Refused</Option>
          <Option value="failed">Failed</Option>
        </Dropdown>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(searchInput.trim());
            setLimit(PAGE);
          }}
          style={{ flex: '1 1 220px', display: 'flex' }}
        >
          <Input
            contentBefore={<Search20Regular />}
            placeholder="Search item, bill no, customer… (Enter)"
            value={searchInput}
            onChange={(_e, d) => setSearchInput(d.value)}
            onBlur={() => setSearch(searchInput.trim())}
            style={{ flex: 1 }}
          />
        </form>
      </div>

      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{(error as Error).message}</MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.tableWrap}>
        {isLoading ? (
          <div className={styles.empty}>
            <Spinner label="Loading activity…" />
          </div>
        ) : rows.length === 0 ? (
          <div className={styles.empty}>
            <Body1>No activity in this period.</Body1>
          </div>
        ) : (
          <Table size="small" aria-label="Activity log">
            <TableHeader>
              <TableRow>
                <TableHeaderCell style={{ width: '160px' }}>Date & time</TableHeaderCell>
                <TableHeaderCell style={{ width: '140px' }}>User</TableHeaderCell>
                <TableHeaderCell style={{ width: '130px' }}>Section</TableHeaderCell>
                <TableHeaderCell>What happened</TableHeaderCell>
                <TableHeaderCell style={{ width: '120px' }}>Amount</TableHeaderCell>
                <TableHeaderCell style={{ width: '90px' }}>Result</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <React.Fragment key={r.id}>
                  <TableRow className={styles.row} onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
                    <TableCell className={styles.when}>{new Date(r.at).toLocaleString()}</TableCell>
                    <TableCell>
                      <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <Body1>{r.userName || '—'}</Body1>
                        {r.userRole && <Caption1 style={{ color: tokens.colorNeutralForeground3 }}>{r.userRole}</Caption1>}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge appearance="outline" color="informative">
                        {r.entity}
                      </Badge>
                    </TableCell>
                    <TableCell className={styles.summary}>{r.summary}</TableCell>
                    <TableCell>{r.amount !== null && r.amount !== undefined && r.amount !== 0 ? formatPKR(r.amount) : ''}</TableCell>
                    <TableCell>{statusBadge(r.status)}</TableCell>
                  </TableRow>
                  {open === r.id && (
                    <TableRow>
                      <TableCell colSpan={6}>
                        <Caption1>
                          Action: {r.action}
                          {r.entityId ? ` · Record: ${r.entityId}` : ''}
                          {r.path ? ` · ${r.method} ${r.path}` : r.source === 'app' ? ' · recorded by the app' : ''}
                        </Caption1>
                        {r.details !== null && r.details !== undefined && (
                          <pre className={styles.details}>{JSON.stringify(r.details, null, 2)}</pre>
                        )}
                      </TableCell>
                    </TableRow>
                  )}
                </React.Fragment>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <div className={styles.footer}>
        <Caption1>
          Showing {rows.length} of {total} entries
        </Caption1>
        {rows.length < total && (
          <Button onClick={() => setLimit((l) => l + PAGE)} disabled={isFetching}>
            Show more
          </Button>
        )}
      </div>
    </div>
  );
}
