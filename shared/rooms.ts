/**
 * Estado das salas em memória. Sem dependência de rede: roda no servidor Node
 * e também no navegador do anfitrião (versão HTML única / P2P).
 * Usa Web Crypto (globalThis.crypto), disponível no Node 20+ e nos navegadores.
 */
import {
  type Card,
  type ClaimResult,
  type GameMode,
  type PatternId,
  type Rng,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  TOTAL_BALLS,
  cardSignature,
  evaluateClaim,
  generateCard,
} from './bingo';
import type { AutoDraw, RoomState, Winner } from './protocol';
import { AUTO_INTERVALS } from './protocol';

export interface Player {
  id: string;
  nickname: string;
  card: Card;
  connections: number;
  wins: PatternId[];
  lastClaimAt: number;
  joinedAt: number;
}

export interface Room {
  code: string;
  hostToken: string;
  mode: GameMode;
  drawn: number[];
  players: Map<string, Player>;
  winners: Winner[];
  auto: AutoDraw;
  timer: ReturnType<typeof setInterval> | null;
  round: number;
  hostConnections: number;
  createdAt: number;
  lastActivity: number;
}

export class RoomError extends Error {}

export const MAX_PLAYERS = 300;
export const MAX_NICKNAME = 20;
export const CLAIM_COOLDOWN_MS = 1500;
/** Salas sem atividade por esse tempo são removidas. */
export const ROOM_TTL_MS = 6 * 60 * 60 * 1000;

/** RNG criptográfico (sorteios e cartelas imprevisíveis). */
export const cryptoRng: Rng = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

