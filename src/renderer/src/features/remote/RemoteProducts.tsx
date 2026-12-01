import React, { useMemo, useState } from 'react';
import {
  Badge,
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
  Radio,
  RadioGroup,
  Spinner,
  Subtitle2,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from '@fluentui/react-components';
import { ArrowClockwise20Regular, BoxArrowUp20Regular, Money20Regular, Search20Regular } from '@fluentui/react-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/components/win11';
import { formatPKR } from '@/lib/utils';
import { newCommandId, RemoteCommand, remoteGet, remotePost, RemoteProduct } from './remoteApi';
import { formatQty, timeAgo } from './remoteFormat';

const useStyles = makeStyles({
  page: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '24px', boxSizing: 'border-box' },
  toolbar: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  panel: {
    padding: '4px 0',
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    overflow: 'hidden',
  },
  num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
  muted: { color: tokens.colorNeutralForeground3 },
  actions: { display: 'flex', gap: '4px', justifyContent: 'flex-end' },
  form: { display: 'flex', flexDirection: 'column', gap: '12px' },
  section: { display: 'flex', flexDirection: 'column', gap: '8px' },
});

type Dlg = { kind: 'price' | 'stock'; product: RemoteProduct } | null;

const CMD_LABEL: Record<string, string> = {
  'product.update': 'Item change',
  'product.create': 'New item',
  'category.upsert': 'Category',
  'stock.movement': 'Stock',
};

function describe(c: RemoteCommand): string {
  const p = c.payload || {};
  const name = p.productName || p.product?.name || p.category?.name || p.productId || '';
  if (c.type === 'stock.movement') return `${p.type === 'out' ? 'Stock out' : 'Stock in'} ${formatQty(p.quantity)} — ${name}`;
  if (c.type === 'product.update' && p.patch?.price !== undefined) return `Price ${formatPKR(Number(p.patch.price))} — ${name}`;
  return `${CMD_LABEL[c.type] || c.type} — ${name}`;
}

