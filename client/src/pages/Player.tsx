import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Card,
  type ClaimResult,
  MODE_LABEL,
  cardNumbers,
  cardSignature,
  completedPatterns,
  isValidRoomCode,
  patternLabel,
} from '../../../shared/bingo';
import type { RoomState } from '../../../shared/protocol';
import {
  Ball,
  CardView,
  ConnectionBadge,
  DrawCount,
  Modal,
  NumberBoard,
  Toasts,
  Toggle,
  WakeBadge,
} from '../components';
import { celebrate, useConnected, usePlayerNetError, useToasts, useWakeLock } from '../hooks';
import { type PlayerPrefs, type PlayerSession, call, cx, navigate, socket, store, vibrate } from '../lib';

type JoinRes = { playerId: string; card: Card; nickname: string };

export function Player({ code }: { code: string }) {
  const connected = useConnected();
  const { toasts, push } = useToasts();
  const [session, setSession] = useState<PlayerSession | null>(() => store.getPlayer(code));
  const [card, setCard] = useState<Card | null>(null);
  const [state, setState] = useState<RoomState | null>(null);
  const [fatal, setFatal] = useState('');
  const wake = useWakeLock(!!card);

  const validCode = isValidRoomCode(code);

  // (Re)entra na sala a cada conexão. O playerId persistente garante a mesma cartela.
  useEffect(() => {
    if (!session || !validCode) return;
    const join = async () => {
      const res = await call<JoinRes>('player:join', { code, nickname: session.nickname, playerId: session.playerId });
      if (!res.ok) {
        if (/não encontrada/.test(res.error)) {
          store.setPlayer(code, null);
          setFatal(res.error);
        } else push(res.error, 'error');
        return;
      }
      setCard(res.card);
    };
    const onCard = ({ card }: { card: Card }) => {
      setCard(card);
      push('🔄 Nova partida! Você recebeu uma cartela nova.', 'success', 4500);
      vibrate([60, 40, 60]);
    };
    const onKicked = () => {
      store.setPlayer(code, null);
      setFatal('Você foi removido da sala pelo anfitrião.');
    };
    const onClosed = () => setFatal('A sala foi encerrada.');
    socket.on('connect', join);
    socket.on('room:state', setState);
    socket.on('player:card', onCard);
    socket.on('player:kicked', onKicked);
    socket.on('room:closed', onClosed);
    if (socket.connected) join();
    return () => {
      socket.off('connect', join);
      socket.off('room:state', setState);
      socket.off('player:card', onCard);
      socket.off('player:kicked', onKicked);
      socket.off('room:closed', onClosed);
    };
  }, [session, code, validCode, push]);

  if (!validCode || fatal) {
    return (
      <main className="min-h-dvh grid place-items-center p-6 text-white text-center">
        <div className="max-w-sm flex flex-col gap-4">
          <p className="text-2xl font-bold">{fatal || 'Código de sala inválido.'}</p>
          <button className="rounded-2xl bg-sky-500 font-black text-xl py-4" onClick={() => navigate('')}>
            Voltar ao início
          </button>
        </div>
      </main>
    );
  }

  if (!session) return <JoinForm code={code} onJoined={setSession} />;

  if (!card || !state) return <Joining code={code} connected={connected} />;

  return (
    <Game
      key={cardSignature(card)}
      code={code}
      session={session}
      card={card}
      state={state}
      connected={connected}
      wake={wake}
      toasts={toasts}
      push={push}
      onLeave={() => {
        socket.emit('player:leave');
        store.setPlayer(code, null);
        navigate('');
      }}
    />
  );
}

