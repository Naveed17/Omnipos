import { ipcMain } from 'electron';
import { cloudSync } from './cloudSync';

/** Renderer access to the background cloud sync (posApi.cloud). */
export function registerCloudIpc(): void {
  ipcMain.handle('cloud:status', () => cloudSync.status());
  ipcMain.handle('cloud:enable', () => cloudSync.enable());
  ipcMain.handle('cloud:disable', () => cloudSync.disable());
  ipcMain.handle('cloud:sync-now', () => cloudSync.syncNow());
}
