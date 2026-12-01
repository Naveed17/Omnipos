import React, { useEffect, useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Title3,
  tokens,
} from '@fluentui/react-components';
import { LockClosed24Regular } from '@fluentui/react-icons';

const useStyles = makeStyles({
  page: {
    width: '100%',
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    boxSizing: 'border-box',
  },
  card: {
    width: '100%',
    maxWidth: '380px',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    padding: '28px',
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow16,
  },
  icon: {
    width: '44px',
    height: '44px',
    borderRadius: tokens.borderRadiusLarge,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
  },
  muted: { color: tokens.colorNeutralForeground3 },
  pin: { fontSize: '20px', letterSpacing: '6px', textAlign: 'center' },
  link: {
    border: 'none',
    background: 'transparent',
    padding: 0,
    cursor: 'pointer',
    color: tokens.colorBrandForeground1,
    fontFamily: 'inherit',
    fontSize: tokens.fontSizeBase200,
    textAlign: 'left',
  },
});

const digits = (v: string) => v.replace(/\D/g, '').slice(0, 8);

/** Waits out a lockout after too many wrong PINs; returns seconds left. */
function useCountdown(): [number, (ms?: number) => void] {
  const [until, setUntil] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (until <= Date.now()) return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [until]);
  const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
  return [left, (ms?: number) => setUntil(ms ? Date.now() + ms : 0)];
}

/**
 * Lock screen of the admin console. With no PIN yet it asks to set one (and, for a connection
 * made before PINs existed, the license admin login to prove it is the owner).
 */
export function AdminPinLock({
  hasPin,
  sessionTrusted,
  shopName,
  onUnlocked,
  onForgot,
}: {
  hasPin: boolean;
  /** This session was just opened with the admin login, so the first PIN needs no extra proof */
  sessionTrusted: boolean;
  shopName: string | null;
  onUnlocked: () => void;
  onForgot: () => void;
}): React.JSX.Element {
  const styles = useStyles();
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [user, setUser] = useState('admin');
  const [pass, setPass] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, startWait] = useCountdown();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!/^\d{4,8}$/.test(pin)) return setError('Use 4 to 8 digits.');
    if (!hasPin && pin !== pin2) return setError('The two PINs do not match.');
    setBusy(true);
    try {
      const api = window.posApi!.cloudAdmin;
      const out = hasPin
        ? await api.unlock(pin)
        : await api.setPin({ pin, ...(sessionTrusted ? {} : { adminUsername: user, adminPassword: pass }) });
      if (out.ok) {
        onUnlocked();
        return;
      }
      setError(out.error || 'Could not unlock.');
      startWait(out.retryAfterMs);
      setPin('');
    } catch (err: any) {
      setError(err?.message || 'Could not unlock.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={submit}>
        <div className={styles.icon}>
          <LockClosed24Regular />
        </div>
        <div>
          <Title3 as="h1" block>
            {hasPin ? 'Enter your PIN' : 'Set a PIN for this PC'}
          </Title3>
          <Body1 className={styles.muted}>
            {hasPin
              ? `The admin console of ${shopName || 'your shop'} is locked.`
              : 'The admin console asks for this PIN every time it opens, after 10 minutes without use, and when the PC sleeps or is locked.'}
          </Body1>
        </div>

        {error && (
          <MessageBar intent="error" role="alert">
            <MessageBarBody>{wait ? `Too many wrong PINs. Try again in ${wait} seconds.` : error}</MessageBarBody>
          </MessageBar>
        )}

        {!hasPin && !sessionTrusted && (
          <>
            <Caption1 className={styles.muted}>Confirm it is you with the license admin login first.</Caption1>
            <Field label="Admin username" required>
              <Input value={user} onChange={(_, d) => setUser(d.value)} autoComplete="username" />
            </Field>
            <Field label="Admin password" required>
              <Input type="password" value={pass} onChange={(_, d) => setPass(d.value)} autoComplete="current-password" />
            </Field>
          </>
        )}

        <Field label={hasPin ? 'PIN' : 'New PIN (4-8 digits)'} required>
          <Input
            className={styles.pin}
            type="password"
            inputMode="numeric"
            autoComplete={hasPin ? 'current-password' : 'new-password'}
            autoFocus
            maxLength={8}
            value={pin}
            onChange={(_, d) => setPin(digits(d.value))}
            disabled={busy || wait > 0}
          />
        </Field>
        {!hasPin && (
          <Field label="Confirm PIN" required>
            <Input
              className={styles.pin}
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={8}
              value={pin2}
              onChange={(_, d) => setPin2(digits(d.value))}
              disabled={busy}
            />
          </Field>
        )}

        <Button appearance="primary" type="submit" disabled={busy || wait > 0 || pin.length < 4 || (!hasPin && !sessionTrusted && !pass)}>
          {busy ? 'Checking…' : hasPin ? 'Unlock' : 'Set PIN'}
        </Button>

        {hasPin && (
          <button type="button" className={styles.link} onClick={onForgot}>
            Forgot the PIN? Disconnect this PC and connect again with the admin login.
          </button>
        )}
      </form>
    </div>
  );
}

/** Change the PIN (needs the current one). */
export function ChangePinDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }): React.JSX.Element {
  const styles = useStyles();
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4,8}$/.test(pin)) return setError('New PIN: 4 to 8 digits.');
    if (pin !== pin2) return setError('The two new PINs do not match.');
    setBusy(true);
    setError('');
    try {
      const out = await window.posApi!.cloudAdmin.setPin({ pin, currentPin: current });
      if (!out.ok) return setError(out.error || 'Could not change the PIN.');
      onChanged();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 400 }}>
        <form onSubmit={submit}>
          <DialogBody>
            <DialogTitle>Change PIN</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
              <Field label="Current PIN" required>
                <Input className={styles.pin} type="password" inputMode="numeric" value={current} onChange={(_, d) => setCurrent(digits(d.value))} autoFocus />
              </Field>
              <Field label="New PIN (4-8 digits)" required>
                <Input className={styles.pin} type="password" inputMode="numeric" value={pin} onChange={(_, d) => setPin(digits(d.value))} />
              </Field>
              <Field label="Confirm new PIN" required>
                <Input className={styles.pin} type="password" inputMode="numeric" value={pin2} onChange={(_, d) => setPin2(digits(d.value))} />
              </Field>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button appearance="primary" type="submit" disabled={busy || !current || !pin || !pin2}>
                {busy ? 'Saving…' : 'Change PIN'}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
