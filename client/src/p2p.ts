/**
 * Transporte P2P (WebRTC via PeerJS) para a versão "HTML único".
 *
 * - O celular do ANFITRIÃO vira o servidor: roda o mesmo createRoomService do
 *   Node, guarda a sala no localStorage e aceita conexões dos jogadores.
 * - O celular do JOGADOR conecta direto no anfitrião (peer id "bingo75-CODIGO").
 * - O servidor público do PeerJS só faz o "aperto de mão" inicial; os dados do
 *   jogo trafegam direto entre os aparelhos.
 *
 * Expõe um objeto com a mesma cara do cliente socket.io usado pelas telas.
 */
import { type DataConnection, Peer, type PeerOptions } from 'peerjs';
import { normalizeRoomCode } from '../../shared/bingo';
import type { RoomSnapshot } from '../../shared/rooms';
import { type Hub, type HubSocket, type SocketData, createRoomService } from '../../shared/service';

const PEER_PREFIX = 'bingo75-';
const PING_MS = 4000;
const DEAD_MS = 14000;

type Fn = (...args: any[]) => void;

/** Mensagens trocadas pelo DataChannel. */
type Msg =
  | { t: 'emit'; e: string; a: unknown[]; id?: number }
  | { t: 'ack'; id: number; r: unknown }
  | { t: 'ev'; e: string; a: unknown[] }
  | { t: 'ping' }
  | { t: 'pong' };

class Emitter {
  private map = new Map<string, Set<Fn>>();
  on(e: string, f: Fn) {
    if (!this.map.has(e)) this.map.set(e, new Set());
    this.map.get(e)!.add(f);
    return this;
  }
  off(e: string, f: Fn) {
    this.map.get(e)?.delete(f);
    return this;
  }
  once(e: string, f: Fn) {
    const w = (...a: any[]) => {
      this.off(e, w);
      f(...a);
    };
    return this.on(e, w);
  }
  fire(e: string, ...a: any[]) {
    for (const f of [...(this.map.get(e) ?? [])]) {
      try {
        f(...a);
      } catch (err) {
        console.error(err);
      }
    }
  }
}

function peerOptions(): PeerOptions {
  // Permite apontar para um PeerServer próprio (testes ou rede sem internet):
  // localStorage.setItem('bingo.peerServer', '{"host":"192.168.0.10","port":9000,"path":"/","secure":false}')
  try {
    const custom = localStorage.getItem('bingo.peerServer');
    if (custom) return { debug: 0, ...JSON.parse(custom) };
  } catch {
    /* ignora */
  }
  return { debug: 0 };
}

// ---------------------------------------------------------------------------
// Lado do ANFITRIÃO: servidor dentro do navegador
// ---------------------------------------------------------------------------

/** Socket "virtual" do lado do servidor (um por conexão). */
class VSocket implements HubSocket {
  data: SocketData = {};
  rooms = new Set<string>();
  private handlers = new Map<string, Fn>();
  constructor(private send: (event: string, args: unknown[]) => void) {}
  join(r: string | string[]) {
    (Array.isArray(r) ? r : [r]).forEach((x) => this.rooms.add(x));
  }
  leave(r: string) {
    this.rooms.delete(r);
  }
  emit(event: string, ...args: unknown[]) {
    this.send(event, args);
    return true;
  }
  on(event: string, fn: Fn) {
    this.handlers.set(event, fn);
  }
  receive(event: string, args: unknown[], ack?: Fn) {
    const h = this.handlers.get(event);
    if (h) h(...args, ...(ack ? [ack] : []));
  }
}

export type HostNetStatus = 'starting' | 'online' | 'offline' | 'error';