function JoinForm({ code, onJoined }: { code: string; onJoined: (s: PlayerSession) => void }) {
  const connected = useConnected();
  const netError = usePlayerNetError();
  const [nickname, setNickname] = useState(store.getNickname());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const name = nickname.trim();
    if (!name) return setError('Digite um apelido');
    setBusy(true);
    setError('');
    const res = await call<JoinRes>('player:join', { code, nickname: name });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    const s = { playerId: res.playerId, nickname: res.nickname };
    store.setNickname(res.nickname);
    store.setPlayer(code, s);
    onJoined(s);
  }

  return (
    <main className="min-h-dvh flex flex-col items-center justify-center gap-6 p-6 text-white">
      <div className="absolute top-3 right-3">
        <ConnectionBadge connected={connected} />
      </div>
      <div className="text-center">
        <p className="text-white/60 font-bold uppercase tracking-wider">Sala</p>
        <p className="font-display font-black text-6xl tracking-[0.15em] text-yellow-300">{code}</p>
      </div>
      <form onSubmit={submit} className="w-full max-w-sm flex flex-col gap-3">
        <label htmlFor="nick" className="font-bold text-lg text-center">
          Como quer ser chamado?
        </label>
        <input
          id="nick"
          autoFocus
          value={nickname}
          onChange={(e) => setNickname(e.target.value.slice(0, 20))}
          placeholder="Seu apelido"
          autoComplete="nickname"
          enterKeyHint="go"
          className="w-full rounded-2xl bg-slate-900 border-2 border-white/15 focus:border-sky-400 outline-none text-center text-3xl font-bold py-4 placeholder:text-white/25"
        />
        <button
          type="submit"
          disabled={busy || !connected || !nickname.trim()}
          className="w-full rounded-2xl bg-yellow-400 text-slate-900 font-black text-2xl py-5 active:scale-[0.98] transition disabled:opacity-40"
        >
          {busy ? 'Entrando…' : connected ? 'Pegar minha cartela 🎟️' : 'Procurando a sala…'}
        </button>
        {!connected && netError && <p className="text-center text-amber-300 font-semibold">{netError}</p>}
        {error && (
          <p role="alert" className="text-center text-rose-300 font-semibold">
            {error}
          </p>
        )}
      </form>
    </main>
  );
}

