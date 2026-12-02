import React, { useEffect, useState } from 'react';
import { Caption1, makeStyles, tokens } from '@fluentui/react-components';
import { CloudSync20Regular } from '@fluentui/react-icons';
import { useQueryClient } from '@tanstack/react-query';

const useStyles = makeStyles({
  bar: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 16px',
    backgroundColor: tokens.colorPaletteBlueBackground2,
    color: tokens.colorPaletteBlueForeground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
});

/**
 * Owner's PC: a slim note that this is a copy of the cashier PC, and a refresh of every screen's
 * data whenever the copy is brought up to date (every minute while online).
 */
export function OwnerPcBanner(): React.JSX.Element | null {
  const styles = useStyles();
  const qc = useQueryClient();
  const cloud = typeof window !== 'undefined' ? window.posApi?.cloud : undefined;
  const [owner, setOwner] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  useEffect(() => {
    if (!cloud) return;
    let stop = false;
    const read = async () => {
      try {
        const s = await cloud.status();
        if (!stop) {
          setOwner(s.enabled && s.role === 'owner');
          setUpdatedAt(s.lastPullAt);
        }
      } catch {
        /* ignore */
      }
    };
    void read();
    const t = setInterval(read, 30_000);
    const off = cloud.onDataChanged?.(() => {
      void qc.invalidateQueries();
      void read();
    });
    return () => {
      stop = true;
      clearInterval(t);
      off?.();
    };
  }, [cloud, qc]);

  if (!owner) return null;
  return (
    <div className={styles.bar} role="status">
      <CloudSync20Regular />
      <Caption1>
        Owner's PC: a copy of the cashier PC, updated every minute
        {updatedAt ? ` (last ${new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : ''}. Billing and
        changes are made on the cashier PC for now.
      </Caption1>
    </div>
  );
}
