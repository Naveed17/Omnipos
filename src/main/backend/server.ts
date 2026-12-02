import cors from 'cors';
import express, { Express } from 'express';
import { createServer, Server as HttpServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { AddressInfo } from 'node:net';
import { registerRoutes } from './routes';
import { registerStaffUserRoutes } from './staffUsers';
import { cloudSync } from '../cloud/cloudSync';
import { activityLogMiddleware, registerActivityLogRoutes } from './activityLog';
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

/** Local-only actions the owner's PC may still do (its own activity notes, its own stock-lock PIN). */
const OWNER_PC_ALLOWED = [/^\/api\/activity-log$/, /^\/api\/stock-lock/];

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

  // The owner's PC is a copy of the till: sales and changes are made on the cashier PC
  // (owner changes travel to it as requests in the next step). Reading stays open.
  app.use((req, res, next) => {
    if (!cloudSync.isOwnerPc() || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (!req.path.startsWith('/api/') || OWNER_PC_ALLOWED.some((re) => re.test(req.path))) return next();
    res.status(423).json({
      error: "This is the owner's PC (a copy of the shop). Sales and changes are made on the cashier PC for now.",
      code: 'OWNER_PC_READ_ONLY',
    });
  });

  // Who did what: every change through the API is logged once it has been answered
  app.use(activityLogMiddleware());
  registerActivityLogRoutes(app);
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
