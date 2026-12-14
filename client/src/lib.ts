import { io, type Socket } from 'socket.io-client';
import { type Letter, letterFor } from '../../shared/bingo';
import type { ClientToServer, ServerToClient } from '../../shared/protocol';
import { p2p } from './p2p';

// ---------- Socket ----------

/**
 * VITE_P2P=1 gera a versão "HTML único": sem servidor, o celular do anfitrião
 * é o servidor e os jogadores conectam nele via WebRTC (ver p2p.ts).
 */
export const IS_P2P = import.meta.env.VITE_P2P === '1';

export const socket = (
  IS_P2P
    ? p2p
    : io({
        transports: ['websocket', 'polling'],
        reconnectionDelay: 500,
        reconnectionDelayMax: 3000,
      })
) as unknown as Socket<ServerToClient, ClientToServer>;

// Ao desbloquear a tela, reconecta na hora em vez de esperar o backoff.
const wake = () => {
  if (document.visibilityState === 'visible' && !socket.connected) socket.connect();
};
document.addEventListener('visibilitychange', wake);
window.addEventListener('online', wake);
window.addEventListener('focus', wake);

type AckRes<T> = ({ ok: true } & T) | { ok: false; error: string };

/** Emite um evento e aguarda a resposta (ack) do servidor. */
export function call<T = object>(event: keyof ClientToServer, ...args: unknown[]): Promise<AckRes<T>> {
  return new Promise((resolve) => {
    if (!socket.connected) {
      resolve({ ok: false, error: 'Sem conexão com o servidor. Tentando reconectar…' });
      return;
    }
    socket
      .timeout(8000)
      .emit(event as any, ...(args as []), (err: Error | null, res: AckRes<T>) => {
        resolve(err ? { ok: false, error: 'O servidor não respondeu. Tente de novo.' } : res);
      });
  });
}

// ---------- Armazenamento local ----------

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* modo privado / cota cheia */
  }
}

export interface HostSession {
  code: string;
  hostToken: string;
}
export interface PlayerSession {
  playerId: string;
  nickname: string;
}
export interface PlayerPrefs {
  autoMark: boolean;
  highlightDrawn: boolean;
}

export const store = {
  getHost: () => read<HostSession | null>('bingo.host', null),
  setHost: (s: HostSession | null) => write('bingo.host', s),
  getPlayer: (code: string) => read<PlayerSession | null>(`bingo.player.${code}`, null),
  setPlayer: (code: string, s: PlayerSession | null) => write(`bingo.player.${code}`, s),
  getNickname: () => read<string>('bingo.nickname', ''),
  setNickname: (n: string) => write('bingo.nickname', n),
  getMarks: (key: string) => read<number[]>(`bingo.marks.${key}`, []),
  setMarks: (key: string, m: number[]) => write(`bingo.marks.${key}`, m),
  getPrefs: () => read<PlayerPrefs>('bingo.prefs', { autoMark: false, highlightDrawn: false }),
  setPrefs: (p: PlayerPrefs) => write('bingo.prefs', p),
  getVoice: () => read<boolean>('bingo.voice', true),
  setVoice: (v: boolean) => write('bingo.voice', v),
};

// ---------- Navegação (sem router: tudo via query string) ----------

export type Route = { page: 'home' } | { page: 'host'; code: string } | { page: 'player'; code: string };

export function parseRoute(): Route {
  const q = new URLSearchParams(location.search);
  const room = q.get('room');
  const host = q.get('host');
  if (host) return { page: 'host', code: host.toUpperCase() };
  if (room) return { page: 'player', code: room.toUpperCase() };
  return { page: 'home' };
}

export function navigate(search: string) {
  history.pushState(null, '', location.pathname + (search ? `?${search}` : ''));
  window.dispatchEvent(new PopStateEvent('popstate'));
}

// ---------- Visual ----------

export const LETTER_STYLE: Record<Letter, { bg: string; text: string; border: string; hex: string }> = {
  B: { bg: 'bg-sky-500', text: 'text-white', border: 'border-sky-400', hex: '#0ea5e9' },
  I: { bg: 'bg-rose-500', text: 'text-white', border: 'border-rose-400', hex: '#f43f5e' },
  N: { bg: 'bg-slate-100', text: 'text-slate-900', border: 'border-slate-200', hex: '#f1f5f9' },
  G: { bg: 'bg-emerald-500', text: 'text-white', border: 'border-emerald-400', hex: '#10b981' },
  O: { bg: 'bg-amber-400', text: 'text-slate-900', border: 'border-amber-300', hex: '#fbbf24' },
};

export const styleFor = (n: number) => LETTER_STYLE[letterFor(n)];

export function vibrate(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* iOS não suporta */
  }
}

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}
