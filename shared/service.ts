/**
 * Regras do "servidor" de Bingo, independentes do transporte.
 * Usado pelo servidor Node (Socket.io) e pelo celular do anfitrião na versão
 * HTML única (WebRTC/PeerJS). O "socket" e o "hub" são interfaces mínimas.
 */
import { type GameMode, isValidRoomCode, normalizeRoomCode } from './bingo';
import { type Room, RoomError, RoomManager } from './rooms';

export interface SocketData {
  code?: string;
  role?: 'host' | 'player';
  playerId?: string;
}

type Handler = (...args: any[]) => void;

/** O mínimo de um socket do lado do servidor (compatível com socket.io). */
export interface HubSocket {
  data: SocketData;
  join(rooms: string | string[]): void;
  leave(room: string): void;
  emit(event: string, ...args: any[]): unknown;
  on(event: string, fn: Handler): unknown;
}

/** Operações de difusão (compatível com io.to(...).emit etc.). */
export interface Hub {
  emitTo(room: string, event: string, ...args: any[]): void;
  leaveAll(room: string, rooms: string[]): void;
  forEachSocket(fn: (s: HubSocket) => void): void;
}

export function createRoomService(hub: Hub, opts: { onState?: (room: Room) => void } = {}) {
  const broadcast = (room: Room) => {
    hub.emitTo(`room:${room.code}`, 'room:state', rooms.toState(room));
    opts.onState?.(room);
  };
  const rooms = new RoomManager({ onChange: broadcast });

  /** Desvincula o socket da sala anterior, atualizando o status online. */
  function detach(socket: HubSocket) {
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

  function hostRoom(socket: HubSocket): Room {
    const { code, role } = socket.data;
    if (role !== 'host' || !code) throw new RoomError('Apenas o anfitrião pode fazer isso');
    return rooms.require(code);
  }

  /** Envolve handlers convertendo exceções em respostas { ok: false }. */
  function safe(fn: Handler): Handler {
    return (...args: any[]) => {
      try {
        fn(...args);
      } catch (err) {
        const ack = [...args].reverse().find((a) => typeof a === 'function');
        const error = err instanceof RoomError ? err.message : 'Erro inesperado';
        if (!(err instanceof RoomError)) console.error(err);
        ack?.({ ok: false, error });
      }
    };
  }

  function attach(socket: HubSocket) {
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
          hub.emitTo(`player:${p.id}`, 'player:card', { card: p.card, round: room.round });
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
        hub.emitTo(`player:${id}`, 'player:kicked');
        hub.leaveAll(`player:${id}`, [`room:${room.code}`, `player:${id}`]);
        hub.forEachSocket((s) => {
          if (s.data.playerId === id) s.data = {};
        });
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
          hub.emitTo(`room:${room.code}`, 'room:falseClaim', { nickname, message: result.message });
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
  }

  return { rooms, broadcast, attach };
}