function randomBytesB64(n: number): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(n));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** UUID v4. crypto.randomUUID só existe em contexto seguro, então há fallback. */
export function uuid(): string {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Cópia serializável de uma sala (para salvar no aparelho do anfitrião). */
export interface RoomSnapshot {
  code: string;
  hostToken: string;
  mode: GameMode;
  drawn: number[];
  players: { id: string; nickname: string; card: Card; wins: PatternId[]; joinedAt: number }[];
  winners: Winner[];
  auto: AutoDraw;
  round: number;
  createdAt: number;
}

export interface RoomManagerOptions {
  rng?: Rng;
  now?: () => number;
  /** Chamado sempre que o estado público de uma sala muda. */
  onChange?: (room: Room) => void;
}

export class RoomManager {
  readonly rooms = new Map<string, Room>();
  private rng: Rng;
  private now: () => number;
  private onChange: (room: Room) => void;

  constructor(opts: RoomManagerOptions = {}) {
    this.rng = opts.rng ?? cryptoRng;
    this.now = opts.now ?? Date.now;
    this.onChange = opts.onChange ?? (() => {});
  }

  private newCode(): string {
    for (let attempt = 0; attempt < 1000; attempt++) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[Math.floor(this.rng() * ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new RoomError('Não foi possível gerar um código de sala');
  }

  createRoom(): Room {
    const now = this.now();
    const room: Room = {
      code: this.newCode(),
      hostToken: randomBytesB64(18),
      mode: 'column',
      drawn: [],
      players: new Map(),
      winners: [],
      auto: { enabled: false, intervalMs: 5000 },
      timer: null,
      round: 1,
      hostConnections: 0,
      createdAt: now,
      lastActivity: now,
    };
    this.rooms.set(room.code, room);
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  require(code: string): Room {
    const room = this.rooms.get(code);
    if (!room) throw new RoomError('Sala não encontrada. Confira o código.');
    return room;
  }

  checkHost(room: Room, token: string): void {
    if (room.hostToken !== token) throw new RoomError('Credencial de anfitrião inválida');
  }

  private touch(room: Room): void {
    room.lastActivity = this.now();
  }

  /** Gera uma cartela que não se repete dentro da sala. */
  private uniqueCard(room: Room, extraTaken?: Set<string>): Card {
    const taken = extraTaken ?? new Set([...room.players.values()].map((p) => cardSignature(p.card)));
    for (;;) {
      const card = generateCard(this.rng);
      const sig = cardSignature(card);
      if (!taken.has(sig)) {
        taken.add(sig);
        return card;
      }
    }
  }

  join(room: Room, rawNickname: string, playerId?: string): Player {
    const nickname = String(rawNickname ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_NICKNAME);
    const existing = playerId ? room.players.get(playerId) : undefined;
    this.touch(room);
    if (existing) {
      // Reconexão: mantém a mesma cartela e as vitórias.
      if (nickname) existing.nickname = nickname;
      return existing;
    }
    if (!nickname) throw new RoomError('Digite um apelido');
    if (room.players.size >= MAX_PLAYERS) throw new RoomError('Sala cheia');
    const player: Player = {
      id: uuid(),
      nickname,
      card: this.uniqueCard(room),
      connections: 0,
      wins: [],
      lastClaimAt: 0,
      joinedAt: this.now(),
    };
    room.players.set(player.id, player);
    return player;
  }

  removePlayer(room: Room, playerId: string): boolean {
    this.touch(room);
    return room.players.delete(playerId);
  }

  setMode(room: Room, mode: GameMode): void {
    if (mode !== 'column' && mode !== 'full') throw new RoomError('Modo inválido');
    room.mode = mode;
    this.touch(room);
  }

  draw(room: Room): number | null {
    this.touch(room);
    if (room.drawn.length >= TOTAL_BALLS) {
      this.stopAuto(room);
      return null;
    }
    const drawnSet = new Set(room.drawn);
    const remaining: number[] = [];
    for (let n = 1; n <= TOTAL_BALLS; n++) if (!drawnSet.has(n)) remaining.push(n);
    const ball = remaining[Math.min(remaining.length - 1, Math.floor(this.rng() * remaining.length))];
    room.drawn.push(ball);
    if (room.drawn.length >= TOTAL_BALLS) this.stopAuto(room);
    return ball;
  }

  setAuto(room: Room, auto: AutoDraw): void {
    const intervalMs = (AUTO_INTERVALS as readonly number[]).includes(auto.intervalMs)
      ? auto.intervalMs
      : room.auto.intervalMs;
    this.stopAuto(room);
    room.auto = { enabled: Boolean(auto.enabled) && room.drawn.length < TOTAL_BALLS, intervalMs };
    this.touch(room);
    if (room.auto.enabled) {
      room.timer = setInterval(() => {
        const ball = this.draw(room);
        if (ball === null) this.stopAuto(room);
        this.onChange(room);
      }, intervalMs);
      room.timer.unref?.();
    }
  }

  stopAuto(room: Room): void {
    if (room.timer) clearInterval(room.timer);
    room.timer = null;
    room.auto = { ...room.auto, enabled: false };
  }

  /**
   * Validação antifraude de um BINGO. Usa APENAS dados do servidor:
   * a cartela emitida para o jogador e as bolas sorteadas oficialmente.
   */
  claim(room: Room, playerId: string, marked: number[] | null): { result: ClaimResult; winner?: Winner } {
    const player = room.players.get(playerId);
    if (!player) throw new RoomError('Jogador não está na sala');
    const now = this.now();
    if (now - player.lastClaimAt < CLAIM_COOLDOWN_MS) {
      throw new RoomError('Calma! Aguarde um instante antes de gritar de novo.');
    }
    player.lastClaimAt = now;
    this.touch(room);

    const safeMarked = Array.isArray(marked)
      ? marked.filter((n) => Number.isInteger(n)).slice(0, 100)
      : null;
    const result = evaluateClaim(player.card, room.drawn, safeMarked, room.mode, player.wins);
    if (!result.ok) return { result };

    player.wins.push(...result.patterns);
    const winner: Winner = {
      id: uuid(),
      playerId: player.id,
      nickname: player.nickname,
      patterns: result.patterns,
      card: player.card,
      ball: room.drawn[room.drawn.length - 1],
      drawCount: room.drawn.length,
      round: room.round,
      at: now,
      acknowledged: false,
    };
    room.winners.push(winner);
    // Pausa o sorteio automático para a comemoração.
    this.stopAuto(room);
    return { result, winner };
  }

  /** "Continuar rodada": fecha o alerta e segue sorteando (próximo prêmio). */
  acknowledgeWinners(room: Room): void {
    room.winners.forEach((w) => (w.acknowledged = true));
    this.touch(room);
  }

  /** "Reiniciar partida": novas cartelas para todos, sorteio zerado. */
  restart(room: Room): void {
    this.stopAuto(room);
    room.drawn = [];
    room.winners = [];
    room.round += 1;
    const taken = new Set<string>();
    for (const p of room.players.values()) {
      p.card = this.uniqueCard(room, taken);
      p.wins = [];
      p.lastClaimAt = 0;
    }
    this.touch(room);
  }

  exportRoom(room: Room): RoomSnapshot {
    return {
      code: room.code,
      hostToken: room.hostToken,
      mode: room.mode,
      drawn: [...room.drawn],
      players: [...room.players.values()].map((p) => ({
        id: p.id,
        nickname: p.nickname,
        card: p.card,
        wins: [...p.wins],
        joinedAt: p.joinedAt,
      })),
      winners: room.winners,
      auto: room.auto,
      round: room.round,
      createdAt: room.createdAt,
    };
  }

  /** Recria uma sala salva (ex.: o anfitrião recarregou a página). */
  importRoom(s: RoomSnapshot): Room {
    const existing = this.rooms.get(s.code);
    if (existing) return existing;
    const room: Room = {
      code: s.code,
      hostToken: s.hostToken,
      mode: s.mode,
      drawn: [...s.drawn],
      players: new Map(
        s.players.map((p) => [p.id, { ...p, wins: [...p.wins], connections: 0, lastClaimAt: 0 }]),
      ),
      winners: s.winners,
      auto: { ...s.auto, enabled: false },
      timer: null,
      round: s.round,
      hostConnections: 0,
      createdAt: s.createdAt,
      lastActivity: this.now(),
    };
    this.rooms.set(room.code, room);
    if (s.auto.enabled) this.setAuto(room, s.auto);
    return room;
  }

  deleteRoom(code: string): void {
    const room = this.rooms.get(code);
    if (room) this.stopAuto(room);
    this.rooms.delete(code);
  }

  /** Remove salas abandonadas. Retorna os códigos removidos. */
  sweep(): string[] {
    const now = this.now();
    const removed: string[] = [];
    for (const room of this.rooms.values()) {
      const anyoneOnline =
        room.hostConnections > 0 || [...room.players.values()].some((p) => p.connections > 0);
      if (!anyoneOnline && now - room.lastActivity > ROOM_TTL_MS) {
        this.deleteRoom(room.code);
        removed.push(room.code);
      }
    }
    return removed;
  }

  toState(room: Room): RoomState {
    return {
      code: room.code,
      mode: room.mode,
      drawn: [...room.drawn],
      players: [...room.players.values()]
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((p) => ({ id: p.id, nickname: p.nickname, online: p.connections > 0 })),
      winners: room.winners.map((w) => ({ ...w, patterns: [...w.patterns] })),
      auto: { ...room.auto },
      round: room.round,
      hostOnline: room.hostConnections > 0,
    };
  }
}
