import React, { useCallback, useEffect, useState } from 'react';
import {
  mergeClasses,
  Badge,
  Body1,
  Button,
  Caption1,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  Switch,
  Text,
} from '@fluentui/react-components';
import { ArrowSync20Regular, CloudSync24Regular } from '@fluentui/react-icons';
import { useAppToast, useConfirmDialog } from '../../context/AppNotificationContext';
import { useAdminSettingsStyles } from './adminSettings.styles';

type PosCloudSyncStatus = Awaited<ReturnType<NonNullable<Window['posApi']>['cloud']['status']>>;
type PcRole = 'cashier' | 'owner';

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
 * Admin Settings → Backup: online sync between the shop's two PCs. The cashier PC (where sales
 * happen) sends its data; the owner's PC runs the same Omnipos and keeps a copy of it.
 */
export function CloudSyncSettingsCard(): React.JSX.Element | null {
  const styles = useAdminSettingsStyles();
  const { notifySuccess } = useAppToast();
  const confirm = useConfirmDialog();
  const cloud = typeof window !== 'undefined' ? window.posApi?.cloud : undefined;
  const [status, setStatus] = useState<PosCloudSyncStatus | null>(null);
  const [busy, setBusy] = useState<'toggle' | 'sync' | null>(null);
  const [error, setError] = useState('');
  const [setup, setSetup] = useState(false);
  // The app picks this PC's role; the owner's PC still signs in with the admin login
  const [role, setRole] = useState<PcRole | null>(null);
  const [user, setUser] = useState('admin');
  const [pass, setPass] = useState('');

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

  /** Switch turned on: the app works out whether this is the cashier PC or the owner's PC. */
  const start = async () => {
    setBusy('toggle');
    setError('');
    try {
      const plan = await cloud.planRole();
      setRole(plan.role);
      if (plan.role === 'owner' && plan.needsLogin) {
        setSetup(true);
        return;
      }
      if (plan.role === 'cashier' && !plan.known) {
        setBusy(null);
        const ok = await confirm({
          title: 'Make this the cashier PC?',
          message:
            "No cashier PC is connected for this shop yet, so this PC becomes the cashier PC: sales happen here and its data is sent to your online account.\n\nIf this is the owner's PC, cancel and turn sync on at the cashier PC first.",
          confirmLabel: 'Turn on',
        });
        if (!ok) return;
        setBusy('toggle');
      }
      await turnOn(plan.role);
    } catch (err: any) {
      setError(err?.message || 'Could not turn on online sync.');
    } finally {
      setBusy(null);
    }
  };

  const turnOn = async (pcRole: PcRole | null = role) => {
    if (!pcRole) return;
    const role = pcRole;
    if (role === 'owner' && setup) {
      const ok = await confirm({
        title: "Make this the owner's PC?",
        message:
          "The shop's cashier PC is already connected, so this PC becomes the owner's PC: its own sales, stock and other shop data are replaced by a copy of the cashier PC, kept up to date every minute. Cashier changes to stock, items and settings wait for your approval here.",
        confirmLabel: "Make owner's PC",
        intent: 'danger',
      });
      if (!ok) return;
    }
    setBusy('toggle');
    setError('');
    try {
      const next = await cloud.enable(role === 'owner' && setup ? { role, adminUsername: user.trim(), adminPassword: pass } : { role });
      setStatus(next);
      setSetup(false);
      setPass('');
      if (next.phase === 'active') {
        notifySuccess(role === 'owner' ? "Owner's PC connected. The shop's data is being copied." : 'Online sync is on. This till is connected.');
      }
    } catch (err: any) {
      setError(err?.message || 'Could not turn on online sync.');
    } finally {
      setBusy(null);
    }
  };

  const turnOff = async () => {
    setBusy('toggle');
    setError('');
    try {
      setStatus(await cloud.disable());
      notifySuccess('Online sync is off. This PC keeps working offline as before.');
    } catch (err: any) {
      setError(err?.message || 'Could not turn off online sync.');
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
  const isOwner = enabled && status?.role === 'owner';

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
              {enabled && (
                <Badge appearance="outline" color="informative" className={styles.headerBadge}>
                  {isOwner ? "Owner's PC" : 'Cashier PC'}
                </Badge>
              )}
            </div>
            <Caption1 className={styles.headerSubtitle}>
              Keeps the shop's two PCs in step through your online account: the cashier PC (sales happen here) sends its
              data, and the owner's PC runs the same Omnipos with a copy of it. Sales never wait for the internet.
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
                  Another PC already has this role for the shop. Approve this PC from the owner's PC (it will replace the old
                  one).
                </MessageBarBody>
              </MessageBar>
            )}
            {status?.phase === 'revoked' && (
              <MessageBar intent="error">
                <MessageBarBody>This PC was removed from the online account. Turn sync off and on again to connect it again.</MessageBarBody>
              </MessageBar>
            )}
            {status?.phase === 'no-license' && (
              <MessageBar intent="warning">
                <MessageBarBody>Activate the license on this PC first.</MessageBarBody>
              </MessageBar>
            )}
            {status?.message && status.phase === 'registering' && (
              <MessageBar intent="warning">
                <MessageBarBody>{status.message}</MessageBarBody>
              </MessageBar>
            )}
            {status?.lastError && status.phase !== 'revoked' && (
              <MessageBar intent="warning">
                <MessageBarBody>Last attempt: {status.lastError}. It will retry automatically.</MessageBarBody>
              </MessageBar>
            )}

            <div className={styles.switchRow}>
              <div className={styles.switchLabel}>
                <Text className={styles.switchRowTitle}>Sync this PC online</Text>
                <Caption1 className={styles.switchRowDesc}>Runs in the background every minute.</Caption1>
              </div>
              {busy === 'toggle' ? (
                <Spinner size="tiny" />
              ) : (
                <Switch
                  checked={enabled || setup}
                  onChange={(_, d) => (d.checked ? void start() : enabled ? void turnOff() : (setSetup(false), setRole(null)))}
                  aria-label="Sync this PC online"
                />
              )}
            </div>

            {setup && !enabled && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {role === 'owner' && (
                  <>
                    <MessageBar intent="warning">
                      <MessageBarBody>
                        The shop's cashier PC is already connected, so this PC becomes the owner's PC. Sign in with the
                        admin login; this PC's own shop data will be replaced by the cashier PC's.
                      </MessageBarBody>
                    </MessageBar>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
                      <Field label="Admin username" required>
                        <Input value={user} onChange={(_, d) => setUser(d.value)} autoComplete="username" />
                      </Field>
                      <Field label="Admin password" required>
                        <Input type="password" value={pass} onChange={(_, d) => setPass(d.value)} autoComplete="current-password" />
                      </Field>
                    </div>
                  </>
                )}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <Button onClick={() => { setSetup(false); setRole(null); }} disabled={busy !== null}>
                    Cancel
                  </Button>
                  <Button
                    appearance="primary"
                    disabled={busy !== null || !role || (role === 'owner' && (!user.trim() || !pass))}
                    onClick={() => void turnOn(role)}
                  >
                    Turn on
                  </Button>
                </div>
              </div>
            )}

            {enabled && status && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
                <div className={styles.headerTextCol}>
                  <Caption1 className={styles.switchRowDesc}>This PC</Caption1>
                  <Text className={styles.switchRowTitle}>{status.deviceName || '—'}</Text>
                </div>
                <div className={styles.headerTextCol}>
                  <Caption1 className={styles.switchRowDesc}>{isOwner ? 'Copy updated' : 'Last sync'}</Caption1>
                  <Text className={styles.switchRowTitle}>{timeAgo(isOwner ? status.lastPullAt : status.lastSyncAt)}</Text>
                </div>
                {!isOwner && (
                  <>
                    <div className={styles.headerTextCol}>
                      <Caption1 className={styles.switchRowDesc}>Waiting to send</Caption1>
                      <Text className={styles.switchRowTitle}>{status.pendingChanges.toLocaleString()} changes</Text>
                    </div>
                    <div className={styles.headerTextCol}>
                      <Caption1 className={styles.switchRowDesc}>Owner changes applied</Caption1>
                      <Text className={styles.switchRowTitle}>{status.commandsApplied.toLocaleString()}</Text>
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
