/** Contrato de mensagens entre cliente e servidor (Socket.io). */
import type { Card, ClaimResult, GameMode, PatternId } from './bingo';

export interface PublicPlayer {
  id: string;
  nickname: string;
  online: boolean;
}

export interface Winner {
  id: string;
  playerId: string;
  nickname: string;
  patterns: PatternId[];
  card: Card;
  /** Bola que fechou o bingo e quantas já tinham saído. */
  ball: number;
  drawCount: number;
  /** Rodada (incrementa a cada "Reiniciar partida"). */
  round: number;
  at: number;
  /** O anfitrião já fechou o modal deste vencedor. */
  acknowledged: boolean;
}

export interface AutoDraw {
  enabled: boolean;
  intervalMs: number;
}

export interface RoomState {
  code: string;
  mode: GameMode;
  drawn: number[];
  players: PublicPlayer[];
  winners: Winner[];
  auto: AutoDraw;
  round: number;
  hostOnline: boolean;
}

export type Ack<T = object> = (res: ({ ok: true } & T) | { ok: false; error: string }) => void;

export interface ClientToServer {
  'host:create': (ack: Ack<{ code: string; hostToken: string }>) => void;
  'host:resume': (p: { code: string; hostToken: string }, ack: Ack) => void;
  'host:setMode': (p: { mode: GameMode }, ack?: Ack) => void;
  'host:draw': (ack?: Ack<{ ball: number }>) => void;
  'host:auto': (p: AutoDraw, ack?: Ack) => void;
  'host:continue': (ack?: Ack) => void;
  'host:restart': (ack?: Ack) => void;
  'host:kick': (p: { playerId: string }, ack?: Ack) => void;
  'player:join': (
    p: { code: string; nickname: string; playerId?: string },
    ack: Ack<{ playerId: string; card: Card; nickname: string }>,
  ) => void;
  'player:claim': (p: { marked: number[] | null }, ack: Ack<{ result: ClaimResult }>) => void;
  'player:leave': () => void;
}

export interface ServerToClient {
  'room:state': (s: RoomState) => void;
  'player:card': (p: { card: Card; round: number }) => void;
  'player:kicked': () => void;
  'room:falseClaim': (p: { nickname: string; message: string }) => void;
  'room:closed': () => void;
}

export const AUTO_INTERVALS = [3000, 5000, 8000, 10000, 15000] as const;
