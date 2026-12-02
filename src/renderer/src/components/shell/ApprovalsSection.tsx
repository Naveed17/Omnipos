import React, { useEffect, useState } from 'react';
import { Badge, Body1, Button, Caption1, Input, makeStyles, tokens } from '@fluentui/react-components';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getTenantHeaders, resolveApiUrl } from '@/lib/api';
import { useAppToast } from '@/context/AppNotificationContext';

export interface ChangeRequestRow {
  id: string;
  summary: string;
  userName: string | null;
  status: 'pending' | 'applied' | 'rejected' | 'failed';
  reason: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
}

type Mode = 'standalone' | 'cashier' | 'cashier-approval' | 'owner';

/** Decisions sent from this PC, until the cashier PC's answer arrives with the next copy update. */
const sentDecisions = new Map<string, 'approve' | 'reject'>();
const SENT_EVENT = 'omnipos:approval-sent';

const useStyles = makeStyles({
  head: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '10px 12px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  item: { padding: '10px 12px', borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
  top: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' },
  name: { fontWeight: 600 },
  muted: { color: tokens.colorNeutralForeground3, display: 'block' },
  actions: { display: 'flex', gap: '6px', marginTop: '6px', alignItems: 'center' },
});

async function api(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${await resolveApiUrl()}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(await getTenantHeaders()) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error || `Request failed (${res.status})`);
  return json;
}

const STATUS: Record<ChangeRequestRow['status'], { text: string; color: 'informative' | 'success' | 'danger' | 'warning' }> = {
  pending: { text: 'Waiting for owner', color: 'warning' },
  applied: { text: 'Applied', color: 'success' },
  rejected: { text: 'Rejected', color: 'danger' },
  failed: { text: 'Could not apply', color: 'danger' },
};

/**
 * Changes made on the cashier PC that wait for the owner (and what became of them). Shown in the
 * bell on both PCs: the owner's PC approves or rejects, the cashier PC follows its requests.
 */
export function useChangeRequests(enabled: boolean) {
  const qc = useQueryClient();
  const q = useQuery<{ mode: Mode; requests: ChangeRequestRow[] }>({
    queryKey: ['change-requests'],
    queryFn: () => api('GET', '/api/change-requests'),
    enabled,
    refetchInterval: 20_000,
  });
  useEffect(() => {
    const off = window.posApi?.onApprovalsChanged?.(() => void qc.invalidateQueries({ queryKey: ['change-requests'] }));
    return () => off?.();
  }, [qc]);
  const mode = q.data?.mode ?? 'standalone';
  const requests = (q.data?.requests || []).filter((r) => r.status === 'pending' || Date.now() - new Date(r.decidedAt || r.createdAt).getTime() < 3 * 86_400_000);
  const [, rerender] = useState(0);
  useEffect(() => {
    const on = () => rerender((n) => n + 1);
    window.addEventListener(SENT_EVENT, on);
    return () => window.removeEventListener(SENT_EVENT, on);
  }, []);
  const pending = requests.filter((r) => r.status === 'pending' && !sentDecisions.has(r.id)).length;
  return { mode, requests, pending, visible: mode === 'owner' || mode === 'cashier-approval' || requests.length > 0 };
}

export function ApprovalsSection({ mode, requests }: { mode: Mode; requests: ChangeRequestRow[] }): React.JSX.Element | null {
  const styles = useStyles();
  const qc = useQueryClient();
  const { notifySuccess, notifyError } = useAppToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const isOwner = mode === 'owner';

  const decide = async (r: ChangeRequestRow, decision: 'approve' | 'reject') => {
    setBusy(r.id);
    try {
      const out = await api('POST', `/api/change-requests/${encodeURIComponent(r.id)}/decide`, { decision, reason: decision === 'reject' ? reason.trim() || null : null });
      notifySuccess(out?.message || (decision === 'approve' ? 'Approved' : 'Rejected'));
      sentDecisions.set(r.id, decision);
      window.dispatchEvent(new Event(SENT_EVENT));
      setRejecting(null);
      setReason('');
      await qc.invalidateQueries({ queryKey: ['change-requests'] });
    } catch (err: any) {
      notifyError(err?.message || 'Could not send the decision');
    } finally {
      setBusy(null);
    }
  };

  if (!requests.length && !isOwner) return null;
  return (
    <>
      <div className={styles.head}>
        <Body1 className={styles.name}>{isOwner ? 'Changes waiting for your approval' : 'Changes sent to the owner'}</Body1>
      </div>
      {!requests.length && <div style={{ padding: '14px 12px' }}><Caption1 className={styles.muted}>Nothing waiting.</Caption1></div>}
      {requests.map((r) => {
        const sent = r.status === 'pending' ? sentDecisions.get(r.id) : undefined;
        const s = sent
          ? { text: sent === 'approve' ? 'Approved, applying on the cashier PC' : 'Rejected, telling the cashier PC', color: 'informative' as const }
          : STATUS[r.status];
        return (
          <div key={r.id} className={styles.item}>
            <div className={styles.top}>
              <span>{r.summary}</span>
              <Badge appearance="tint" color={s.color} size="small">
                {s.text}
              </Badge>
            </div>
            <Caption1 className={styles.muted}>
              {r.userName || 'Cashier'} · {new Date(r.createdAt).toLocaleString()}
              {r.status !== 'pending' && r.decidedBy ? ` · ${r.decidedBy}` : ''}
              {r.reason ? ` · ${r.reason}` : ''}
            </Caption1>
            {isOwner && r.status === 'pending' && !sent && (
              <div className={styles.actions}>
                {rejecting === r.id ? (
                  <>
                    <Input size="small" placeholder="Reason (optional)" value={reason} onChange={(_, d) => setReason(d.value)} />
                    <Button size="small" appearance="primary" disabled={busy === r.id} onClick={() => void decide(r, 'reject')}>
                      Reject
                    </Button>
                    <Button size="small" appearance="subtle" onClick={() => setRejecting(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <>
                    <Button size="small" appearance="primary" disabled={busy === r.id} onClick={() => void decide(r, 'approve')}>
                      Approve
                    </Button>
                    <Button size="small" disabled={busy === r.id} onClick={() => setRejecting(r.id)}>
                      Reject
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
