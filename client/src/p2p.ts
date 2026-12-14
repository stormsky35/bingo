/**
 * Transporte da versão "HTML único" (sem servidor próprio).
 *
 * - O celular do ANFITRIÃO é o servidor: roda o mesmo createRoomService do
 *   Node, guarda a sala no localStorage e responde aos jogadores.
 * - As mensagens viajam por servidores MQTT públicos via WebSocket seguro
 *   (WSS): funciona em qualquer rede que abra sites (4G/5G, Wi‑Fi com
 *   isolamento...), sem depender de conexão direta entre aparelhos.
 * - Usa vários servidores MQTT ao mesmo tempo: se um cair, segue pelos outros.
 * - Tudo é criptografado (AES‑GCM) com chave derivada do código da sala, e o
 *   nome do canal é um hash: quem não sabe o código não lê nem injeta nada.
 *
 * Expõe um objeto com a mesma cara do cliente socket.io usado pelas telas.
 */
import { normalizeRoomCode } from '../../shared/bingo';
import type { RoomSnapshot } from '../../shared/rooms';
import { type Hub, type HubSocket, type SocketData, createRoomService } from '../../shared/service';
import { MiniMqtt, randomHex } from './mqtt';

const PING_MS = 4000;
const DEAD_MS = 15000;
const HELLO_MS = 1500;
const NOT_FOUND_MS = 12000;

const DEFAULT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

function brokers(): string[] {
  // Permite trocar os servidores (testes ou servidor próprio):
  // localStorage.setItem('bingo.brokers', '["wss://meu-broker:8084/mqtt"]')
  try {
    const custom = JSON.parse(localStorage.getItem('bingo.brokers') ?? 'null');
    if (Array.isArray(custom) && custom.length) return custom;
  } catch {
    /* ignora */
  }
  return DEFAULT_BROKERS;
}

type Fn = (...args: any[]) => void;

/** Jogador → anfitrião (canal ".../h"). `c` identifica a aba do jogador. */
type ToHost =
  | { c: string; t: 'hello' }
  | { c: string; t: 'emit'; e: string; a: unknown[]; id?: number }
  | { c: string; t: 'ping' }
  | { c: string; t: 'bye' };

/** Anfitrião → jogador (canal ".../p/<c>"). */
type ToPlayer =
  | { t: 'welcome' }
  | { t: 'ev'; e: string; a: unknown[] }
  | { t: 'ack'; id: number; r: unknown }
  | { t: 'pong' }
  | { t: 'reset' };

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

// ---------------------------------------------------------------------------
// Canal criptografado da sala
// ---------------------------------------------------------------------------

const te = new TextEncoder();
const td = new TextDecoder();

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Conexões com vários brokers + criptografia + ordem garantida das mensagens.
 * Cada mensagem recebida informa de qual broker veio, para responder pelo mesmo.
 */
class RoomChannel {
  readonly links: MiniMqtt[];
  private key: Promise<CryptoKey | null>;
  readonly base: Promise<string>;
  private queue: Promise<void> = Promise.resolve();
  onMessage: (topic: string, data: any, link: MiniMqtt) => void = () => {};
  onState: () => void = () => {};

  constructor(code: string) {
    const secure = typeof crypto !== 'undefined' && !!crypto.subtle;
    this.base = secure
      ? sha256(`bingo75-topic:${code}`).then((h) => `bingo75/v1/${hex(h).slice(0, 32)}`)
      : Promise.resolve(`bingo75/v1/plain-${code}`);
    this.key = secure
      ? sha256(`bingo75-key:${code}`).then((raw) =>
          crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']),
        )
      : Promise.resolve(null);
    this.links = brokers().map((url) => {
      const m = new MiniMqtt(url);
      m.onState = () => this.onState();
      m.onMessage = (topic, payload) => {
        // Fila: decifrar é assíncrono, mas a ordem das mensagens importa.
        this.queue = this.queue.then(async () => {
          const data = await this.decode(payload);
          if (data !== undefined) this.onMessage(topic, data, m);
        });
      };
      return m;
    });
  }

  get up(): number {
    return this.links.filter((l) => l.connected).length;
  }

  start(subscribeTo: string[]) {
    this.base.then((b) => {
      for (const l of this.links) {
        subscribeTo.forEach((t) => l.subscribe(`${b}/${t}`));
        l.start();
      }
    });
  }

  kick() {
    this.links.forEach((l) => l.kick());
  }

  close() {
    this.links.forEach((l) => l.close());
  }

  async send(link: MiniMqtt | 'all', topic: string, data: unknown) {
    const [b, payload] = await Promise.all([this.base, this.encode(data)]);
    const targets = link === 'all' ? this.links : [link];
    for (const l of targets) l.publish(`${b}/${topic}`, payload);
  }

