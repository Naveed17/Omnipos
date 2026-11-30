import React, { useEffect, useState } from 'react';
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
import { LockClosed20Regular, Save20Regular } from '@fluentui/react-icons';
import { useAppToast } from '../../context/AppNotificationContext';
import { fetchStockLock, saveStockLock, STOCK_LOCK_TIMEOUTS, StockLockConfig } from '@/lib/stockLock';
import { useStockLock } from '@/features/inventory/StockLockContext';
import { useAdminSettingsStyles } from './adminSettings.styles';

const PIN_RE = /^\d{4,8}$/;

/** Admin Settings → Staff: PIN lock for Stock In, Stock Out and Receive delivery (GRN). */
export function StockLockSettingsCard(): React.JSX.Element {
  const styles = useAdminSettingsStyles();
  const { notifySuccess } = useAppToast();
  const { config: live, locked, lockNow } = useStockLock();
  const [saved, setSaved] = useState<StockLockConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [timeoutMinutes, setTimeoutMinutes] = useState(15);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [pinError, setPinError] = useState('');
  const [pin2Error, setPin2Error] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchStockLock()
      .then((cfg) => {
        if (cancelled) return;
        setSaved(cfg);
        setEnabled(cfg.enabled);
        setTimeoutMinutes(cfg.timeoutMinutes);
      })
      .catch((err) => !cancelled && setFormError(err?.message || 'Could not read the stock lock settings.'));
    return () => {
      cancelled = true;
    };
  }, []);

  const hasPin = !!saved?.hasPin;
  const pinNeeded = enabled && !hasPin;
  const dirty =
    !!saved && (enabled !== saved.enabled || timeoutMinutes !== saved.timeoutMinutes || pin.length > 0 || pin2.length > 0);

  const handleSave = async () => {
    setPinError('');
    setPin2Error('');
    setFormError('');
    if (pin || pin2 || pinNeeded) {
      if (!PIN_RE.test(pin)) {
        setPinError(pinNeeded && !pin ? 'Set a PIN to turn the lock on.' : 'Use 4 to 8 digits.');
        return;
      }
      if (pin !== pin2) {
        setPin2Error('The two PINs do not match.');
        return;
      }
    }
    setSaving(true);
    try {
      const next = await saveStockLock({ enabled, timeoutMinutes, pin: pin || undefined });
      setSaved(next);
      setEnabled(next.enabled);
      setTimeoutMinutes(next.timeoutMinutes);
      setPin('');
      setPin2('');
      notifySuccess(
        next.enabled
          ? `Stock In / Stock Out lock is on. It relocks after ${next.timeoutMinutes} min without use.`
          : 'Stock In / Stock Out lock is off.'
      );
    } catch (err: any) {
      setFormError(err?.message || 'Could not save the stock lock settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.card}>
      <div className={mergeClasses(styles.cardHeader, styles.cardHeaderBetween)}>
        <div className={styles.headerFlex}>
          <div className={styles.cardIconBox}>
            <LockClosed20Regular className={styles.icon20} />
          </div>
          <div className={styles.headerTextCol}>
            <div className={styles.headerTitleRow}>
              <Body1 className={styles.headerTitle}>Stock In / Stock Out lock</Body1>
              {saved && (
                <Badge appearance="tint" color={saved.enabled ? 'success' : 'informative'} className={styles.headerBadge}>
                  {saved.enabled ? 'On' : 'Off'}
                </Badge>
              )}
            </div>
            <Caption1 className={styles.headerSubtitle}>
              Ask for a PIN before anyone opens Stock In, Stock Out or Receive delivery (GRN). Admins are asked too.
            </Caption1>
          </div>
        </div>
        {live.enabled && !locked && (
          <Button appearance="secondary" icon={<LockClosed20Regular />} onClick={lockNow}>
            Lock now
          </Button>
        )}
      </div>

      <div className={styles.cardBody}>
        {!saved && !formError ? (
          <Spinner size="small" label="Loading…" />
        ) : (
          <>
            {formError && (
              <MessageBar intent="error" role="alert">
                <MessageBarBody>{formError}</MessageBarBody>
              </MessageBar>
            )}

            <div className={styles.switchRow}>
              <div className={styles.switchLabel}>
                <Text className={styles.switchRowTitle}>Enable Stock In / Stock Out lock</Text>
                <Caption1 className={styles.switchRowDesc}>
                  Locks again after the time below without use, when this computer sleeps or Windows is locked,
                  when someone signs out, and with Lock now.
                </Caption1>
              </div>
              <Switch checked={enabled} onChange={(_, d) => setEnabled(d.checked)} aria-label="Enable Stock In / Stock Out lock" />
            </div>

            <div className={styles.formRow}>
              <Text className={styles.switchRowTitle}>Lock again after (minutes without use)</Text>
              <div className={styles.segmentedGroup} role="radiogroup" aria-label="Lock again after">
                {STOCK_LOCK_TIMEOUTS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={timeoutMinutes === m}
                    onClick={() => setTimeoutMinutes(m)}
                    className={mergeClasses(
                      styles.segmentedItem,
                      timeoutMinutes === m ? styles.segmentedItemActive : styles.segmentedItemInactive
                    )}
                  >
                    {m} min
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
              <Field
                label={hasPin ? 'New PIN (leave empty to keep the current PIN)' : 'PIN (4 to 8 digits)'}
                required={pinNeeded}
                validationState={pinError ? 'error' : 'none'}
                validationMessage={pinError || undefined}
              >
                <Input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={8}
                  value={pin}
                  placeholder={hasPin ? '••••' : 'e.g. 4 digits'}
                  onChange={(_, d) => {
                    setPin(d.value.replace(/\D/g, '').slice(0, 8));
                    setPinError('');
                  }}
                />
              </Field>
              <Field
                label="Confirm PIN"
                required={pinNeeded || pin.length > 0}
                validationState={pin2Error ? 'error' : 'none'}
                validationMessage={pin2Error || undefined}
              >
                <Input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={8}
                  value={pin2}
                  onChange={(_, d) => {
                    setPin2(d.value.replace(/\D/g, '').slice(0, 8));
                    setPin2Error('');
                  }}
                />
              </Field>
            </div>
            <Caption1 className={styles.switchRowDesc}>
              {hasPin
                ? 'A PIN is set. Only its scrambled form is stored; nobody can read it back, so set a new one if it is forgotten.'
                : 'No PIN set yet. Only a scrambled form of the PIN is stored.'}
            </Caption1>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                appearance="primary"
                icon={saving ? <Spinner size="tiny" /> : <Save20Regular />}
                disabled={saving || !dirty}
                onClick={handleSave}
              >
                Save lock settings
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
