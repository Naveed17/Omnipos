import React from 'react';
import { Button, Switch, Caption1, Label } from '@fluentui/react-components';
import { ChevronUp16Regular, ChevronDown16Regular, ReOrderDotsVertical16Regular } from '@fluentui/react-icons';
import { INVOICE_SECTIONS, resolveInvoiceLayout, type InvoiceLayoutItem } from '@/lib/invoiceReceipt';

const LABELS: Record<string, string> = Object.fromEntries(INVOICE_SECTIONS.map((s) => [s.id, s.label]));

/**
 * Settings → Printer and billing (Invoice design): the invoice's sections as a list the user can
 * drag (or move with the arrow buttons) to change their order, and switch off to hide.
 */
export function InvoiceLayoutEditor({
  value,
  onChange,
}: {
  value?: InvoiceLayoutItem[];
  onChange: (next: InvoiceLayoutItem[]) => void;
}) {
  const items = resolveInvoiceLayout(value);
  const [dragIdx, setDragIdx] = React.useState<number | null>(null);
  const [overIdx, setOverIdx] = React.useState<number | null>(null);

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= items.length) return;
    const next = [...items];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it);
    onChange(next);
  };

  const border = 'rgba(128, 128, 128, 0.28)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <Label style={{ fontSize: '13px', fontWeight: 600 }}>Invoice layout</Label>
        <Button size="small" appearance="subtle" onClick={() => onChange(resolveInvoiceLayout([]))}>
          Reset order
        </Button>
      </div>
      <div
        style={{ border: `1px solid ${border}`, borderRadius: '8px', overflow: 'hidden' }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverIdx(null);
        }}
      >
        {items.map((it, i) => {
          const showLineAbove = dragIdx !== null && overIdx === i && dragIdx !== i && dragIdx !== i - 1;
          const showLineBelow = dragIdx !== null && overIdx === items.length && i === items.length - 1 && dragIdx !== i;
          return (
            <div
              key={it.id}
              draggable
              onDragStart={(e) => {
                setDragIdx(i);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', it.id);
              }}
              onDragEnd={() => {
                setDragIdx(null);
                setOverIdx(null);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                setOverIdx(e.clientY < r.top + r.height / 2 ? i : i + 1);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIdx !== null && overIdx !== null) move(dragIdx, overIdx > dragIdx ? overIdx - 1 : overIdx);
                setDragIdx(null);
                setOverIdx(null);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '5px 8px',
                borderTop: i === 0 ? 'none' : `1px solid ${border}`,
                boxShadow: showLineAbove
                  ? 'inset 0 2px 0 var(--kb-accent, #E51937)'
                  : showLineBelow
                    ? 'inset 0 -2px 0 var(--kb-accent, #E51937)'
                    : undefined,
                background: dragIdx === i ? 'rgba(128, 128, 128, 0.12)' : undefined,
                opacity: it.visible ? 1 : 0.5,
                cursor: 'grab',
                userSelect: 'none',
              }}
            >
              <ReOrderDotsVertical16Regular style={{ flexShrink: 0, color: 'rgba(128,128,128,0.9)' }} />
              <span style={{ flex: 1, minWidth: 0, fontSize: '12.5px' }}>{LABELS[it.id]}</span>
              <Button
                size="small"
                appearance="subtle"
                icon={<ChevronUp16Regular />}
                aria-label={`Move ${LABELS[it.id]} up`}
                title="Move up"
                disabled={i === 0}
                onClick={() => move(i, i - 1)}
              />
              <Button
                size="small"
                appearance="subtle"
                icon={<ChevronDown16Regular />}
                aria-label={`Move ${LABELS[it.id]} down`}
                title="Move down"
                disabled={i === items.length - 1}
                onClick={() => move(i, i + 1)}
              />
              <Switch
                aria-label={`Show ${LABELS[it.id]}`}
                checked={it.visible}
                onChange={(_, d) => onChange(items.map((x, j) => (j === i ? { ...x, visible: d.checked } : x)))}
              />
            </div>
          );
        })}
      </div>
      <Caption1 style={{ color: 'rgba(128, 128, 128, 0.85)' }}>
        Drag a row (or use the arrows) to move that part of the invoice; switch it off to leave it out. The preview shows the result.
      </Caption1>
    </div>
  );
}
