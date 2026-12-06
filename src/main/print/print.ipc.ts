import { BrowserWindow, ipcMain, net } from 'electron';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

/**
 * A4 documents (purchase invoice, GRN, debit / credit notes, statements, sale invoices,
 * quotations): render the HTML to a PDF and open it in a preview window. Chromium's PDF viewer
 * shows the real pages and has Print (with its own preview and printer choice) and Save, which
 * the Windows dialog opened by window.print() in a hidden frame could not ("No preview available").
 * Without `html`, the sender window itself is rendered with its print CSS.
 */
async function openPrintPreview(
  senderWin: BrowserWindow | null,
  options: { html?: string; title?: string; landscape?: boolean },
): Promise<{ ok: boolean; error?: string }> {
  let renderWin: BrowserWindow | null = null;
  try {
    let target = senderWin?.webContents;
    if (options.html) {
      renderWin = new BrowserWindow({
        show: false,
        width: 900,
        height: 1200,
        webPreferences: { javascript: false, sandbox: true, contextIsolation: true },
      });
      await renderWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(options.html)}`);
      await new Promise((r) => setTimeout(r, 300)); // fonts and images
      target = renderWin.webContents;
    }
    if (!target) return { ok: false, error: 'Nothing to print' };

    const pdf = await target.printToPDF({
      pageSize: 'A4',
      landscape: !!options.landscape,
      printBackground: true,
      preferCSSPageSize: true,
      margins: { marginType: 'default' },
    });
    const safe = (options.title || 'Document').replace(/[^a-z0-9 _-]+/gi, '').trim().slice(0, 60) || 'Document';
    const file = path.join(os.tmpdir(), `Omnipos ${safe} ${Date.now()}.pdf`);
    await fs.writeFile(file, pdf);

    const preview = new BrowserWindow({
      width: 960,
      height: 900,
      title: options.title || 'Print preview',
      autoHideMenuBar: true,
      parent: senderWin || undefined,
      webPreferences: { plugins: true, sandbox: true, contextIsolation: true },
    });
    preview.on('closed', () => {
      setTimeout(() => void fs.unlink(file).catch(() => {}), 60_000);
    });
    await preview.loadFile(file);
    return { ok: true };
  } catch (err: any) {
    console.error('[Print IPC] Preview error:', err);
    return { ok: false, error: err?.message || String(err) };
  } finally {
    if (renderWin && !renderWin.isDestroyed()) renderWin.destroy();
  }
}

/**
 * Google Maps "Share" links (maps.app.goo.gl, goo.gl/maps) only redirect to the full place link,
 * which holds the shop's id the review QR needs. Follows the redirects and returns the full link.
 */
async function resolveShortLink(raw: string): Promise<{ ok: boolean; url?: string; error?: string }> {
  let url = String(raw || '').trim();
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  if (!/^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//i.test(url)) return { ok: true, url };
  try {
    for (let i = 0; i < 6; i++) {
      const res = await net.fetch(url, { redirect: 'manual' });
      const next = res.headers.get('location');
      if (!next || res.status < 300 || res.status >= 400) break;
      url = new URL(next, url).toString();
      if (/google\.[a-z.]+\/maps\//i.test(url)) break;
    }
    return { ok: true, url };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export function registerPrintIpc(): void {
  ipcMain.handle('google:resolve-link', async (_event, url: string) => resolveShortLink(url));

  ipcMain.handle('print:preview', async (event, options?: { html?: string; title?: string; landscape?: boolean }) =>
    openPrintPreview(BrowserWindow.fromWebContents(event.sender), options || {}),
  );

  ipcMain.handle('print:get-printers', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return [];
    try {
      return await win.webContents.getPrintersAsync();
    } catch (err) {
      console.error('[Print IPC] getPrintersAsync error:', err);
      return [];
    }
  });

  ipcMain.handle(
    'print:receipt',
    async (
      event,
      options?: {
        printerName?: string;
        silent?: boolean;
        html?: string;
        copies?: number;
        is58mm?: boolean;
        printWidth?: string;
      },
    ) => {
      const senderWin = BrowserWindow.fromWebContents(event.sender);
      let installedPrinters: Electron.PrinterInfo[] = [];
      try {
        if (senderWin) {
          installedPrinters = await senderWin.webContents.getPrintersAsync();
        }
      } catch (err) {
        console.warn('[Print IPC] Could not get installed printers:', err);
      }

      // Resolve destination printer
      let targetPrinter = (options?.printerName || '').trim();

      if (!targetPrinter) {
        // Auto-detect thermal/POS printer from installed printers
        const thermalMatch = installedPrinters.find((p) =>
          /xprinter|pos|receipt|thermal|bixolon|epson.*tm|srp|xp-|rp-|zjiang/i.test(p.name),
        );
        if (thermalMatch) {
          targetPrinter = thermalMatch.name;
          console.log('[Print IPC] Auto-detected thermal printer:', targetPrinter);
        }
      } else {
        // Validate user selected printer (case-insensitive)
        const matched = installedPrinters.find(
          (p) => p.name.toLowerCase() === targetPrinter.toLowerCase(),
        );
        if (matched) {
          targetPrinter = matched.name;
        }
      }

      console.log(
        '[Print IPC] Target printer:',
        targetPrinter ? `"${targetPrinter}"` : '(System Default)',
        '| silent:',
        options?.silent ?? true,
      );

      // 1. If custom HTML (e.g. KOT Kitchen Ticket or Thermal Receipt) is provided:
      if (options?.html) {
        const is58 =
          options?.is58mm ||
          options?.printWidth === '58mm' ||
          options?.printWidth === '48mm' ||
          options?.printWidth === '44mm';
        const winWidth = is58 ? 240 : 330;

        const printWin = new BrowserWindow({
          show: false,
          width: winWidth,
          height: 1000,
          paintWhenInitiallyHidden: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        });

        try {
          await printWin.loadURL(
            `data:text/html;charset=utf-8,${encodeURIComponent(options.html)}`,
          );

          // Allow DOM, layout, CSS and fonts to completely paint
          await new Promise((resolve) => setTimeout(resolve, 600));

          if (printWin.isDestroyed()) {
            return { ok: false, error: 'Print window closed unexpectedly' };
          }

          return await new Promise((resolve) => {
            let settled = false;
            const timeout = setTimeout(() => {
              if (!settled) {
                settled = true;
                setTimeout(() => {
                  try {
                    if (!printWin.isDestroyed()) printWin.destroy();
                  } catch {}
                }, 1000);
                console.warn('[Print IPC] Thermal print job timed out (15s)');
                resolve({ ok: false, error: 'Print job timed out (15s)' });
              }
            }, 15000);

            printWin.webContents.print(
              {
                silent: options.silent ?? true,
                printBackground: true,
                deviceName: targetPrinter,
                margins: { marginType: 'none' },
                copies: options.copies && options.copies > 1 ? options.copies : 1,
              },
              (success, failureReason) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);

                // CRITICAL FIX: DO NOT destroy printWin immediately!
                // In Windows, when webContents.print callback fires, the spooler has just accepted
                // the job and is actively copying the EMF/GDI rendering buffer.
                // Destroying printWin immediately terminates the render process, causing Windows Spooler
                // to ingest an empty/aborted surface, resulting in completely blank white paper!
                setTimeout(() => {
                  try {
                    if (!printWin.isDestroyed()) {
                      printWin.destroy();
                    }
                  } catch {
                    /* ignore */
                  }
                }, 2500);

                if (!success) {
                  console.warn('[Print IPC] Thermal print failed:', failureReason);
                  resolve({ ok: false, error: failureReason });
                } else {
                  console.log('[Print IPC] Thermal print succeeded to:', targetPrinter || '(default)');
                  resolve({ ok: true });
                }
              },
            );
          });
        } catch (err: any) {
          setTimeout(() => {
            try {
              if (!printWin.isDestroyed()) printWin.destroy();
            } catch {}
          }, 1000);
          console.error('[Print IPC] Thermal print error:', err);
          return { ok: false, error: err?.message || String(err) };
        }
      }

      // 2. Otherwise print sender window directly (fallback)
      if (!senderWin) return { ok: false, error: 'Window not found' };

      return new Promise((resolve) => {
        let settled = false;
        const timeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve({ ok: false, error: 'Print timeout' });
          }
        }, 10000);

        senderWin.webContents.print(
          {
            silent: options?.silent ?? true,
            printBackground: true,
            deviceName: targetPrinter,
            margins: { marginType: 'none' },
          },
          (success, failureReason) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            if (!success) {
              console.warn('[Print IPC] Fallback print failed:', failureReason);
              resolve({ ok: false, error: failureReason });
            } else {
              resolve({ ok: true });
            }
          },
        );
      });
    },
  );
}
