import React, { useState } from 'react';
import {
  Body1,
  Button,
  Caption1,
  Field,
  Input,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Spinner,
  Title3,
  tokens,
} from '@fluentui/react-components';
import { ArrowLeft20Regular, PersonAccounts24Regular } from '@fluentui/react-icons';

const useStyles = makeStyles({
  page: {
    minHeight: '100%',
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    boxSizing: 'border-box',
  },
  card: {
    width: '100%',
    maxWidth: '440px',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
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
  actions: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginTop: '4px' },
});

/**
 * Connect this PC as the owner's admin PC (cloud device role admin-desktop). Uses the license
 * key and the license admin login that support gave the owner. No terminal seat is used.
 */
export function AdminConnectView({ onConnected, onBack }: { onConnected: () => void; onBack: () => void }): React.JSX.Element {
  const styles = useStyles();
  const [licenseKey, setLicenseKey] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const out = await window.posApi!.cloudAdmin.connect({ licenseKey: licenseKey.trim(), username: username.trim(), password });
      if (!out.ok) {
        setError(out.error || 'Could not connect.');
        return;
      }
      onConnected();
    } catch (err: any) {
      setError(err?.message || 'Could not connect.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={submit}>
        <div className={styles.icon}>
          <PersonAccounts24Regular />
        </div>
        <div>
          <Title3 as="h1" block>
            Connect the owner's admin PC
          </Title3>
          <Body1 className={styles.muted}>
            See daily sales and profit, and manage prices and stock of your shop from this PC. Sales stay on the
            cashier PC; nothing is sold from here.
          </Body1>
        </div>

        {error && (
          <MessageBar intent="error" role="alert">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}

        <Field label="License key" required>
          <Input
            value={licenseKey}
            onChange={(_, d) => setLicenseKey(d.value.toUpperCase())}
            placeholder="OMNI-XXXX-XXXX-XXXX"
            autoFocus
            disabled={busy}
          />
        </Field>
        <Field label="Admin username" required>
          <Input value={username} onChange={(_, d) => setUsername(d.value)} disabled={busy} autoComplete="username" />
        </Field>
        <Field label="Admin password" required hint="The license admin password from Omnipos support.">
          <Input type="password" value={password} onChange={(_, d) => setPassword(d.value)} disabled={busy} autoComplete="current-password" />
        </Field>

        <Caption1 className={styles.muted}>
          Each shop can have one cashier PC, one admin PC and one admin phone online. If another admin PC is already
          connected, this one waits until it is approved there.
        </Caption1>

        <div className={styles.actions}>
          <Button appearance="subtle" icon={<ArrowLeft20Regular />} onClick={onBack} disabled={busy}>
            Back
          </Button>
          <Button
            appearance="primary"
            type="submit"
            disabled={busy || !licenseKey.trim() || !username.trim() || !password}
            icon={busy ? <Spinner size="tiny" /> : undefined}
          >
            {busy ? 'Connecting…' : 'Connect'}
          </Button>
        </div>
      </form>
    </div>
  );
}