function Game({
  code,
  session,
  card,
  state,
  connected,
  wake,
  toasts,
  push,
  onLeave,
}: {
  code: string;
  session: PlayerSession;
  card: Card;
  state: RoomState;
  connected: boolean;
  wake: ReturnType<typeof useWakeLock>;
  toasts: ReturnType<typeof useToasts>['toasts'];
  push: ReturnType<typeof useToasts>['push'];
  onLeave: () => void;
}) {
  const marksKey = `${code}.${session.playerId}.${cardSignature(card)}`;
  const [manualMarks, setManualMarks] = useState<Set<number>>(() => new Set(store.getMarks(marksKey)));
  const [prefs, setPrefs] = useState<PlayerPrefs>(store.getPrefs());
  const [menu, setMenu] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [won, setWon] = useState<ClaimResult | null>(null);

  const drawn = state.drawn;
  const drawnSet = useMemo(() => new Set(drawn), [drawn]);
  const last = drawn[drawn.length - 1];
  const myWins = state.winners.filter((w) => w.playerId === session.playerId).flatMap((w) => w.patterns);

  const marked = useMemo(
    () => (prefs.autoMark ? new Set(cardNumbers(card).filter((n) => drawnSet.has(n))) : manualMarks),
    [prefs.autoMark, card, drawnSet, manualMarks],
  );

  // O botão "brilha" quando a cartela local já forma um padrão novo.
  const ready = useMemo(() => {
    const covered = new Set([...marked].filter((n) => drawnSet.has(n)));
    return completedPatterns(card, covered, state.mode).some((p) => !myWins.includes(p));
  }, [marked, drawnSet, card, state.mode, myWins]);

  const toggle = useCallback(
    (n: number) => {
      if (prefs.autoMark) {
        push('Marcação automática ligada. Desligue no ⚙️ para marcar à mão.', 'info', 2500);
        return;
      }
      vibrate(12);
      setManualMarks((prev) => {
        const next = new Set(prev);
        if (next.has(n)) next.delete(n);
        else next.add(n);
        store.setMarks(marksKey, [...next]);
        return next;
      });
    },
    [prefs.autoMark, marksKey, push],
  );

  const updatePrefs = (p: Partial<PlayerPrefs>) => {
    const next = { ...prefs, ...p };
    setPrefs(next);
    store.setPrefs(next);
  };

  async function shout() {
    if (claiming) return;
    setClaiming(true);
    vibrate(30);
    const res = await call<{ result: ClaimResult }>('player:claim', {
      marked: prefs.autoMark ? null : [...manualMarks],
    });
    setClaiming(false);
    if (!res.ok) return push(res.error, 'error');
    if (res.result.ok) {
      setWon(res.result);
      celebrate(4000);
      vibrate([100, 50, 100, 50, 300]);
    } else {
      push(res.result.message, 'error', 4500);
      vibrate([40, 40, 40]);
    }
  }

  // Avisos: vitória de outros jogadores e troca de modo.
  const seen = useRef(new Set(state.winners.map((w) => w.id)));
  useEffect(() => {
    for (const w of state.winners) {
      if (seen.current.has(w.id)) continue;
      seen.current.add(w.id);
      if (w.playerId !== session.playerId) {
        push(`🎉 ${w.nickname} fez BINGO! (${w.patterns.map(patternLabel).join(', ')})`, 'success', 5000);
      }
    }
  }, [state.winners, session.playerId, push]);

  const prevMode = useRef(state.mode);
  useEffect(() => {
    if (prevMode.current !== state.mode) push(`Modo de jogo: ${MODE_LABEL[state.mode]}`, 'info', 4000);
    prevMode.current = state.mode;
  }, [state.mode, push]);

  return (
    <main className="min-h-dvh flex flex-col text-white pb-[calc(6.5rem+env(safe-area-inset-bottom))]">
      <Toasts toasts={toasts} />

      {/* Cabeçalho compacto */}
      <header className="sticky top-0 z-30 bg-[#0b1020]/95 backdrop-blur border-b border-white/10 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <div className="flex items-center gap-3 max-w-lg mx-auto">
          <div className="min-w-0 flex-1">
            <p className="font-black text-lg truncate">{session.nickname}</p>
            <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
              <span className="rounded-md bg-yellow-400 text-slate-900 text-xs font-black px-1.5 py-0.5">
                {MODE_LABEL[state.mode]}
              </span>
              <span className="text-xs text-white/50 font-bold">
                Sala {code} · <DrawCount drawn={drawn} />
              </span>
              {!connected && <ConnectionBadge connected={connected} />}
              <WakeBadge status={wake} />
            </div>
          </div>
          {last ? (
            <Ball n={last} size="md" animate className="!w-[4.5rem] !h-[4.5rem] !text-2xl" />
          ) : (
            <div className="w-[4.5rem] h-[4.5rem] rounded-full border-2 border-dashed border-white/25 grid place-items-center text-[0.65rem] text-white/40 text-center font-bold leading-tight">
              Aguarde o sorteio
            </div>
          )}
          <button
            onClick={() => setMenu(true)}
            className="w-11 h-11 rounded-xl bg-white/10 text-2xl grid place-items-center"
            aria-label="Configurações"
          >
            ⚙️
          </button>
        </div>
        {drawn.length > 1 && (
          <div className="flex gap-1.5 max-w-lg mx-auto mt-2 items-center">
            <span className="text-[0.65rem] text-white/40 font-bold uppercase">Antes:</span>
            {drawn
              .slice(-6, -1)
              .reverse()
              .map((n) => (
                <Ball key={n} n={n} size="sm" className="!w-8 !h-8 !text-xs" />
              ))}
          </div>
        )}
      </header>

      {/* Cartela */}
      <section className="flex-1 w-full max-w-[min(32rem,calc((100dvh-16rem)*0.86))] min-w-[17rem] mx-auto px-2 pt-3">
        <CardView
          card={card}
          marked={marked}
          drawn={drawnSet}
          highlightDrawn={prefs.highlightDrawn}
          onToggle={toggle}
        />
        {myWins.length > 0 && (
          <p className="text-center mt-3 text-yellow-300 font-bold">
            🏆 Você já ganhou: {myWins.map(patternLabel).join(', ')}
          </p>
        )}
        <p className="text-center text-white/35 text-sm mt-3">
          {prefs.autoMark ? 'Marcação automática ligada' : 'Toque nos números sorteados para marcar'}
        </p>
      </section>

      {/* Botão BINGO */}
      <div className="fixed bottom-0 inset-x-0 z-30 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 bg-gradient-to-t from-[#0b1020] via-[#0b1020] to-transparent">
        <button
          onClick={shout}
          disabled={claiming}
          className={cx(
            'block w-full max-w-lg mx-auto rounded-3xl font-display font-black text-4xl py-5 transition active:scale-[0.97]',
            ready ? 'bg-yellow-400 text-slate-900 animate-glow' : 'bg-rose-600/90 text-white',
            claiming && 'opacity-70',
          )}
        >
          {claiming ? 'Conferindo…' : 'GRITAR BINGO!'}
        </button>
      </div>

      {menu && (
        <Modal onClose={() => setMenu(false)}>
          <div className="w-full max-w-md rounded-3xl bg-slate-900 border border-white/10 p-5 text-white max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xl font-black">Configurações</h2>
              <button onClick={() => setMenu(false)} className="text-2xl w-10 h-10" aria-label="Fechar">
                ✕
              </button>
            </div>
            <div className="divide-y divide-white/10">
              <Toggle
                label="Marcação automática"
                hint="Marca sozinho os números sorteados"
                checked={prefs.autoMark}
                onChange={(v) => updatePrefs({ autoMark: v })}
              />
              <Toggle
                label="Destacar números já sorteados"
                hint="Contorno amarelo nos sorteados não marcados"
                checked={prefs.highlightDrawn}
                onChange={(v) => updatePrefs({ highlightDrawn: v })}
              />
            </div>
            <h3 className="font-bold mt-4 mb-2 text-white/70">Bolas sorteadas</h3>
            <NumberBoard drawn={drawn} compact />
            <button
              onClick={() => {
                if (confirm('Sair da sala? Você perderá esta cartela.')) onLeave();
              }}
              className="mt-5 w-full rounded-2xl border border-rose-400/50 text-rose-300 font-bold py-3"
            >
              Sair da sala
            </button>
          </div>
        </Modal>
      )}

      {won && (
        <Modal onClose={() => setWon(null)}>
          <div className="w-full max-w-sm rounded-3xl bg-gradient-to-b from-yellow-300 to-amber-500 text-slate-900 p-6 text-center shadow-2xl">
            <p className="font-display font-black text-6xl">BINGO!</p>
            <p className="font-black text-2xl mt-2">{won.patterns.map(patternLabel).join(' + ')}</p>
            <p className="font-semibold mt-1">✅ Validado pelo servidor. Mostre ao anfitrião!</p>
            <button onClick={() => setWon(null)} className="mt-5 w-full rounded-2xl bg-slate-900 text-white font-black text-xl py-3">
              Continuar
            </button>
          </div>
        </Modal>
      )}
    </main>
  );
}

function Joining({ code, connected }: { code: string; connected: boolean }) {
  const netError = usePlayerNetError();
  return (
    <main className="min-h-dvh grid place-items-center text-white/70 text-xl gap-3 content-center p-6 text-center">
      <ConnectionBadge connected={connected} />
      Entrando na sala {code}…
      {!connected && netError && <p className="text-amber-300 text-base font-semibold max-w-sm">{netError}</p>}
    </main>
  );
}
