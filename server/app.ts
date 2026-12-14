import express from 'express';
import { existsSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { Server } from 'socket.io';
import type { ClientToServer, ServerToClient } from '../shared/protocol';
import { type HubSocket, type SocketData, createRoomService } from '../shared/service';

export function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((i): i is NonNullable<typeof i> => !!i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

export interface BingoServerOptions {
  /** Pasta com o build do cliente (servida em produção). */
  staticDir?: string;
  tls?: { key: string; cert: string };
}

export function createBingoServer(opts: BingoServerOptions = {}) {
  const app = express();
  const server = opts.tls ? https.createServer(opts.tls, app) : http.createServer(app);
  const io = new Server<ClientToServer, ServerToClient, Record<string, never>, SocketData>(server, {
    cors: { origin: true },
    // Celulares com tela bloqueada param de responder; detectamos rápido e
    // o cliente reconecta sozinho ao voltar.
    pingInterval: 10_000,
    pingTimeout: 8_000,
    connectionStateRecovery: { maxDisconnectionDuration: 2 * 60_000 },
  });

  const { rooms, attach } = createRoomService({
    emitTo: (room, event, ...args) => (io.to(room).emit as any)(event, ...args),
    leaveAll: (room, rs) => io.in(room).socketsLeave(rs),
    forEachSocket: (fn) => io.of('/').sockets.forEach((s) => fn(s as unknown as HubSocket)),
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.rooms.size });
  });
  app.get('/api/info', (_req, res) => {
    res.json({ lanIps: lanAddresses() });
  });

  if (opts.staticDir && existsSync(opts.staticDir)) {
    const dir = opts.staticDir;
    app.use(
      express.static(dir, {
        setHeaders(res, file) {
          if (file.endsWith('sw.js') || file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/socket.io')) return next();
      res.sendFile(path.join(dir, 'index.html'));
    });
  }

  const sweepTimer = setInterval(() => {
    for (const code of rooms.sweep()) io.to(`room:${code}`).emit('room:closed');
  }, 10 * 60_000);
  sweepTimer.unref();

  io.on('connection', (socket) => attach(socket as unknown as HubSocket));

  return {
    app,
    io,
    server,
    rooms,
    listen(port: number, host = '0.0.0.0') {
      return new Promise<number>((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        });
      });
    },
    close() {
      clearInterval(sweepTimer);
      for (const code of [...rooms.rooms.keys()]) rooms.deleteRoom(code);
      return new Promise<void>((resolve) => io.close(() => resolve()));
    },
  };
}
