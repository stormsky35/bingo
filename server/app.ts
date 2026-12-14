import express from 'express';
import { existsSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { Server, type Socket } from 'socket.io';
import { type GameMode, isValidRoomCode, normalizeRoomCode } from '../shared/bingo';
import type { ClientToServer, ServerToClient } from '../shared/protocol';
import { type Room, RoomError, RoomManager } from './rooms';

interface SocketData {
  code?: string;
  role?: 'host' | 'player';
  playerId?: string;
}

type BingoSocket = Socket<ClientToServer, ServerToClient, Record<string, never>, SocketData>;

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

  const broadcast = (room: Room) => io.to(`room:${room.code}`).emit('room:state', rooms.toState(room));
  const rooms = new RoomManager({ onChange: broadcast });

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

  /** Desvincula o socket da sala anterior, atualizando o status online. */
  function detach(socket: BingoSocket) {
    const { code, role, playerId } = socket.data;
    if (!code) return;
    const room = rooms.get(code);
    socket.leave(`room:${code}`);
    if (playerId) socket.leave(`player:${playerId}`);
    socket.data = {};
    if (!room) return;
    if (role === 'host') room.hostConnections = Math.max(0, room.hostConnections - 1);
    if (role === 'player' && playerId) {
      const p = room.players.get(playerId);
      if (p) p.connections = Math.max(0, p.connections - 1);
    }
    broadcast(room);
  }

  function hostRoom(socket: BingoSocket): Room {
    const { code, role } = socket.data;
    if (role !== 'host' || !code) throw new RoomError('Apenas o anfitrião pode fazer isso');
    return rooms.require(code);
  }

  /** Envolve handlers convertendo exceções em respostas { ok: false }. */
  function safe<A extends unknown[]>(fn: (...args: A) => void) {
    return (...args: A) => {
      try {
        fn(...args);
      } catch (err) {
        const ack = args.findLast((a) => typeof a === 'function') as
          | ((r: { ok: false; error: string }) => void)
          | undefined;
        const error = err instanceof RoomError ? err.message : 'Erro inesperado';
        if (!(err instanceof RoomError)) console.error(err);
        ack?.({ ok: false, error });
      }
    };
  }

  io.on('connection', (socket: BingoSocket) => {
    const attachHost = (room: Room) => {
      detach(socket);
      socket.data = { code: room.code, role: 'host' };
      socket.join(`room:${room.code}`);
      room.hostConnections++;
      broadcast(room);
    };

    socket.on(
      'host:create',
      safe((ack) => {
        const room = rooms.createRoom();
        attachHost(room);
        ack({ ok: true, code: room.code, hostToken: room.hostToken });
      }),
    );

    socket.on(
      'host:resume',
      safe((p, ack) => {
        const room = rooms.require(normalizeRoomCode(String(p?.code ?? '')));
        rooms.checkHost(room, String(p?.hostToken ?? ''));
        attachHost(room);
        ack({ ok: true });
      }),
    );

    socket.on(
      'host:setMode',
      safe((p, ack) => {
        const room = hostRoom(socket);
        rooms.setMode(room, p?.mode as GameMode);
        broadcast(room);
        ack?.({ ok: true });
      }),
    );

    socket.on(
      'host:draw',
      safe((ack) => {
        const room = hostRoom(socket);
        const ball = rooms.draw(room);
        broadcast(room);
        if (ball === null) ack?.({ ok: false, error: 'Todas as 75 bolas já foram sorteadas' });
        else ack?.({ ok: true, ball });
      }),
    );

    socket.on(
      'host:auto',
      safe((p, ack) => {
        const room = hostRoom(socket);
        rooms.setAuto(room, { enabled: !!p?.enabled, intervalMs: Number(p?.intervalMs) });
        broadcast(room);
        ack?.({ ok: true });
      }),
    );

    socket.on(
      'host:continue',
      safe((ack) => {
        const room = hostRoom(socket);
        rooms.acknowledgeWinners(room);
        broadcast(room);
        ack?.({ ok: true });
      }),
    );

    socket.on(
      'host:restart',
      safe((ack) => {
        const room = hostRoom(socket);
        rooms.restart(room);
        for (const p of room.players.values()) {
          io.to(`player:${p.id}`).emit('player:card', { card: p.card, round: room.round });
        }
        broadcast(room);
        ack?.({ ok: true });
      }),
    );

    socket.on(
      'host:kick',
      safe((p, ack) => {
        const room = hostRoom(socket);
        const id = String(p?.playerId ?? '');
        io.to(`player:${id}`).emit('player:kicked');
        io.in(`player:${id}`).socketsLeave([`room:${room.code}`, `player:${id}`]);
        for (const s of io.of('/').sockets.values()) {
          if (s.data.playerId === id) s.data = {};
        }
        rooms.removePlayer(room, id);
        broadcast(room);
        ack?.({ ok: true });
      }),
    );

    socket.on(
      'player:join',
      safe((p, ack) => {
        const code = normalizeRoomCode(String(p?.code ?? ''));
        if (!isValidRoomCode(code)) throw new RoomError('Código deve ter de 4 a 6 caracteres');
        const room = rooms.require(code);
        const player = rooms.join(room, String(p?.nickname ?? ''), p?.playerId ? String(p.playerId) : undefined);
        if (socket.data.playerId !== player.id || socket.data.code !== room.code) {
          detach(socket);
          socket.data = { code: room.code, role: 'player', playerId: player.id };
          socket.join([`room:${room.code}`, `player:${player.id}`]);
          player.connections++;
        }
        ack({ ok: true, playerId: player.id, card: player.card, nickname: player.nickname });
        broadcast(room);
      }),
    );

    socket.on(
      'player:claim',
      safe((p, ack) => {
        const { code, role, playerId } = socket.data;
        if (role !== 'player' || !code || !playerId) throw new RoomError('Entre em uma sala primeiro');
        const room = rooms.require(code);
        const marked = p?.marked === null ? null : Array.isArray(p?.marked) ? p.marked.map(Number) : [];
        const { result, winner } = rooms.claim(room, playerId, marked);
        ack({ ok: true, result });
        if (winner) broadcast(room);
        else {
          const nickname = room.players.get(playerId)?.nickname ?? '?';
          io.to(`room:${room.code}`).emit('room:falseClaim', { nickname, message: result.message });
        }
      }),
    );

    socket.on(
      'player:leave',
      safe(() => {
        const { code, playerId } = socket.data;
        const room = code ? rooms.get(code) : undefined;
        detach(socket);
        if (room && playerId) {
          rooms.removePlayer(room, playerId);
          broadcast(room);
        }
      }),
    );

    socket.on('disconnect', () => detach(socket));
  });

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