class LocalServer {
  readonly sockets = new Set<VSocket>();
  readonly service;
  peer: Peer | null = null;
  code: string | null = null;
  status: HostNetStatus = 'starting';
  statusDetail = '';
  readonly statusEvents = new Emitter();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const hub: Hub = {
      emitTo: (room, event, ...args) => {
        for (const s of this.sockets) if (s.rooms.has(room)) s.emit(event, ...args);
      },
      leaveAll: (room, rs) => {
        for (const s of this.sockets) if (s.rooms.has(room)) rs.forEach((r) => s.leave(r));
      },
      forEachSocket: (fn) => this.sockets.forEach(fn),
    };
    this.service = createRoomService(hub, {
      onState: (room) => {
        try {
          localStorage.setItem(`bingo.p2p.room.${room.code}`, JSON.stringify(this.service.rooms.exportRoom(room)));
        } catch {
          /* cota cheia */
        }
      },
    });
  }

  addSocket(send: (event: string, args: unknown[]) => void): VSocket {
    const s = new VSocket(send);
    this.sockets.add(s);
    this.service.attach(s);
    return s;
  }

  removeSocket(s: VSocket) {
    if (!this.sockets.has(s)) return;
    s.receive('disconnect', []);
    this.sockets.delete(s);
  }

  /** Recupera uma sala salva neste aparelho (após recarregar a página). */
  restore(code: string): boolean {
    if (this.service.rooms.get(code)) return true;
    try {
      const raw = localStorage.getItem(`bingo.p2p.room.${code}`);
      if (!raw) return false;
      this.service.rooms.importRoom(JSON.parse(raw) as RoomSnapshot);
      return true;
    } catch {
      return false;
    }
  }

  private setStatus(s: HostNetStatus, detail = '') {
    this.status = s;
    this.statusDetail = detail;
    this.statusEvents.fire('change', s, detail);
  }

  /** Publica a sala na rede: peer id fixo derivado do código. */
  listen(code: string) {
    if (this.code === code && this.peer && !this.peer.destroyed) return;
    this.peer?.destroy();
    this.code = code;
    this.setStatus('starting');
    const peer = new Peer(PEER_PREFIX + code, peerOptions());
    this.peer = peer;

    peer.on('open', () => this.setStatus('online'));
    peer.on('disconnected', () => {
      // Perdeu o servidor de sinalização: jogadores já conectados continuam;
      // novos precisam dele, então tentamos voltar.
      this.setStatus('offline', 'Reconectando ao serviço de conexão…');
      this.scheduleRetry(() => !peer.destroyed && peer.reconnect());
    });
    peer.on('error', (err: any) => {
      if (err?.type === 'unavailable-id') {
        // A sessão anterior (antes de recarregar) ainda está registrada; espera expirar.
        this.setStatus('offline', 'Retomando a sala… (pode levar até 1 minuto)');
        peer.destroy();
        this.peer = null;
        this.code = null;
        this.scheduleRetry(() => this.listen(code), 5000);
      } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err?.type)) {
        this.setStatus('offline', 'Sem internet para o serviço de conexão. Tentando de novo…');
        this.scheduleRetry(() => {
          if (peer.destroyed) this.listen(code);
          else if (peer.disconnected) peer.reconnect();
        });
      } else if (err?.type !== 'peer-unavailable') {
        console.warn('PeerJS', err);
      }
    });
    peer.on('connection', (conn) => this.acceptConnection(conn));
  }

  private scheduleRetry(fn: () => void, ms = 3000) {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      try {
        fn();
      } catch (err) {
        console.warn(err);
      }
    }, ms);
  }

  private acceptConnection(conn: DataConnection) {
    let socket: VSocket | null = null;
    let lastSeen = Date.now();
    let watchdog: ReturnType<typeof setInterval> | null = null;
    const send = (m: Msg) => {
      try {
        if (conn.open) conn.send(m);
      } catch {
        /* conexão caindo */
      }
    };
    const close = () => {
      if (watchdog) clearInterval(watchdog);
      if (socket) this.removeSocket(socket);
      socket = null;
      try {
        conn.close();
      } catch {
        /* já fechada */
      }
    };
    conn.on('open', () => {
      socket = this.addSocket((e, a) => send({ t: 'ev', e, a }));
      // Celular bloqueado não avisa que saiu: detectamos pela falta de ping.
      watchdog = setInterval(() => {
        if (Date.now() - lastSeen > DEAD_MS) close();
      }, PING_MS);
    });
    conn.on('data', (raw) => {
      lastSeen = Date.now();
      const m = raw as Msg;
      if (!socket || !m || typeof m !== 'object') return;
      if (m.t === 'ping') send({ t: 'pong' });
      else if (m.t === 'emit' && typeof m.e === 'string' && Array.isArray(m.a)) {
        // Jogadores remotos só podem usar eventos de jogador.
        if (!m.e.startsWith('player:')) {
          if (m.id != null) send({ t: 'ack', id: m.id, r: { ok: false, error: 'Não permitido' } });
          return;
        }
        socket.receive(m.e, m.a, m.id != null ? (r: unknown) => send({ t: 'ack', id: m.id!, r }) : undefined);
      }
    });
    conn.on('close', close);
    conn.on('error', close);
  }
}

