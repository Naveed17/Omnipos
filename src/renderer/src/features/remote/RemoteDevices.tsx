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
  tokens,
} from '@fluentui/react-components';
import { Checkmark20Regular, Delete20Regular, Desktop24Regular, Phone24Regular, Laptop24Regular } from '@fluentui/react-icons';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@/components/win11';
import { useConfirmDialog } from '@/context/AppNotificationContext';
import { RemoteDevice, remoteGet, remotePost } from './remoteApi';
import { timeAgo } from './remoteFormat';

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '24px', boxSizing: 'border-box' },
  list: { display: 'flex', flexDirection: 'column', gap: '8px' },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '14px',
    padding: '14px 16px',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  icon: { color: tokens.colorNeutralForeground3, display: 'flex' },
  grow: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' },
  muted: { color: tokens.colorNeutralForeground3 },
  actions: { display: 'flex', gap: '6px' },
});

const ROLE: Record<RemoteDevice['role'], { label: string; icon: React.ReactNode }> = {
  'cashier-desktop': { label: 'Cashier PC', icon: <Desktop24Regular /> },
  'admin-desktop': { label: 'Admin PC', icon: <Laptop24Regular /> },
  'admin-mobile': { label: 'Admin phone', icon: <Phone24Regular /> },
};

/** The shop's online devices: at most one active per role. Approve a waiting device or remove one. */
export function RemoteDevices({ selfId }: { selfId: string | null }): React.JSX.Element {
  const styles = useStyles();
  const confirm = useConfirmDialog();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const q = useQuery({
    queryKey: ['remote', 'devices'],
    queryFn: () => remoteGet<{ devices: RemoteDevice[]; limit: number }>('/admin/devices'),
    refetchInterval: 30_000,
  });

  const act = async (d: RemoteDevice, action: 'approve' | 'revoke') => {
    const role = ROLE[d.role].label;
    const ok = await confirm(
      action === 'approve'
        ? {
            title: `Approve ${d.name}?`,
            message: `It becomes this shop's ${role}. The ${role} connected now is removed.`,
            confirmLabel: 'Approve',
          }
        : {
            title: `Remove ${d.name}?`,
            message: `It stops syncing at once. To use it again it must be connected and approved again.`,
            confirmLabel: 'Remove',
            intent: 'danger',
          }
    );
    if (!ok) return;
    setBusy(d.id);
    setError('');
    try {
      await remotePost(`/admin/devices/${encodeURIComponent(d.id)}/${action}`);
      await q.refetch();
    } catch (err: any) {
      setError(err?.message || 'Could not change the device.');
    } finally {
      setBusy(null);
    }
  };

  const devices = (q.data?.devices || []).filter((d) => d.status !== 'revoked');

  return (
    <div className={styles.page}>
      <PageHeader title="Devices" subtitle="One cashier PC, one admin PC and one admin phone can be online for this shop." />
      {(error || q.isError) && (
        <MessageBar intent="error">
          <MessageBarBody>{error || (q.error as Error).message}</MessageBarBody>
        </MessageBar>
      )}
      {q.isLoading ? (
        <Spinner label="Loading…" />
      ) : (
        <div className={styles.list}>
          {devices.map((d) => {
            const isSelf = !!selfId && d.id === selfId;
            return (
              <div key={d.id} className={styles.row}>
                <span className={styles.icon}>{ROLE[d.role].icon}</span>
                <div className={styles.grow}>
                  <Body1>
                    {d.name} {isSelf && <Caption1 className={styles.muted}>(this PC)</Caption1>}
                  </Body1>
                  <Caption1 className={styles.muted}>
                    {ROLE[d.role].label} · connected {timeAgo(d.createdAt)} · last seen {timeAgo(d.lastSeenAt)}
                    {d.role === 'cashier-desktop' ? ` · last data ${timeAgo(d.lastPushAt)}` : ''}
                  </Caption1>
                </div>
                <Badge appearance="tint" color={d.status === 'active' ? 'success' : 'warning'}>
                  {d.status === 'active' ? 'Active' : 'Waiting for approval'}
                </Badge>
                <div className={styles.actions}>
                  {d.status === 'pending' && (
                    <Button size="small" appearance="primary" icon={<Checkmark20Regular />} disabled={busy === d.id} onClick={() => void act(d, 'approve')}>
                      Approve
                    </Button>
                  )}
                  {!isSelf && (
                    <Button size="small" icon={<Delete20Regular />} disabled={busy === d.id} onClick={() => void act(d, 'revoke')}>
                      Remove
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          {!devices.length && <Caption1 className={styles.muted}>No devices.</Caption1>}
        </div>
      )}
    </div>
  );
}
