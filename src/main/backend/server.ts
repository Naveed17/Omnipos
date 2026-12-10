import cors from 'cors';
import express, { Express } from 'express';
import { createServer, Server as HttpServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { AddressInfo } from 'node:net';
import { registerRoutes } from './routes';
import { registerStaffUserRoutes } from './staffUsers';
import { changeGateMiddleware, registerChangeRequestRoutes } from './changeRequests';
// Loads the sync client, which connects the approval gate to it
import '../cloud/cloudSync';
import { activityLogMiddleware, registerActivityLogRoutes } from './activityLog';
import { registerSalesResetRoutes } from './salesReset';
import { getImagesRoot } from '../backup/images-paths';

export interface BackendServer {
  url: string;
  close: () => Promise<void>;
}

function getLanIp(): string {
  const nets = networkInterfaces();
  for (const iface of Object.values(nets)) {
    for (const net of iface ?? []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

async function listen(httpServer: HttpServer, port: number, host: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => {
      const address = httpServer.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Unable to determine backend port.'));
        return;
      }
      resolve((address as AddressInfo).port);
    });
  });
}

export async function startBackendServer(port = 0, isLan = false): Promise<BackendServer> {
  const app: Express = express();
  const host = isLan ? '0.0.0.0' : '127.0.0.1';
  const httpServer = createServer(app);

  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '10mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'omnipos-backend' });
  });
  // Alias so renderer port-detection also works with /api/health
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'omnipos-backend' });
  });

  app.use('/images', express.static(getImagesRoot()));

  // Two PCs, one shop: on the cashier PC stock / product / settings changes wait for the
  // owner's approval; on the owner's PC changes are sent to the till (see changeRequests.ts)
  app.use(changeGateMiddleware());

  // Who did what: every change through the API is logged once it has been answered
  app.use(activityLogMiddleware());
  registerActivityLogRoutes(app);
  registerChangeRequestRoutes(app);
  registerSalesResetRoutes(app);
  registerRoutes(app);
  registerStaffUserRoutes(app);

  const actualPort = await listen(httpServer, port, host);
  const bindHost = host === '0.0.0.0' ? getLanIp() : '127.0.0.1';

  return {
    url: `http://${bindHost}:${actualPort}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