// ---------------------------------------------------------------------------
// Fachada com a mesma API do cliente socket.io usada pelas telas
// ---------------------------------------------------------------------------

type Target =
  | { kind: 'idle' }
  | { kind: 'host'; server: LocalServer; vsocket: VSocket }
  | { kind: 'player'; code: string };

class P2PSocket {
  connected = true;
  private ev = new Emitter();
  private target: Target = { kind: 'idle' };
  private server: LocalServer | null = null;

  // estado do jogador
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private nextId = 1;
  private pending = new Map<number, Fn>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPong = 0;
  private attempts = 0;

  on(e: string, f: Fn) {
    this.ev.on(e, f);
    return this;
  }
  off(e: string, f: Fn) {
    this.ev.off(e, f);
    return this;
  }
  once(e: string, f: Fn) {
    this.ev.once(e, f);
    return this;
  }

  /** Servidor local (criado sob demanda no aparelho do anfitrião). */
  hostServer(): LocalServer {
    if (!this.server) this.server = new LocalServer();
    return this.server;
  }

  private ensureHostTarget() {
    if (this.target.kind === 'host') return this.target;
    this.teardownPlayer();
    const server = this.hostServer();
    // Clona como a rede faria: as telas nunca recebem objetos internos do servidor.
    const vsocket = server.addSocket((e, a) => {
      const copy = structuredClone(a);
      queueMicrotask(() => this.ev.fire(e, ...copy));
    });
    this.target = { kind: 'host', server, vsocket };
    this.setConnected(true);
    return this.target;
  }

  /** Chamado pelo App ao trocar de tela. */
  setRoute(route: { page: 'home' } | { page: 'host'; code: string } | { page: 'player'; code: string }) {
    if (route.page === 'host') {
      const t = this.ensureHostTarget();
      const code = normalizeRoomCode(route.code);
      t.server.restore(code);
      t.server.listen(code);
    } else if (route.page === 'player') {
      const code = normalizeRoomCode(route.code);
      if (this.target.kind === 'player' && this.target.code === code) return;
      this.teardownHostSocket();
      this.target = { kind: 'player', code };
      // Silencioso: chamado durante a renderização. As telas leem `connected` ao montar
      // e recebem 'connect' quando o canal WebRTC abrir de fato.
      this.connected = false;
      this.attempts = 0;
      this.connectPlayer();
    } else {
      // Home: mantém o servidor local vivo (o anfitrião pode voltar) mas solta o jogador.
      this.teardownPlayer();
      this.teardownHostSocket();
      this.target = { kind: 'idle' };
      this.setConnected(true);
    }
  }

  private teardownHostSocket() {
    if (this.target.kind === 'host') this.target.server.removeSocket(this.target.vsocket);
  }

  private setConnected(v: boolean) {
    if (this.connected === v) return;
    this.connected = v;
    this.ev.fire(v ? 'connect' : 'disconnect');
  }

  emit(event: string, ...args: unknown[]) {
    const ack = typeof args[args.length - 1] === 'function' ? (args.pop() as Fn) : undefined;
    this.send(event, args, ack ? (r: unknown) => ack(r) : undefined);
    return this;
  }

