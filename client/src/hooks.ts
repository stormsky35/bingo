import confetti from 'canvas-confetti';
import { useCallback, useEffect, useRef, useState } from 'react';
import { IS_P2P, socket } from './lib';
import { type HostNetStatus, p2p } from './p2p';

/** Estado da conexão em tempo real. */
export function useConnected(): boolean {
  const [connected, setConnected] = useState(socket.connected);
  useEffect(() => {
    const on = () => setConnected(true);
    const off = () => setConnected(false);
    socket.on('connect', on);
    socket.on('disconnect', off);
    return () => {
      socket.off('connect', on);
      socket.off('disconnect', off);
    };
  }, []);
  return connected;
}

export type WakeLockStatus = 'active' | 'unsupported' | 'pending';

/**
 * Screen Wake Lock API: mantém a tela ligada enquanto a página está visível.
 * O navegador solta o lock quando a aba fica oculta; pedimos de novo ao voltar.
 * Requer contexto seguro (HTTPS ou localhost).
 */
export function useWakeLock(enabled = true): WakeLockStatus {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const [status, setStatus] = useState<WakeLockStatus>(supported ? 'pending' : 'unsupported');
  const lockRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    if (!supported || !enabled) return;
    let cancelled = false;

    const request = async () => {
      if (document.visibilityState !== 'visible' || lockRef.current) return;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (cancelled) {
          lock.release();
          return;
        }
        lockRef.current = lock;
        setStatus('active');
        lock.addEventListener('release', () => {
          lockRef.current = null;
          if (!cancelled) setStatus('pending');
        });
      } catch {
        setStatus('pending');
      }
    };

    request();
    const onVisible = () => request();
    document.addEventListener('visibilitychange', onVisible);
    // Alguns navegadores só liberam após interação do usuário.
    document.addEventListener('pointerdown', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('pointerdown', onVisible);
      lockRef.current?.release().catch(() => {});
      lockRef.current = null;
    };
  }, [supported, enabled]);

  return status;
}

/** Leitura em voz alta (Web Speech API) em pt-BR. */
export function useSpeech() {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const voiceRef = useRef<SpeechSynthesisVoice | null>(null);

  useEffect(() => {
    if (!supported) return;
    const pick = () => {
      const voices = speechSynthesis.getVoices();
      voiceRef.current =
        voices.find((v) => v.lang === 'pt-BR') ??
        voices.find((v) => v.lang.toLowerCase().startsWith('pt')) ??
        null;
    };
    pick();
    speechSynthesis.addEventListener('voiceschanged', pick);
    return () => speechSynthesis.removeEventListener('voiceschanged', pick);
  }, [supported]);

  const speak = useCallback(
    (text: string) => {
      if (!supported) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'pt-BR';
      u.rate = 0.9;
      if (voiceRef.current) u.voice = voiceRef.current;
      speechSynthesis.speak(u);
    },
    [supported],
  );

  return { supported, speak };
}

/** Explosão de confete de comemoração. */
export function celebrate(durationMs = 2500) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const end = Date.now() + durationMs;
  const colors = ['#0ea5e9', '#f43f5e', '#f1f5f9', '#10b981', '#fbbf24'];
  confetti({ particleCount: 160, spread: 100, origin: { y: 0.6 }, colors, zIndex: 9999 });
  const frame = () => {
    confetti({ particleCount: 4, angle: 60, spread: 60, origin: { x: 0 }, colors, zIndex: 9999 });
    confetti({ particleCount: 4, angle: 120, spread: 60, origin: { x: 1 }, colors, zIndex: 9999 });
    if (Date.now() < end) requestAnimationFrame(frame);
  };
  frame();
}

export interface ToastMsg {
  id: number;
  text: string;
  tone: 'info' | 'error' | 'success';
}

/** Fila simples de avisos temporários. */
export function useToasts() {
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const push = useCallback((text: string, tone: ToastMsg['tone'] = 'info', ms = 3500) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
  }, []);
  return { toasts, push };
}

/** Modo P2P (anfitrião): os jogadores conseguem encontrar esta sala? */
export function useHostNet(): { status: HostNetStatus; detail: string } | null {
  const [st, setSt] = useState(() =>
    IS_P2P ? { status: p2p.hostServer().status, detail: p2p.hostServer().statusDetail } : null,
  );
  useEffect(() => {
    if (!IS_P2P) return;
    const ev = p2p.hostServer().statusEvents;
    const f = (status: HostNetStatus, detail: string) => setSt({ status, detail });
    ev.on('change', f);
    return () => void ev.off('change', f);
  }, []);
  return st;
}

/** Modo P2P (jogador): mensagem quando o anfitrião não é encontrado. */
export function usePlayerNetError(): string {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!IS_P2P) return;
    const f = () => setMsg(p2p.connected ? '' : p2p.lastError);
    socket.on('connect', f);
    p2p.on('p2p:status', f);
    return () => {
      socket.off('connect', f);
      p2p.off('p2p:status', f);
    };
  }, []);
  return msg;
}
