import React, { useCallback, useEffect, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  makeStyles,
  Spinner,
  Subtitle1,
  Tab,
  TabList,
  Title3,
  Tooltip,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import {
  Board20Regular,
  Box20Regular,
  History20Regular,
  PlugDisconnected20Regular,
  PhoneLaptop20Regular,
  People20Regular,
  LockClosed20Regular,
  Key20Regular,
} from '@fluentui/react-icons';
import { useQueryClient } from '@tanstack/react-query';
import { useConfirmDialog } from '@/context/AppNotificationContext';
import { isAccessLost, remoteGet } from './remoteApi';
import { RemoteOverview } from './RemoteOverview';
import { RemoteProducts } from './RemoteProducts';
import { RemoteActivity } from './RemoteActivity';
import { RemoteDevices } from './RemoteDevices';
import { RemoteStaff } from './RemoteStaff';
import { AdminPinLock, ChangePinDialog } from './AdminPinLock';

const IDLE_LOCK_MS = 10 * 60_000;

type CloudAdminStatus = Awaited<ReturnType<NonNullable<Window['posApi']>['cloudAdmin']['status']>>;
type Page = 'overview' | 'products' | 'staff' | 'activity' | 'devices';

const useStyles = makeStyles({
  shell: { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', overflow: 'hidden' },
  bar: {
    display: 'flex',
    alignItems: 'center',
    gap: '16px',
    padding: '8px 16px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  brand: { display: 'flex', flexDirection: 'column', minWidth: 0, maxWidth: '240px', flexShrink: 0, whiteSpace: 'nowrap' },
  ellipsis: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  tools: { display: 'flex', gap: '2px', flexShrink: 0 },
  grow: { flex: 1 },
  muted: { color: tokens.colorNeutralForeground3 },
  content: { flex: 1, overflow: 'auto', backgroundColor: tokens.colorNeutralBackground2 },
  center: {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '12px',
    padding: '24px',
    textAlign: 'center',
    boxSizing: 'border-box',
  },
});

/**
 * The owner's admin PC: a remote console over the online account instead of the POS.
 * Data comes from what the cashier PC syncs; changes go back to it as commands.
 */
export function RemoteAdminApp({ status, onDisconnected }: { status: CloudAdminStatus; onDisconnected: () => void }): React.JSX.Element {
  const styles = useStyles();
  const qc = useQueryClient();
  const confirm = useConfirmDialog();
  const [page, setPage] = useState<Page>('overview');
  const [approved, setApproved] = useState(status.status === 'active');
  const [lost, setLost] = useState<string | null>(null);
  const [hasPin, setHasPin] = useState(status.hasPin);
  const [locked, setLocked] = useState(!status.unlocked || !status.hasPin);
  const [changingPin, setChangingPin] = useState(false);

  const lock = useCallback(async () => {
    await window.posApi?.cloudAdmin.lock();
    // Nothing of the shop stays on screen or in memory while locked
    qc.removeQueries({ queryKey: ['remote'] });
    setLocked(true);
  }, [qc]);

  // Lock after 10 minutes without mouse / keyboard use, and when the PC sleeps or Windows locks
  useEffect(() => {
    if (locked) return;
    let timer = setTimeout(() => void lock(), IDLE_LOCK_MS);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void lock(), IDLE_LOCK_MS);
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    const offSystem = window.posApi?.onSystemLock?.(() => void lock());
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
      offSystem?.();
    };
  }, [locked, lock]);

  // Waiting for approval: ask the server every 15 s
  useEffect(() => {
    if (approved || locked) return;
    let stop = false;
    const check = async () => {
      try {
        const me = await remoteGet<{ device: { status: string } }>('/devices/me');
        if (!stop && me.device?.status === 'active') setApproved(true);
      } catch (err) {
        if (!stop && isAccessLost(err)) setLost((err as Error).message);
      }
    };
    void check();
    const t = setInterval(check, 15_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [approved, locked]);

  // Any query that finds the device removed (or the license off) ends the session
  useEffect(() => {
    return qc.getQueryCache().subscribe((e) => {
      const err = e.query.state.error;
      if (e.query.queryKey[0] === 'remote' && err && isAccessLost(err)) setLost((err as Error).message);
    });
  }, [qc]);

  const disconnect = async (ask: boolean) => {
    if (
      ask &&
      !(await confirm({
        title: 'Disconnect this admin PC?',
        message: 'This PC leaves the online account. To use it again, connect it with the license key and admin password.',
        confirmLabel: 'Disconnect',
        intent: 'danger',
      }))
    )
      return;
    await window.posApi?.cloudAdmin.disconnect();
    qc.removeQueries({ queryKey: ['remote'] });
    onDisconnected();
  };

  if (lost) {
    return (
      <div className={styles.center}>
        <Title3>This PC can no longer open the shop online</Title3>
        <Body1 className={styles.muted}>{lost}</Body1>
        <Button appearance="primary" onClick={() => void disconnect(false)}>
          Connect again
        </Button>
      </div>
    );
  }

  if (locked) {
    return (
      <AdminPinLock
        hasPin={hasPin}
        sessionTrusted={status.unlocked && !status.hasPin}
        shopName={status.licenseName}
        onUnlocked={() => {
          setHasPin(true);
          setLocked(false);
        }}
        onForgot={() => void disconnect(true)}
      />
    );
  }

  if (!approved) {
    return (
      <div className={styles.center}>
        <Spinner />
        <Title3>Waiting for approval</Title3>
        <Body1 className={styles.muted} style={{ maxWidth: 460 }}>
          Another admin PC is already connected to {status.licenseName || 'this shop'}. Approve this PC ("{status.deviceName}")
          from that PC or from the admin phone (Devices). It will replace the old one.
        </Body1>
        <Button onClick={() => void disconnect(true)}>Cancel and disconnect</Button>
      </div>
    );
  }

  return (
    <div className={styles.shell}>
      <header className={styles.bar}>
        <div className={styles.brand}>
          <Subtitle1 className={styles.ellipsis} title={status.licenseName || undefined}>
            {status.licenseName || 'My shop'}
          </Subtitle1>
          <Caption1 className={mergeClasses(styles.muted, styles.ellipsis)}>Admin PC · {status.licenseKey}</Caption1>
        </div>
        <TabList selectedValue={page} onTabSelect={(_, d) => setPage(d.value as Page)}>
          <Tab value="overview" icon={<Board20Regular />}>
            Overview
          </Tab>
          <Tab value="products" icon={<Box20Regular />}>
            Products & stock
          </Tab>
          <Tab value="staff" icon={<People20Regular />}>
            Staff
          </Tab>
          <Tab value="activity" icon={<History20Regular />}>
            Activity
          </Tab>
          <Tab value="devices" icon={<PhoneLaptop20Regular />}>
            Devices
          </Tab>
        </TabList>
        <div className={styles.grow} />
        <div className={styles.tools}>
          <Tooltip content="Change PIN" relationship="label">
            <Button appearance="subtle" icon={<Key20Regular />} onClick={() => setChangingPin(true)} />
          </Tooltip>
          <Tooltip content="Lock (asks for the PIN)" relationship="label">
            <Button appearance="subtle" icon={<LockClosed20Regular />} onClick={() => void lock()} />
          </Tooltip>
          <Tooltip content="Disconnect this admin PC" relationship="label">
            <Button appearance="subtle" icon={<PlugDisconnected20Regular />} onClick={() => void disconnect(true)} />
          </Tooltip>
        </div>
      </header>
      <main className={styles.content}>
        {page === 'overview' && <RemoteOverview />}
        {page === 'products' && <RemoteProducts />}
        {page === 'staff' && <RemoteStaff />}
        {page === 'activity' && <RemoteActivity />}
        {page === 'devices' && <RemoteDevices selfId={status.deviceId} />}
      </main>
      {changingPin && <ChangePinDialog onClose={() => setChangingPin(false)} onChanged={() => setHasPin(true)} />}
    </div>
  );
}
