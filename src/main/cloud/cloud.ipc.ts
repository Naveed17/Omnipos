import { ipcMain } from 'electron';
import { cloudSync } from './cloudSync';

/** Renderer access to the background cloud sync (posApi.cloud). */
export function registerCloudIpc(): void {
  ipcMain.handle('cloud:status', () => cloudSync.status());
  ipcMain.handle('cloud:enable', (_e, opts?: { role?: 'cashier' | 'owner'; adminUsername?: string; adminPassword?: string }) => cloudSync.enable(opts));
  ipcMain.handle('cloud:plan-role', () => cloudSync.planRole());
  ipcMain.handle('cloud:disable', () => cloudSync.disable());
  ipcMain.handle('cloud:sync-now', () => cloudSync.syncNow());
}
