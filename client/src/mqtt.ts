/**
 * Cliente MQTT 3.1.1 mínimo sobre WebSocket (QoS 0), usado como "correio" entre
 * os celulares na versão HTML única. Funciona em qualquer rede que abra sites
 * HTTPS (atravessa NAT de operadora, Wi‑Fi com isolamento etc.).
 */

const enc = new TextEncoder();

function encodeLength(n: number): number[] {
  const out: number[] = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return out;
}

function str(s: string): number[] {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 0xff, ...b];
}

function packet(header: number, body: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  const len = encodeLength(body.length);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = header;
  out.set(len, 1);
  out.set(body as ArrayLike<number>, 1 + len.length);
  return out;
}

export function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class MiniMqtt {
  connected = false;
  onMessage: (topic: string, payload: Uint8Array<ArrayBuffer>) => void = () => {};
  onState: (up: boolean) => void = () => {};

  private ws: WebSocket | null = null;
  private buf = new Uint8Array(0);
  private subs = new Set<string>();
  private nextPacketId = 1;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private connackTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRx = 0;
  private attempts = 0;
  private closed = false;

  constructor(readonly url: string) {}

  start() {
    this.closed = false;
    this.open();
  }

  /** Reconecta já (ex.: a tela foi desbloqueada). */
  kick() {
    if (this.closed || this.connected) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempts = 0;
    this.open();
  }

  close() {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    try {
      if (this.connected) this.ws?.send(new Uint8Array([0xe0, 0x00]));
    } catch {
      /* ok */
    }
    this.teardown();
  }

  subscribe(topic: string) {
    this.subs.add(topic);
    if (this.connected) this.sendSubscribe(topic);
  }

  publish(topic: string, payload: Uint8Array): boolean {
    if (!this.connected || !this.ws) return false;
    try {
      const t = str(topic);
      const body = new Uint8Array(t.length + payload.length);
      body.set(t, 0);
      body.set(payload, t.length);
      this.ws.send(packet(0x30, body));
      return true;
    } catch {
      return false;
    }
  }

  private open() {
    this.teardown();
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url, 'mqtt');
    } catch {
      this.scheduleRetry();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.buf = new Uint8Array(0);
    ws.onopen = () => {
      const clientId = `b75${randomHex(9)}`;
      // CONNECT: "MQTT", nível 4, clean session, keepalive 30 s
      ws.send(packet(0x10, [...str('MQTT'), 4, 0x02, 0, 30, ...str(clientId)]));
      this.connackTimer = setTimeout(() => ws.close(), 8000);
    };
    ws.onmessage = (e) => this.receive(new Uint8Array(e.data as ArrayBuffer));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.teardown();
      this.scheduleRetry();
    };
    ws.onerror = () => ws.close();
  }

  private teardown() {
    const wasUp = this.connected;
    this.connected = false;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.connackTimer) clearTimeout(this.connackTimer);
    this.pingTimer = null;
    this.connackTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = ws.onmessage = ws.onerror = ws.onopen = null;
      try {
        ws.close();
      } catch {
        /* ok */
      }
    }
    if (wasUp) this.onState(false);
  }

  private scheduleRetry() {
    if (this.closed || this.retryTimer) return;
    const delay = Math.min(1000 * 2 ** this.attempts, 10000);
    this.attempts++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }

  private sendSubscribe(topic: string) {
    const id = this.nextPacketId++ & 0xffff || 1;
    this.ws?.send(packet(0x82, [id >> 8, id & 0xff, ...str(topic), 0]));
  }

  private receive(chunk: Uint8Array) {
    this.lastRx = Date.now();
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.length);
    this.buf = merged;

    for (;;) {
      if (this.buf.length < 2) return;
      let len = 0;
      let mult = 1;
      let i = 1;
      for (;;) {
        if (i >= this.buf.length) return; // comprimento incompleto
        const b = this.buf[i++];
        len += (b & 0x7f) * mult;
        mult *= 128;
        if (!(b & 0x80)) break;
        if (i > 4) return this.ws?.close();
      }
      if (this.buf.length < i + len) return; // pacote incompleto
      const type = this.buf[0] >> 4;
      const body = this.buf.subarray(i, i + len);
      this.handle(type, this.buf[0], body);
      this.buf = this.buf.slice(i + len);
    }
  }

  private handle(type: number, first: number, body: Uint8Array) {
    if (type === 2) {
      // CONNACK
      if (this.connackTimer) clearTimeout(this.connackTimer);
      this.connackTimer = null;
      if (body[1] !== 0) return this.ws?.close();
      this.connected = true;
      this.attempts = 0;
      this.subs.forEach((t) => this.sendSubscribe(t));
      this.pingTimer = setInterval(() => {
        if (Date.now() - this.lastRx > 45000) return this.ws?.close();
        try {
          this.ws?.send(new Uint8Array([0xc0, 0x00]));
        } catch {
          this.ws?.close();
        }
      }, 15000);
      this.onState(true);
    } else if (type === 3) {
      // PUBLISH
      const qos = (first >> 1) & 0x03;
      const tlen = (body[0] << 8) | body[1];
      const topic = new TextDecoder().decode(body.subarray(2, 2 + tlen));
      const start = 2 + tlen + (qos > 0 ? 2 : 0);
      this.onMessage(topic, body.slice(start));
    }
    // SUBACK (9) e PINGRESP (13) não precisam de tratamento.
  }
}
