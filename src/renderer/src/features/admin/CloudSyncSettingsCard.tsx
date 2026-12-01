import React, { useCallback, useEffect, useState } from 'react';
import {
  mergeClasses,
  Badge,
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  Spinner,
  Switch,
  Text,
} from '@fluentui/react-components';
import { ArrowSync20Regular, CloudSync24Regular } from '@fluentui/react-icons';
import { useAppToast } from '../../context/AppNotificationContext';
import { useAdminSettingsStyles } from './adminSettings.styles';

type PosCloudSyncStatus = Awaited<ReturnType<NonNullable<Window['posApi']>['cloud']['status']>>;

type BadgeColor = 'success' | 'informative' | 'warning' | 'danger' | 'subtle';

const PHASE_LABEL: Record<PosCloudSyncStatus['phase'], { text: string; color: BadgeColor }> = {
  off: { text: 'Off', color: 'informative' },
  'no-license': { text: 'License needed', color: 'warning' },
  registering: { text: 'Connecting', color: 'informative' },
  'pending-approval': { text: 'Waiting for approval', color: 'warning' },
  active: { text: 'Connected', color: 'success' },
  revoked: { text: 'Removed by admin', color: 'danger' },
  error: { text: 'Problem', color: 'danger' },
};

const POLL_MS = 15_000;

function timeAgo(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleString();
}

/**
 * Admin Settings → Backup: online sync of this till with the owner's admin devices
 * (admin PC / phone). Off until switched on; the till keeps working offline either way.
 */
export function CloudSyncSettingsCard(): React.JSX.Element | null {
  const styles = useAdminSettingsStyles();
  const { notifySuccess } = useAppToast();
  const cloud = typeof window !== 'undefined' ? window.posApi?.cloud : undefined;
  const [status, setStatus] = useState<PosCloudSyncStatus | null>(null);
  const [busy, setBusy] = useState<'toggle' | 'sync' | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!cloud) return;
    try {
      setStatus(await cloud.status());
    } catch (err: any) {
      setError(err?.message || 'Could not read the sync status.');
    }
  }, [cloud]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  // Web build / older preload: online sync runs only in the desktop app
  if (!cloud) return null;

  const toggle = async (on: boolean) => {
    setBusy('toggle');
    setError('');
    try {
      const next = on ? await cloud.enable() : await cloud.disable();
      setStatus(next);
      if (!on) notifySuccess('Online sync is off. This till keeps working offline as before.');
      else if (next.phase === 'active') notifySuccess('Online sync is on. This till is connected.');
    } catch (err: any) {
      setError(err?.message || 'Could not change online sync.');
    } finally {
      setBusy(null);
    }
  };

  const syncNow = async () => {
    setBusy('sync');
    setError('');
    try {
      setStatus(await cloud.syncNow());
    } catch (err: any) {
      setError(err?.message || 'Sync failed.');
    } finally {
      setBusy(null);
    }
  };

  const phase = status ? PHASE_LABEL[status.phase] : null;
  const enabled = !!status?.enabled;

  return (
    <div className={styles.card}>
      <div className={mergeClasses(styles.cardHeader, styles.cardHeaderBetween)}>
        <div className={styles.headerFlex}>
          <div className={styles.cardIconBox}>
            <CloudSync24Regular className={styles.icon20} />
          </div>
          <div className={styles.headerTextCol}>
            <div className={styles.headerTitleRow}>
              <Body1 className={styles.headerTitle}>Online sync</Body1>
              {phase && (
                <Badge appearance="tint" color={phase.color} className={styles.headerBadge}>
                  {phase.text}
                </Badge>
              )}
            </div>
            <Caption1 className={styles.headerSubtitle}>
              Sends this till's sales, stock, expenses, khata and activity to your online account, so the admin can see
              daily reports and manage stock from another PC or the phone. Sales never wait for the internet.
            </Caption1>
          </div>
        </div>
        {enabled && (
          <Button
            appearance="secondary"
            icon={busy === 'sync' ? <Spinner size="tiny" /> : <ArrowSync20Regular />}
            disabled={busy !== null}
            onClick={syncNow}
            style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
          >
            Sync now
          </Button>
        )}
      </div>

      <div className={styles.cardBody}>
        {!status && !error ? (
          <Spinner size="small" label="Loading…" />
        ) : (
          <>
            {error && (
              <MessageBar intent="error" role="alert">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {status?.phase === 'pending-approval' && (
              <MessageBar intent="warning">
                <MessageBarBody>
                  Another cashier PC is already connected to this account. Approve this PC from the admin's PC or phone
                  (it will replace the old one). Each account can have one cashier PC, one admin PC and one admin phone.
                </MessageBarBody>
              </MessageBar>
            )}
            {status?.phase === 'revoked' && (
              <MessageBar intent="error">
                <MessageBarBody>
                  The admin removed this PC from the online account. Turn sync off and on again to ask for approval.
                </MessageBarBody>
              </MessageBar>
            )}
            {status?.phase === 'no-license' && (
              <MessageBar intent="warning">
                <MessageBarBody>Activate the license on this PC first.</MessageBarBody>
              </MessageBar>
            )}
            {status?.lastError && status.phase !== 'revoked' && (
              <MessageBar intent="warning">
                <MessageBarBody>Last attempt: {status.lastError}. It will retry automatically.</MessageBarBody>
              </MessageBar>
            )}

            <div className={styles.switchRow}>
              <div className={styles.switchLabel}>
                <Text className={styles.switchRowTitle}>Sync this till online</Text>
                <Caption1 className={styles.switchRowDesc}>
                  Runs in the background every minute. The first sync sends all existing records once.
                </Caption1>
              </div>
              {busy === 'toggle' ? (
                <Spinner size="tiny" />
              ) : (
                <Switch checked={enabled} onChange={(_, d) => void toggle(d.checked)} aria-label="Sync this till online" />
              )}
            </div>

            {enabled && status && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
                <div className={styles.headerTextCol}>
                  <Caption1 className={styles.switchRowDesc}>This PC</Caption1>
                  <Text className={styles.switchRowTitle}>{status.deviceName || '—'}</Text>
                </div>
                <div className={styles.headerTextCol}>
                  <Caption1 className={styles.switchRowDesc}>Last sync</Caption1>
                  <Text className={styles.switchRowTitle}>{timeAgo(status.lastSyncAt)}</Text>
                </div>
                <div className={styles.headerTextCol}>
                  <Caption1 className={styles.switchRowDesc}>Waiting to send</Caption1>
                  <Text className={styles.switchRowTitle}>{status.pendingChanges.toLocaleString()} changes</Text>
                </div>
                <div className={styles.headerTextCol}>
                  <Caption1 className={styles.switchRowDesc}>Admin changes applied</Caption1>
                  <Text className={styles.switchRowTitle}>{status.commandsApplied.toLocaleString()}</Text>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
