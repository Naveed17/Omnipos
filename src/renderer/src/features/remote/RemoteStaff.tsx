import React, { useMemo, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Checkbox,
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
  Radio,
  RadioGroup,
  Spinner,
  Subtitle2,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from '@fluentui/react-components';
import { ArrowClockwise20Regular, Edit20Regular, PersonAdd20Regular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/components/win11';
import { ALL_PERMISSIONS, UserPermissionKey } from '@/features/auth/userStorage';
import { hashPassword } from '@/features/auth/passwordHash';
import { newCommandId, RemoteCommand, remoteGet, remotePost } from './remoteApi';
import { timeAgo } from './remoteFormat';

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '24px', boxSizing: 'border-box' },
  panel: {
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    overflow: 'hidden',
  },
  muted: { color: tokens.colorNeutralForeground3 },
  form: { display: 'flex', flexDirection: 'column', gap: '12px' },
  grid2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' },
  perms: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 12px' },
  section: { display: 'flex', flexDirection: 'column', gap: '8px' },
});

/** A till staff account as the cashier PC synced it (never with a password). */
interface StaffRow {
  id: string;
  username: string;
  name: string;
  role: 'admin' | 'cashier';
  permissions: string | UserPermissionKey[];
  isActive: boolean;
  phone?: string | null;
  updatedAt: string;
  deletedAt?: string | null;
}