  private async encode(data: unknown): Promise<Uint8Array> {
    const plain = te.encode(JSON.stringify(data));
    const key = await this.key;
    if (!key) return plain;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    return out;
  }

  private async decode(payload: Uint8Array<ArrayBuffer>): Promise<unknown> {
    try {
      const key = await this.key;
      if (!key) return JSON.parse(td.decode(payload));
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: payload.slice(0, 12) },
        key,
        payload.slice(12),
      );
      return JSON.parse(td.decode(plain));
    } catch {
      return undefined; // lixo ou chave errada: ignora
    }
  }
}

// ---------------------------------------------------------------------------
// Lado do ANFITRIÃO: servidor dentro do navegador
// ---------------------------------------------------------------------------

/** Socket "virtual" do lado do servidor (um por jogador conectado). */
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

interface RemoteClient {
  socket: VSocket;
  link: MiniMqtt;
  lastSeen: number;
}

class LocalServer {
  readonly sockets = new Set<VSocket>();
  readonly service;
  code: string | null = null;
  status: HostNetStatus = 'starting';
  statusDetail = '';
  readonly statusEvents = new Emitter();
  private channel: RoomChannel | null = null;
  private clients = new Map<string, RemoteClient>();
  private watchdog: ReturnType<typeof setInterval> | null = null;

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
    if (this.status === s && this.statusDetail === detail) return;
    this.status = s;
    this.statusDetail = detail;
    this.statusEvents.fire('change', s, detail);
  }

  private updateStatus() {
    const up = this.channel?.up ?? 0;
    if (up > 0) this.setStatus('online');
    else this.setStatus('offline', 'Sem conexão com a internet. Tentando de novo…');
  }

  kick() {
    this.channel?.kick();
  }

  /** Abre a sala na rede (canal derivado do código). */
  listen(code: string) {
    if (this.code === code && this.channel) return;
    this.channel?.close();
    this.clients.forEach((c) => this.removeSocket(c.socket));
    this.clients.clear();
    this.code = code;
    this.setStatus('starting', 'Abrindo sala…');

    const ch = new RoomChannel(code);
    this.channel = ch;
    ch.onState = () => this.updateStatus();
    ch.onMessage = (_topic, msg: ToHost, link) => this.onPlayerMessage(msg, link);
    ch.start(['h']);

    if (this.watchdog) clearInterval(this.watchdog);
    // Celular bloqueado não avisa que saiu: detectamos pela falta de ping.
    this.watchdog = setInterval(() => {
      const now = Date.now();
      for (const [c, rec] of this.clients) {
        if (now - rec.lastSeen > DEAD_MS) {
          this.clients.delete(c);
          this.removeSocket(rec.socket);
        }
      }
    }, PING_MS);
  }

  private reply(c: string, msg: ToPlayer) {
    const rec = this.clients.get(c);
    const ch = this.channel;
    if (!ch) return;
    ch.send(rec?.link ?? 'all', `p/${c}`, msg);
  }

  private onPlayerMessage(msg: ToHost, link: MiniMqtt) {
    if (!msg || typeof msg !== 'object' || typeof msg.c !== 'string' || msg.c.length > 64) return;
    const c = msg.c;
    let rec = this.clients.get(c);

    if (msg.t === 'hello') {
      if (!rec) {
        const socket = this.addSocket((e, a) => this.reply(c, { t: 'ev', e, a }));
        rec = { socket, link, lastSeen: Date.now() };
        this.clients.set(c, rec);
      }
      rec.link = link;
      rec.lastSeen = Date.now();
      this.reply(c, { t: 'welcome' });
      return;
    }
    if (!rec) {
      // Anfitrião recarregou ou removeu por inatividade: o jogador refaz o "hello".
      if (msg.t !== 'bye') this.channel?.send(link, `p/${c}`, { t: 'reset' } satisfies ToPlayer);
      return;
    }
    rec.link = link;
    rec.lastSeen = Date.now();

    if (msg.t === 'ping') this.reply(c, { t: 'pong' });
    else if (msg.t === 'bye') {
      this.clients.delete(c);
      this.removeSocket(rec.socket);
    } else if (msg.t === 'emit' && typeof msg.e === 'string' && Array.isArray(msg.a)) {
      // Jogadores remotos só podem usar eventos de jogador.
      if (!msg.e.startsWith('player:')) {
        if (msg.id != null) this.reply(c, { t: 'ack', id: msg.id, r: { ok: false, error: 'Não permitido' } });
        return;
      }
      const id = msg.id;
      rec.socket.receive(msg.e, msg.a, id != null ? (r: unknown) => this.reply(c, { t: 'ack', id, r }) : undefined);
    }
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
  lastError = '';
  private ev = new Emitter();
  private target: Target = { kind: 'idle' };
  private server: LocalServer | null = null;

  // estado do jogador
  private channel: RoomChannel | null = null;
  private clientId = randomHex(12);
  private link: MiniMqtt | null = null;
  private nextId = 1;
  private pending = new Map<number, Fn>();
  private loop: ReturnType<typeof setInterval> | null = null;
  private lastPong = 0;
  private searchingSince = 0;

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
      this.teardownPlayer();
      this.target = { kind: 'player', code };
      // Silencioso: chamado durante a renderização. As telas leem `connected` ao montar
      // e recebem 'connect' quando o anfitrião responder.
      this.connected = false;
      this.startPlayer(code);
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
    this.send(event, args, ack);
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
          // Assim que a sala é criada, abre o canal na rede.
          if (event === 'host:create' && (r as any)?.ok) t.server.listen((r as any).code);
          const rc = structuredClone(r);
          queueMicrotask(() => ack?.(rc));
        }),
      );
      return;
    }
    if (t.kind === 'player' && this.connected && this.channel && this.link) {
      const id = ack ? this.nextId++ : undefined;
      if (ack && id) this.pending.set(id, ack);
      this.channel.send(this.link, 'h', { c: this.clientId, t: 'emit', e: event, a: args, id } satisfies ToHost);
      return;
    }
    ack?.({ ok: false, error: 'Sem conexão com o anfitrião. Tentando reconectar…' });
  }

  /** Reconexão imediata (tela desbloqueada, voltou a internet…). */
  connect() {
    if (this.target.kind === 'player') {
      this.channel?.kick();
      if (!this.connected) this.sayHello();
    } else if (this.target.kind === 'host') {
      this.target.server.kick();
    }
  }

  private startPlayer(code: string) {
    const ch = new RoomChannel(code);
    this.channel = ch;
    this.searchingSince = Date.now();
    this.lastError = '';
    ch.onState = () => {
      // Perdeu o broker pelo qual falava com o anfitrião: procura de novo.
      if (this.link && !this.link.connected) this.lostHost();
      else if (!this.connected) this.sayHello();
      this.updateError();
    };
    ch.onMessage = (_topic, msg: ToPlayer, link) => this.onHostMessage(msg, link);
    ch.start([`p/${this.clientId}`]);

    this.loop = setInterval(() => {
      if (this.connected) {
        if (Date.now() - this.lastPong > DEAD_MS) return this.lostHost();
        if (this.link) ch.send(this.link, 'h', { c: this.clientId, t: 'ping' } satisfies ToHost);
      } else {
        this.sayHello();
        this.updateError();
      }
    }, HELLO_MS);
  }

  /** Enquanto não conectado, chama o anfitrião por todos os brokers. */
  private sayHello() {
    if (this.connected || !this.channel) return;
    this.channel.send('all', 'h', { c: this.clientId, t: 'hello' } satisfies ToHost);
  }

  private updateError() {
    if (this.connected) return;
    const ch = this.channel;
    const waited = Date.now() - this.searchingSince;
    let msg = '';
    if (ch && ch.up === 0 && waited > NOT_FOUND_MS / 2) {
      msg = 'Sem conexão com a internet. Confira o Wi‑Fi ou os dados móveis.';
    } else if (waited > NOT_FOUND_MS) {
      msg = 'Anfitrião não encontrado. Confira o código e se o Bingo está aberto (e com a tela ligada) no celular do anfitrião.';
    }
    if (msg !== this.lastError) {
      this.lastError = msg;
      this.ev.fire('p2p:status');
    }
  }

  private onHostMessage(msg: ToPlayer, link: MiniMqtt) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'welcome') {
      this.link = link;
      this.lastPong = Date.now();
      this.lastError = '';
      this.setConnected(true);
      this.ev.fire('p2p:status');
      return;
    }
    if (msg.t === 'reset') {
      if (this.connected) this.lostHost();
      else this.sayHello();
      return;
    }
    if (!this.connected) return;
    this.lastPong = Date.now();
    if (msg.t === 'ack') {
      const cb = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      cb?.(msg.r);
    } else if (msg.t === 'ev') this.ev.fire(msg.e, ...msg.a);
  }

  private lostHost() {
    this.link = null;
    for (const cb of this.pending.values()) cb({ ok: false, error: 'Conexão perdida. Tente de novo.' });
    this.pending.clear();
    if (this.connected) this.searchingSince = Date.now();
    this.setConnected(false);
    this.sayHello();
  }

  private teardownPlayer() {
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
    if (this.channel && this.link && this.connected) {
      this.channel.send(this.link, 'h', { c: this.clientId, t: 'bye' } satisfies ToHost);
    }
    const ch = this.channel;
    this.channel = null;
    this.link = null;
    for (const cb of this.pending.values()) cb({ ok: false, error: 'Conexão encerrada.' });
    this.pending.clear();
    // Dá tempo do "bye" sair antes de fechar.
    if (ch) setTimeout(() => ch.close(), 300);
  }
}

export const p2p = new P2PSocket();