  /** socket.timeout(ms).emit(evento, ...args, (err, res) => …) */
  timeout(ms: number) {
    return {
      emit: (event: string, ...args: unknown[]) => {
        const cb = args.pop() as (err: Error | null, res?: unknown) => void;
        let done = false;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          cb(new Error('timeout'));
        }, ms);
        this.send(event, args, (r) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          cb(null, r);
        });
      },
    };
  }

  private send(event: string, args: unknown[], ack?: Fn) {
    // Criar sala a partir da Home: liga o servidor local.
    if (event.startsWith('host:') && this.target.kind !== 'host') {
      if (this.target.kind === 'player') {
        ack?.({ ok: false, error: 'Indisponível no modo jogador' });
        return;
      }
      this.ensureHostTarget();
    }
    const t = this.target;
    if (t.kind === 'host') {
      const copy = structuredClone(args);
      queueMicrotask(() =>
        t.vsocket.receive(event, copy, (r: unknown) => {
          // Assim que a sala é criada, publica na rede.
          if (event === 'host:create' && (r as any)?.ok) t.server.listen((r as any).code);
          const rc = structuredClone(r);
          queueMicrotask(() => ack?.(rc));
        }),
      );
      return;
    }
    if (t.kind === 'player' && this.conn?.open) {
      const id = ack ? this.nextId++ : undefined;
      if (ack && id) this.pending.set(id, ack);
      this.conn.send({ t: 'emit', e: event, a: args, id } satisfies Msg);
      return;
    }
    ack?.({ ok: false, error: 'Sem conexão com o anfitrião. Tentando reconectar…' });
  }

  /** Reconexão imediata (tela desbloqueada, voltou a internet…). */
  connect() {
    if (this.target.kind === 'player' && !this.connected) {
      this.attempts = 0;
      this.connectPlayer();
    } else if (this.target.kind === 'host') {
      const s = this.target.server;
      if (s.peer?.disconnected && !s.peer.destroyed) s.peer.reconnect();
    }
  }

  private connectPlayer() {
    if (this.target.kind !== 'player') return;
    const code = this.target.code;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.closeConn();

    const go = () => {
      if (this.target.kind !== 'player' || this.target.code !== code || !this.peer) return;
      const conn = this.peer.connect(PEER_PREFIX + code, { reliable: true, serialization: 'json' });
      this.conn = conn;
      const openTimeout = setTimeout(() => {
        if (!conn.open) this.failPlayer();
      }, 12000);
      conn.on('open', () => {
        clearTimeout(openTimeout);
        if (this.conn !== conn) return;
        this.attempts = 0;
        this.lastPong = Date.now();
        this.pingTimer = setInterval(() => {
          if (Date.now() - this.lastPong > DEAD_MS) return this.failPlayer();
          try {
            conn.send({ t: 'ping' } satisfies Msg);
          } catch {
            this.failPlayer();
          }
        }, PING_MS);
        this.setConnected(true);
      });
      conn.on('data', (raw) => {
        this.lastPong = Date.now();
        const m = raw as Msg;
        if (m.t === 'ack') {
          const cb = this.pending.get(m.id);
          this.pending.delete(m.id);
          cb?.(m.r);
        } else if (m.t === 'ev') this.ev.fire(m.e, ...m.a);
      });
      conn.on('close', () => this.conn === conn && this.failPlayer());
      conn.on('error', () => this.conn === conn && this.failPlayer());
    };

    if (this.peer && !this.peer.destroyed && this.peer.open) go();
    else {
      this.peer?.destroy();
      const peer = new Peer(peerOptions());
      this.peer = peer;
      peer.on('open', go);
      peer.on('error', (err: any) => {
        if (this.peer !== peer) return;
        if (err?.type === 'peer-unavailable') this.failPlayer();
        else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err?.type)) {
          peer.destroy();
          this.peer = null;
          this.failPlayer();
        }
      });
      peer.on('disconnected', () => {
        if (this.peer === peer && !peer.destroyed) peer.reconnect();
      });
    }
  }

  private failPlayer() {
    this.closeConn();
    this.setConnected(false);
    this.lastError = this.attempts >= 2 ? 'Anfitrião não encontrado. Confira o código e se o Bingo está aberto no celular dele.' : '';
    this.ev.fire('p2p:status');
    if (this.target.kind !== 'player' || this.retryTimer) return;
    const delay = Math.min(1000 * 2 ** this.attempts, 8000);
    this.attempts++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connectPlayer();
    }, delay);
  }

  lastError = '';

  private closeConn() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    const conn = this.conn;
    this.conn = null;
    for (const cb of this.pending.values()) cb({ ok: false, error: 'Conexão perdida. Tente de novo.' });
    this.pending.clear();
    try {
      conn?.close();
    } catch {
      /* ok */
    }
  }

  private teardownPlayer() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.closeConn();
    this.peer?.destroy();
    this.peer = null;
  }
}

export const p2p = new P2PSocket();