const permsOf = (r: StaffRow): UserPermissionKey[] => {
  if (Array.isArray(r.permissions)) return r.permissions;
  try {
    const a = JSON.parse(r.permissions || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};

const ASSIGNABLE = ALL_PERMISSIONS.filter((p) => p.key !== 'admin');

/** Staff accounts of the shop: add, edit role / permissions, disable, set a new password. */
export function RemoteStaff(): React.JSX.Element {
  const styles = useStyles();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<StaffRow | 'new' | null>(null);

  const staff = useQuery({
    queryKey: ['remote', 'staff'],
    queryFn: () =>
      remoteGet<{ records: { id: string; deleted: boolean; data: StaffRow }[] }>('/admin/records?entity=staff_user&limit=1000').then((r) =>
        r.records.filter((x) => !x.deleted && !x.data?.deletedAt).map((x) => ({ ...x.data, id: x.id }))
      ),
  });
  const commands = useQuery({
    queryKey: ['remote', 'commands'],
    queryFn: () => remoteGet<{ commands: RemoteCommand[] }>('/admin/commands?limit=50').then((r) => r.commands),
    refetchInterval: 20_000,
  });
  const userCommands = (commands.data || []).filter((c) => c.type === 'user.upsert').slice(0, 10);
  const waiting = useMemo(() => new Set(userCommands.filter((c) => c.status === 'pending').map((c) => c.payload?.user?.id).filter(Boolean)), [userCommands]);

  const rows = (staff.data || []).sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'admin' ? -1 : 1));
  const refresh = () => void qc.invalidateQueries({ queryKey: ['remote'] });

  return (
    <div className={styles.page}>
      <PageHeader
        title="Staff"
        subtitle="Logins of the cashier PC. Changes are applied on the cashier PC the next time it is online."
        actions={
          <>
            <Button icon={<ArrowClockwise20Regular />} onClick={refresh} disabled={staff.isFetching}>
              Refresh
            </Button>
            <Button appearance="primary" icon={<PersonAdd20Regular />} onClick={() => setEditing('new')}>
              Add staff
            </Button>
          </>
        }
      />
      {staff.isError && (
        <MessageBar intent="error">
          <MessageBarBody>{(staff.error as Error).message}</MessageBarBody>
        </MessageBar>
      )}
      <div className={styles.panel}>
        {staff.isLoading ? (
          <Spinner label="Loading…" style={{ padding: 24 }} />
        ) : (
          <Table size="small" aria-label="Staff">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>Name</TableHeaderCell>
                <TableHeaderCell>Username</TableHeaderCell>
                <TableHeaderCell>Role</TableHeaderCell>
                <TableHeaderCell>Access</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
                <TableHeaderCell />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>
                    <Body1>{u.name}</Body1>
                    {waiting.has(u.id) && (
                      <Badge appearance="tint" color="informative" size="small" style={{ marginLeft: 8 }}>
                        Change waiting
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <Caption1>{u.username}</Caption1>
                  </TableCell>
                  <TableCell>{u.role === 'admin' ? 'Admin' : 'Cashier'}</TableCell>
                  <TableCell>
                    <Caption1 className={styles.muted}>
                      {u.role === 'admin'
                        ? 'Everything'
                        : permsOf(u)
                            .map((k) => ALL_PERMISSIONS.find((p) => p.key === k)?.label || k)
                            .join(', ') || 'None'}
                    </Caption1>
                  </TableCell>
                  <TableCell>
                    <Badge appearance="tint" color={u.isActive ? 'success' : 'subtle'}>
                      {u.isActive ? 'Active' : 'Disabled'}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Button size="small" icon={<Edit20Regular />} onClick={() => setEditing(u)}>
                      Edit
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {!rows.length && (
                <TableRow>
                  <TableCell colSpan={6}>
                    <Caption1 className={styles.muted}>No staff received yet. Turn on Online sync on the cashier PC.</Caption1>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </div>

      {userCommands.length > 0 && (
        <section className={styles.section}>
          <Subtitle2>Staff changes sent</Subtitle2>
          <div className={styles.panel}>
            <Table size="small" aria-label="Staff changes sent">
              <TableBody>
                {userCommands.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      {c.payload?.user?.id ? 'Edit' : 'New'} — {c.payload?.user?.name || c.payload?.user?.username || c.payload?.user?.id}
                      {c.payload?.user?.passwordSet ? ' (new password)' : ''}
                    </TableCell>
                    <TableCell>
                      <Caption1 className={styles.muted}>{timeAgo(c.createdAt)}</Caption1>
                    </TableCell>
                    <TableCell>
                      <Badge appearance="tint" color={c.status === 'applied' ? 'success' : c.status === 'failed' ? 'danger' : 'informative'}>
                        {c.status === 'applied' ? 'Applied' : c.status === 'failed' ? 'Refused' : 'Waiting for cashier PC'}
                      </Badge>
                      {c.status === 'failed' && c.error && (
                        <Caption1 className={styles.muted} style={{ marginLeft: 8 }}>
                          {c.error}
                        </Caption1>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      {editing && (
        <StaffDialog
          user={editing === 'new' ? null : editing}
          taken={rows.filter((r) => editing === 'new' || r.id !== editing.id).map((r) => r.username.toLowerCase())}
          onClose={() => setEditing(null)}
          onSent={refresh}
        />
      )}
    </div>
  );
}

function StaffDialog({
  user,
  taken,
  onClose,
  onSent,
}: {
  user: StaffRow | null;
  taken: string[];
  onClose: () => void;
  onSent: () => void;
}) {
  const styles = useStyles();
  const [name, setName] = useState(user?.name || '');
  const [username, setUsername] = useState(user?.username || '');
  const [role, setRole] = useState<'admin' | 'cashier'>(user?.role || 'cashier');
  const [perms, setPerms] = useState<UserPermissionKey[]>(user ? permsOf(user) : ['pos_omnimart']);
  const [active, setActive] = useState(user ? user.isActive : true);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const toggle = (k: UserPermissionKey, on: boolean) => setPerms((p) => (on ? Array.from(new Set([...p, k])) : p.filter((x) => x !== k)));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const uname = username.trim().toLowerCase();
    if (!name.trim()) return setError('Enter a name.');
    if (!/^[a-z0-9._-]{2,40}$/.test(uname)) return setError('Username: 2-40 letters, digits, dot, dash or underscore.');
    if (taken.includes(uname)) return setError(`Username "${uname}" is already used.`);
    if (role === 'cashier' && perms.length === 0) return setError('Give the cashier at least one permission.');
    if (!user || pass) {
      if (pass.length < 4) return setError(user ? 'New password: at least 4 characters.' : 'Password: at least 4 characters.');
      if (pass !== pass2) return setError('The two passwords do not match.');
    }
    setBusy(true);
    setError('');
    try {
      // Hashed here: the plain password never leaves this PC
      const passwordHash = pass ? await hashPassword(pass) : undefined;
      await remotePost('/admin/commands', {
        id: newCommandId(),
        type: 'user.upsert',
        payload: {
          user: {
            ...(user ? { id: user.id } : {}),
            name: name.trim(),
            username: uname,
            role,
            permissions: role === 'admin' ? undefined : perms,
            isActive: active,
            ...(passwordHash ? { passwordHash } : {}),
          },
        },
      });
      onSent();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Could not send the change.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <form onSubmit={submit}>
          <DialogBody>
            <DialogTitle>{user ? `Edit ${user.name}` : 'Add staff'}</DialogTitle>
            <DialogContent className={styles.form}>
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
              <div className={styles.grid2}>
                <Field label="Name" required>
                  <Input value={name} onChange={(_, d) => setName(d.value)} autoFocus />
                </Field>
                <Field label="Username" required>
                  <Input value={username} onChange={(_, d) => setUsername(d.value)} />
                </Field>
              </div>
              <Field label="Role">
                <RadioGroup layout="horizontal" value={role} onChange={(_, d) => setRole(d.value as 'admin' | 'cashier')}>
                  <Radio value="cashier" label="Cashier" />
                  <Radio value="admin" label="Admin (everything)" />
                </RadioGroup>
              </Field>
              {role === 'cashier' && (
                <Field label="Permissions">
                  <div className={styles.perms}>
                    {ASSIGNABLE.map((p) => (
                      <Checkbox key={p.key} label={p.label} checked={perms.includes(p.key)} onChange={(_, d) => toggle(p.key, !!d.checked)} />
                    ))}
                  </div>
                </Field>
              )}
              {user && <Switch label={active ? 'Account active' : 'Account disabled (cannot sign in)'} checked={active} onChange={(_, d) => setActive(d.checked)} />}
              <div className={styles.grid2}>
                <Field label={user ? 'New password (optional)' : 'Password'} required={!user}>
                  <Input type="password" autoComplete="new-password" value={pass} onChange={(_, d) => setPass(d.value)} />
                </Field>
                <Field label="Confirm password" required={!user || !!pass}>
                  <Input type="password" autoComplete="new-password" value={pass2} onChange={(_, d) => setPass2(d.value)} />
                </Field>
              </div>
              <Caption1 className={styles.muted}>
                The password is scrambled on this PC; only the scrambled form is sent. The cashier PC refuses a change that would
                leave no active admin, or a username already in use there.
              </Caption1>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button appearance="primary" type="submit" disabled={busy}>
                {busy ? 'Sending…' : 'Send to cashier PC'}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