export function RemoteProducts(): React.JSX.Element {
  const styles = useStyles();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [dlg, setDlg] = useState<Dlg>(null);

  const products = useQuery({
    queryKey: ['remote', 'products'],
    queryFn: () => remoteGet<{ products: RemoteProduct[] }>('/admin/products?limit=500').then((r) => r.products),
  });
  const commands = useQuery({
    queryKey: ['remote', 'commands'],
    queryFn: () => remoteGet<{ commands: RemoteCommand[] }>('/admin/commands?limit=50').then((r) => r.commands),
    refetchInterval: 20_000,
  });

  const pendingFor = useMemo(() => {
    const s = new Set<string>();
    for (const c of commands.data || []) if (c.status === 'pending' && c.payload?.productId) s.add(c.payload.productId);
    return s;
  }, [commands.data]);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const all = products.data || [];
    if (!needle) return all;
    return all.filter((p) => [p.name, p.category, p.barcode, p.skuCode].some((v) => String(v || '').toLowerCase().includes(needle)));
  }, [products.data, q]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['remote'] });
  };

  return (
    <div className={styles.page}>
      <PageHeader
        title="Products & stock"
        subtitle="Prices and stock as the cashier PC last reported. Changes are sent to the cashier PC and applied there."
        actions={
          <Button icon={<ArrowClockwise20Regular />} onClick={refresh} disabled={products.isFetching}>
            Refresh
          </Button>
        }
      />

      <div className={styles.toolbar}>
        <Input
          contentBefore={<Search20Regular />}
          placeholder="Search name, category, barcode"
          value={q}
          onChange={(_, d) => setQ(d.value)}
          style={{ minWidth: '320px' }}
        />
        <Caption1 className={styles.muted}>{list.length} items</Caption1>
      </div>

      {products.isError && (
        <MessageBar intent="error">
          <MessageBarBody>{(products.error as Error).message}</MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.panel}>
        {products.isLoading ? (
          <Spinner label="Loading products…" style={{ padding: 24 }} />
        ) : (
          <Table size="small" aria-label="Products">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>Item</TableHeaderCell>
                <TableHeaderCell>Category</TableHeaderCell>
                <TableHeaderCell className={styles.num}>Price</TableHeaderCell>
                <TableHeaderCell className={styles.num}>Cost</TableHeaderCell>
                <TableHeaderCell className={styles.num}>Stock</TableHeaderCell>
                <TableHeaderCell />
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((p) => {
                const low = p.openingStock !== null && p.minThreshold ? p.openingStock <= p.minThreshold : false;
                return (
                  <TableRow key={p.id}>
                    <TableCell>
                      <Body1>{p.name}</Body1>
                      {pendingFor.has(p.id) && (
                        <Badge appearance="tint" color="informative" size="small" style={{ marginLeft: 8 }}>
                          Change waiting
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <Caption1 className={styles.muted}>{p.category}</Caption1>
                    </TableCell>
                    <TableCell className={styles.num}>{formatPKR(p.price)}</TableCell>
                    <TableCell className={styles.num}>{p.costPrice ? formatPKR(p.costPrice) : '—'}</TableCell>
                    <TableCell className={styles.num}>
                      {p.openingStock === null ? (
                        <Caption1 className={styles.muted}>not tracked</Caption1>
                      ) : (
                        <Badge appearance="tint" color={p.openingStock <= 0 ? 'danger' : low ? 'warning' : 'subtle'}>
                          {formatQty(p.openingStock)} {p.unit || ''}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className={styles.actions}>
                        <Button size="small" icon={<Money20Regular />} onClick={() => setDlg({ kind: 'price', product: p })}>
                          Price
                        </Button>
                        {p.openingStock !== null && (
                          <Button size="small" icon={<BoxArrowUp20Regular />} onClick={() => setDlg({ kind: 'stock', product: p })}>
                            Stock
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!list.length && (
                <TableRow>
                  <TableCell colSpan={6}>
                    <Caption1 className={styles.muted}>
                      {products.data?.length ? 'No item matches the search.' : 'No items yet. Turn on Online sync on the cashier PC.'}
                    </Caption1>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </div>

      <section className={styles.section}>
        <Subtitle2>Changes sent to the cashier PC</Subtitle2>
        <div className={styles.panel}>
          <Table size="small" aria-label="Changes sent">
            <TableBody>
              {(commands.data || []).slice(0, 20).map((c) => (
                <TableRow key={c.id}>
                  <TableCell>{describe(c)}</TableCell>
                  <TableCell>
                    <Caption1 className={styles.muted}>{timeAgo(c.createdAt)}</Caption1>
                  </TableCell>
                  <TableCell>
                    <Badge
                      appearance="tint"
                      color={c.status === 'applied' ? 'success' : c.status === 'failed' ? 'danger' : 'informative'}
                      title={c.error || undefined}
                    >
                      {c.status === 'applied' ? 'Applied' : c.status === 'failed' ? 'Refused' : 'Waiting for cashier PC'}
                    </Badge>
                    {c.status === 'failed' && c.error && (
                      <Caption1 className={styles.muted} style={{ marginLeft: 8 }}>
                        {c.error}
                      </Caption1>
                    )}
                    {c.result?.stale && (
                      <Caption1 className={styles.muted} style={{ marginLeft: 8 }}>
                        (the item was also changed on the cashier PC)
                      </Caption1>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {!commands.data?.length && (
                <TableRow>
                  <TableCell>
                    <Caption1 className={styles.muted}>Nothing sent yet.</Caption1>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      {dlg?.kind === 'price' && <PriceDialog product={dlg.product} onClose={() => setDlg(null)} onSent={refresh} />}
      {dlg?.kind === 'stock' && <StockDialog product={dlg.product} onClose={() => setDlg(null)} onSent={refresh} />}
    </div>
  );
}

function useSend(onSent: () => void, onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (type: RemoteCommand['type'], payload: unknown) => {
    setBusy(true);
    setError('');
    try {
      await remotePost('/admin/commands', { id: newCommandId(), type, payload });
      onSent();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Could not send the change.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, send };
}

function PriceDialog({ product, onClose, onSent }: { product: RemoteProduct; onClose: () => void; onSent: () => void }) {
  const styles = useStyles();
  const [price, setPrice] = useState(String(product.price ?? ''));
  const { busy, error, setError, send } = useSend(onSent, onClose);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(price);
    if (!(n >= 0) || price.trim() === '') return setError('Enter a valid price.');
    void send('product.update', {
      productId: product.id,
      productName: product.name,
      baseUpdatedAt: product.updatedAt,
      patch: { price: n },
    });
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <form onSubmit={submit}>
          <DialogBody>
            <DialogTitle>Change price — {product.name}</DialogTitle>
            <DialogContent className={styles.form}>
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
              <Field label={`Sale price${product.unit ? ` (per ${product.unit})` : ''}`} hint={`Now ${formatPKR(product.price)}`}>
                <Input type="number" min={0} step="any" value={price} onChange={(_, d) => setPrice(d.value)} autoFocus />
              </Field>
              <Caption1 className={styles.muted}>The cashier PC applies it the next time it is online (usually within a minute).</Caption1>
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

/** Same reasons as the cashier PC's Stock Out screen (its reports group write-offs by them). */
const OUT_REASONS = ['Damage / Broken', 'Expired Goods', 'Spoiled / Wastage', 'Lost / Missing', 'Audit Adjustment', 'Other Reason'];

function StockDialog({ product, onClose, onSent }: { product: RemoteProduct; onClose: () => void; onSent: () => void }) {
  const styles = useStyles();
  const [type, setType] = useState<'in' | 'out'>('in');
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState(product.costPrice ? String(product.costPrice) : '');
  const [reason, setReason] = useState(OUT_REASONS[0]);
  const [note, setNote] = useState('');
  const { busy, error, setError, send } = useSend(onSent, onClose);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = Number(qty);
    if (!(q > 0)) return setError('Enter a quantity above 0.');
    if (type === 'in' && !(Number(cost) > 0)) return setError('Enter the purchase cost per unit for stock received.');
    void send('stock.movement', {
      productId: product.id,
      productName: product.name,
      type,
      quantity: q,
      ...(type === 'in' ? { unitCost: Number(cost), reason: 'Stock In (remote)' } : { reason }),
      note: note.trim() || undefined,
    });
  };

  const unit = product.unit || 'units';
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <form onSubmit={submit}>
          <DialogBody>
            <DialogTitle>Stock — {product.name}</DialogTitle>
            <DialogContent className={styles.form}>
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
              <Body1>
                On hand (last report): <strong>{formatQty(product.openingStock)} {unit}</strong>
              </Body1>
              <RadioGroup layout="horizontal" value={type} onChange={(_, d) => setType(d.value as 'in' | 'out')}>
                <Radio value="in" label="Stock in (received)" />
                <Radio value="out" label="Stock out (remove)" />
              </RadioGroup>
              <Field label={`Quantity (${unit})`} required>
                <Input type="number" min={0} step="any" value={qty} onChange={(_, d) => setQty(d.value)} autoFocus />
              </Field>
              {type === 'in' ? (
                <Field label={`Purchase cost per ${unit}`} required hint="Updates the average cost on the cashier PC.">
                  <Input type="number" min={0} step="any" value={cost} onChange={(_, d) => setCost(d.value)} />
                </Field>
              ) : (
                <Field label="Reason">
                  <select value={reason} onChange={(e) => setReason(e.target.value)} style={{ height: 32 }}>
                    {OUT_REASONS.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label="Note">
                <Input value={note} onChange={(_, d) => setNote(d.value)} placeholder="Optional" />
              </Field>
              <Caption1 className={styles.muted}>
                The cashier PC records this in its stock ledger, like a stock entry made there. Stock out is refused if the
                shop has less on hand by then.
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
