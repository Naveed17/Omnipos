import React, { useEffect, useRef, useState } from 'react';
import {
  makeStyles,
  tokens,
  Button,
  Field,
  Input,
  Spinner,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  MessageBar,
  MessageBarBody,
} from '@fluentui/react-components';
import { LockClosed24Regular, LockOpen20Regular } from '@fluentui/react-icons';
import { useStockLock } from './StockLockContext';

const useStyles = makeStyles({
  // Fills the screen area of the locked view and centres the card
  gateArea: {
    position: 'absolute',
    inset: 0,
    zIndex: 5,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    backgroundColor: tokens.colorNeutralBackground2,
    overflowY: 'auto',
  },
  host: {
    position: 'relative',
    height: '100%',
    width: '100%',
  },
  // Keeps a half-filled form alive (but hidden and unreachable) while locked
  hidden: {
    visibility: 'hidden',
    height: '100%',
  },
  card: {
    width: '100%',
    maxWidth: '380px',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
    padding: '28px',
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow4,
  },
  iconBox: {
    width: '48px',
    height: '48px',
    borderRadius: tokens.borderRadiusLarge,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
  },
  title: {
    margin: 0,
    fontSize: tokens.fontSizeBase500,
    lineHeight: tokens.lineHeightBase500,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  text: {
    margin: 0,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    color: tokens.colorNeutralForeground2,
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  pinInput: {
    letterSpacing: '0.3em',
  },
});

/** PIN field + Unlock button, shared by the screen gate and the dialog. */
function PinForm({ onUnlocked, onCancel }: { onUnlocked?: () => void; onCancel?: () => void }): React.JSX.Element {
  const styles = useStyles();
  const { unlock } = useStockLock();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    if (!/^\d{4,8}$/.test(pin)) {
      setError('Enter the 4 to 8 digit PIN.');
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    const result = await unlock(pin);
    setBusy(false);
    if (result.ok) {
      setPin('');
      setError('');
      onUnlocked?.();
    } else {
      setError(result.error);
      setPin('');
      inputRef.current?.focus();
    }
  };

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <Field label="PIN" validationState={error ? 'error' : 'none'} validationMessage={error || undefined}>
        <Input
          ref={inputRef}
          type="password"
          size="large"
          inputMode="numeric"
          autoComplete="off"
          maxLength={8}
          value={pin}
          className={styles.pinInput}
          placeholder="••••"
          aria-label="Stock lock PIN"
          onChange={(_, data) => {
            setPin(data.value.replace(/\D/g, '').slice(0, 8));
            if (error) setError('');
          }}
        />
      </Field>
      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
        {onCancel && (
          <Button appearance="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        )}
        <Button
          appearance="primary"
          type="submit"
          icon={busy ? <Spinner size="tiny" /> : <LockOpen20Regular />}
          disabled={busy}
          style={onCancel ? undefined : { width: '100%' }}
        >
          Unlock
        </Button>
      </div>
    </form>
  );
}

function timeoutText(minutes: number): string {
  return `It locks again after ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} without use, or when this computer sleeps or is locked.`;
}

/**
 * Wrap a Stock In / Stock Out screen. While locked it shows the PIN card instead; the screen
 * stays mounted (hidden) after the first unlock, so a relock never throws away a half-filled entry.
 */
export function StockLockGate({ screen, children }: { screen: string; children: React.ReactNode }): React.JSX.Element {
  const styles = useStyles();
  const { locked, ready, loadError, config, refresh } = useStockLock();
  const [shownOnce, setShownOnce] = useState(!locked);

  useEffect(() => {
    if (!locked) setShownOnce(true);
  }, [locked]);

  return (
    <div className={styles.host}>
      {shownOnce && (
        <div className={locked ? styles.hidden : undefined} aria-hidden={locked || undefined} inert={locked}>
          {children}
        </div>
      )}
      {locked && (
        <div className={styles.gateArea}>
          <div className={styles.card} role="dialog" aria-modal="false" aria-labelledby="stock-lock-title">
            {!ready ? (
              loadError ? (
                <>
                  <MessageBar intent="error">
                    <MessageBarBody>{loadError}</MessageBarBody>
                  </MessageBar>
                  <Button onClick={() => void refresh()}>Try again</Button>
                </>
              ) : (
                <Spinner label="Checking the stock lock…" />
              )
            ) : (
              <>
                <div className={styles.iconBox}>
                  <LockClosed24Regular />
                </div>
                <div>
                  <h2 id="stock-lock-title" className={styles.title}>
                    {screen} is locked
                  </h2>
                  <p className={styles.text}>Enter the stock PIN to continue. {timeoutText(config.timeoutMinutes)}</p>
                </div>
                <PinForm />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** PIN prompt as a dialog, for Receive delivery (GRN), which opens from anywhere in the app. */
export function StockLockDialog({ open, onCancel }: { open: boolean; onCancel: () => void }): React.JSX.Element {
  const styles = useStyles();
  const { ready, loadError, config, refresh } = useStockLock();
  return (
    <Dialog open={open} modalType="alert" onOpenChange={(_, data) => !data.open && onCancel()}>
      <DialogSurface style={{ maxWidth: '420px' }}>
        <DialogBody>
          <DialogTitle>Receive delivery is locked</DialogTitle>
          <DialogContent>
            {!ready ? (
              loadError ? (
                <MessageBar intent="error">
                  <MessageBarBody>{loadError}</MessageBarBody>
                </MessageBar>
              ) : (
                <Spinner label="Checking the stock lock…" />
              )
            ) : (
              <p className={styles.text} style={{ marginBottom: '16px' }}>
                Enter the stock PIN to receive a delivery. {timeoutText(config.timeoutMinutes)}
              </p>
            )}
            {ready && <PinForm onCancel={onCancel} />}
          </DialogContent>
          {!ready && (
            <DialogActions>
              <Button appearance="secondary" onClick={onCancel}>
                Cancel
              </Button>
              {loadError && <Button onClick={() => void refresh()}>Try again</Button>}
            </DialogActions>
          )}
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
