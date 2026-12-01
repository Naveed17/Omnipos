import React from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from '@fluentui/react-components';
import { ArrowClockwise20Regular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@/components/win11';
import { formatPKR } from '@/lib/utils';
import { RemoteActivityEntry, remoteGet } from './remoteApi';

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '24px', boxSizing: 'border-box' },
  panel: {
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    overflow: 'hidden',
  },
  muted: { color: tokens.colorNeutralForeground3 },
  num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
});

/** Who did what at the shop: the cashier PC's activity log, newest first. */
export function RemoteActivity(): React.JSX.Element {
  const styles = useStyles();
  const feed = useQuery({
    queryKey: ['remote', 'activity'],
    queryFn: () => remoteGet<{ entries: RemoteActivityEntry[] }>('/admin/activity?limit=200').then((r) => r.entries),
    refetchInterval: 60_000,
  });

  return (
    <div className={styles.page}>
      <PageHeader
        title="Activity"
        subtitle="Sales, returns, stock and price changes recorded on the cashier PC"
        actions={
          <Button icon={<ArrowClockwise20Regular />} onClick={() => void feed.refetch()} disabled={feed.isFetching}>
            Refresh
          </Button>
        }
      />
      {feed.isError && (
        <MessageBar intent="error">
          <MessageBarBody>{(feed.error as Error).message}</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.panel}>
        {feed.isLoading ? (
          <Spinner label="Loading…" style={{ padding: 24 }} />
        ) : (
          <Table size="small" aria-label="Activity">
            <TableHeader>
              <TableRow>
                <TableHeaderCell style={{ width: 170 }}>When</TableHeaderCell>
                <TableHeaderCell style={{ width: 140 }}>Who</TableHeaderCell>
                <TableHeaderCell>What</TableHeaderCell>
                <TableHeaderCell className={styles.num} style={{ width: 130 }}>
                  Amount
                </TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(feed.data || []).map((e) => (
                <TableRow key={e.id}>
                  <TableCell>
                    <Caption1>{new Date(e.data.at).toLocaleString()}</Caption1>
                  </TableCell>
                  <TableCell>
                    <Caption1>{e.data.userName || '—'}</Caption1>
                  </TableCell>
                  <TableCell>
                    <Body1>{e.data.summary}</Body1>
                    {e.data.status && e.data.status !== 'ok' && (
                      <Badge appearance="tint" color="danger" size="small" style={{ marginLeft: 8 }}>
                        {e.data.status}
                      </Badge>
                    )}
                    <Caption1 className={styles.muted} block>
                      {e.data.entity}
                    </Caption1>
                  </TableCell>
                  <TableCell className={styles.num}>{e.data.amount ? formatPKR(e.data.amount) : ''}</TableCell>
                </TableRow>
              ))}
              {!feed.data?.length && (
                <TableRow>
                  <TableCell colSpan={4}>
                    <Caption1 className={styles.muted}>No activity received yet.</Caption1>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}
