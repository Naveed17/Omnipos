import React from 'react';
import type { StoreSettings } from '@/features/admin/AdminSettingsView';
import { receiptLogoHeight, receiptLogoLayout } from '@/lib/invoiceReceipt';

/**
 * On-screen receipt previews: the store block with the logo where Settings → Printer and billing
 * put it (same rules as receiptHeaderHtml for the printed receipt).
 */
function Logo({ settings, margin }: { settings: Partial<StoreSettings>; margin: string }) {
  return (
    <img
      src={settings.receiptLogo}
      alt=""
      style={{ display: 'block', margin, maxWidth: '100%', maxHeight: `${receiptLogoHeight(settings)}px`, objectFit: 'contain' }}
    />
  );
}

export function ReceiptLogoHeader({
  settings,
  name,
  rest,
}: {
  settings: Partial<StoreSettings>;
  name: React.ReactNode;
  rest: React.ReactNode;
}) {
  const { position, showName } = receiptLogoLayout(settings);
  const nameNode = showName ? name : null;
  if (position === 'top')
    return (
      <>
        <Logo settings={settings} margin="0 auto 6px" />
        {nameNode}
        {rest}
      </>
    );
  if (position === 'middle')
    return (
      <>
        {nameNode}
        <Logo settings={settings} margin="4px auto" />
        {rest}
      </>
    );
  if (position === 'left' || position === 'right')
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexDirection: position === 'left' ? 'row' : 'row-reverse' }}>
        <div style={{ flex: '0 0 auto', maxWidth: '40%' }}>
          <Logo settings={settings} margin="0" />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          {nameNode}
          {rest}
        </div>
      </div>
    );
  return (
    <>
      {nameNode}
      {rest}
    </>
  );
}

/** The logo under the footer lines when its position is "bottom". */
export function ReceiptLogoBottom({ settings }: { settings: Partial<StoreSettings> }) {
  if (receiptLogoLayout(settings).position !== 'bottom') return null;
  return <Logo settings={settings} margin="8px auto 0" />;
}
