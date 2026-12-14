import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type GameMode,
  GAME_MODES,
  TOTAL_BALLS,
  ballLabel,
  cardNumbers,
  patternCells,
  patternLabel,
  speechText,
} from '../../../shared/bingo';
import { AUTO_INTERVALS, type RoomState, type Winner } from '../../../shared/protocol';
import {
  Ball,
  CardView,
  ConnectionBadge,
  DrawCount,
  Modal,
  NumberBoard,
  Toasts,
  WakeBadge,
} from '../components';
import { celebrate, useConnected, useHostNet, useSpeech, useToasts, useWakeLock } from '../hooks';
import { IS_P2P, call, cx, navigate, socket, store } from '../lib';

const MODE_SHORT: Record<GameMode, string> = {
  column: '↕ Coluna',
  row: '↔ Linha',
  line: '✚ Linha ou Coluna',
  full: '▦ Cartela Cheia',
};

/** URL de entrada para os jogadores. Troca "localhost" pelo IP da rede local. */
function useJoinUrl(code: string) {
  const [base, setBase] = useState(location.origin + location.pathname);
  useEffect(() => {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    if (!local || IS_P2P) return;
    fetch('/api/info')
      .then((r) => r.json())
      .then((info: { lanIps: string[] }) => {
        const ip = info.lanIps?.[0];
        if (ip) setBase(`${location.protocol}//${ip}${location.port ? `:${location.port}` : ''}${location.pathname}`);
      })
      .catch(() => {});
  }, []);
  return `${base}?room=${code}`;
}

export function Host({ code }: { code: string }) {
  const connected = useConnected();
  const wake = useWakeLock();
  const { speak, supported: speechOk } = useSpeech();
  const { toasts, push } = useToasts();
  const [state, setState] = useState<RoomState | null>(null);
  const [fatal, setFatal] = useState('');
  const [voice, setVoice] = useState(store.getVoice());
  const [showQr, setShowQr] = useState(false);
  const [busy, setBusy] = useState(false);
  const joinUrl = useJoinUrl(code);
  const net = useHostNet();
  const session = store.getHost();

  // Entra/reentra como anfitrião a cada (re)conexão.
  useEffect(() => {
    if (!session || session.code !== code) {
      setFatal('Este aparelho não é o anfitrião desta sala.');
      return;
    }
    const resume = async () => {
      const res = await call('host:resume', { code, hostToken: session.hostToken });
      if (!res.ok) setFatal(res.error);
    };
    const onFalse = ({ nickname }: { nickname: string }) => push(`🙈 ${nickname} gritou BINGO… mas não era!`, 'info');
    const onClosed = () => setFatal('A sala foi encerrada por inatividade.');
    socket.on('connect', resume);
    socket.on('room:state', setState);
    socket.on('room:falseClaim', onFalse);
    socket.on('room:closed', onClosed);
    if (socket.connected) resume();
    return () => {
      socket.off('connect', resume);
      socket.off('room:state', setState);
      socket.off('room:falseClaim', onFalse);
      socket.off('room:closed', onClosed);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const drawn = state?.drawn ?? [];
  const last = drawn[drawn.length - 1];
  const pending = useMemo(() => (state?.winners ?? []).filter((w) => !w.acknowledged), [state?.winners]);

  // Leitura em voz alta da nova bola (não lê o histórico ao recarregar).
  const prevCount = useRef<number | null>(null);
  useEffect(() => {
    if (!state) return;
    const prev = prevCount.current;
    prevCount.current = drawn.length;
    if (prev !== null && drawn.length > prev && voice && last) speak(speechText(last));
  }, [drawn.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Comemoração quando surgem vencedores novos.
  const seenWinners = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!state) return;
    const ids = state.winners.map((w) => w.id);
    if (seenWinners.current === null) {
      seenWinners.current = new Set(ids);
      return;
    }
    const fresh = state.winners.filter((w) => !seenWinners.current!.has(w.id));
    ids.forEach((id) => seenWinners.current!.add(id));
    if (fresh.length > 0) {
      celebrate(3500);
      if (voice) setTimeout(() => speak(`Bingo! ${fresh.map((w) => w.nickname).join(' e ')}!`), 600);
    }
  }, [state?.winners]); // eslint-disable-line react-hooks/exhaustive-deps

  const draw = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    const res = await call('host:draw');
    setBusy(false);
    if (!res.ok) push(res.error, 'error');
  }, [busy, push]);

  // Atalho de teclado (espaço/Enter) para quem usa teclado/controle remoto.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.code === 'Space' || e.key === 'Enter') && pending.length === 0 && (e.target as HTMLElement).tagName !== 'BUTTON') {
        e.preventDefault();
        draw();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draw, pending.length]);

  const setMode = (mode: GameMode) => call('host:setMode', { mode });
  const setAuto = (enabled: boolean, intervalMs = state?.auto.intervalMs ?? 5000) =>
    call('host:auto', { enabled, intervalMs });
  const restart = async () => {
    if (!confirm('Reiniciar a partida? Todos recebem cartelas novas e o sorteio é zerado.')) return;
    await call('host:restart');
  };
  const toggleVoice = () => {
    const v = !voice;
    setVoice(v);
    store.setVoice(v);
    if (v) speak('Voz ativada');
  };
  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };
  const kick = (id: string, name: string) => {
    if (confirm(`Remover ${name} da sala?`)) call('host:kick', { playerId: id });
  };

  if (fatal) {
    return (
      <main className="min-h-dvh grid place-items-center p-6 text-white text-center">
        <div className="max-w-md flex flex-col gap-4">
          <p className="text-2xl font-bold">{fatal}</p>
          <p className="text-white/60">
            {IS_P2P
              ? 'A sala fica salva só no aparelho que a criou. Crie uma nova sala.'
              : 'Se o servidor foi reiniciado, as salas em memória se perdem. Crie uma nova.'}
          </p>
          <button
            className="rounded-2xl bg-yellow-400 text-slate-900 font-black text-xl py-4"
            onClick={() => {
              store.setHost(null);
              navigate('');
            }}
          >
            Voltar ao início
          </button>
        </div>
      </main>
    );
  }

  if (!state) {
    return (
      <main className="min-h-dvh grid place-items-center text-white/70 text-xl">
        <ConnectionBadge connected={connected} />
        Carregando sala {code}…
      </main>
    );
  }

  const lobby = drawn.length === 0;
  const qrBig = lobby || showQr;
  const online = state.players.filter((p) => p.online).length;
  const finished = drawn.length >= TOTAL_BALLS;

  return (
    <main className="min-h-dvh flex flex-col gap-[1.6vmin] p-[1.6vmin] text-white select-none">
      <Toasts toasts={toasts} />

      {/* Barra superior */}
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="font-display font-black text-[min(4.5vmin,2rem)] tracking-wide mr-2">
          <span className="text-sky-400">B</span>
          <span className="text-rose-400">I</span>
          <span className="text-slate-100">N</span>
          <span className="text-emerald-400">G</span>
          <span className="text-amber-300">O</span>
        </h1>
        <div className="flex items-center rounded-xl bg-white/10 p-1" role="radiogroup" aria-label="Modo de jogo">
          <span className="px-2 font-bold text-white/60 text-[min(2.6vmin,1.1rem)]">Modo:</span>
          {GAME_MODES.map((m) => (
            <button
              key={m}
              role="radio"
              aria-checked={state.mode === m}
              onClick={() => setMode(m)}
              className={cx(
                'rounded-lg px-3 py-1.5 font-bold text-[min(2.6vmin,1.1rem)] transition',
                state.mode === m ? 'bg-yellow-400 text-slate-900' : 'text-white/70',
              )}
            >
              {MODE_SHORT[m]}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        <WakeBadge status={wake} />
        {net ? (
          <span
            title={net.detail}
            className={cx(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold',
              net.status === 'online' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/20 text-amber-200 animate-pulse',
            )}
          >
            <span className={cx('w-2 h-2 rounded-full', net.status === 'online' ? 'bg-emerald-400' : 'bg-amber-300')} />
            {net.status === 'online' ? 'Sala aberta' : net.detail || 'Abrindo sala…'}
          </span>
        ) : (
          <ConnectionBadge connected={connected} />
        )}
        {speechOk && (
          <button onClick={toggleVoice} className="rounded-lg bg-white/10 px-2.5 py-1.5 text-xs sm:text-sm font-bold" aria-pressed={voice}>
            {voice ? '🔊 Voz' : '🔇 Voz'}
          </button>
        )}
        {!lobby && (
          <button onClick={() => setShowQr(!showQr)} className="rounded-lg bg-white/10 px-2.5 py-1.5 text-xs sm:text-sm font-bold">
            {showQr ? 'QR menor' : 'QR maior'}
          </button>
        )}
        <button onClick={fullscreen} className="rounded-lg bg-white/10 px-2.5 py-1.5 text-xs sm:text-sm font-bold" title="Tela cheia">
          ⛶
        </button>
        <button onClick={restart} className="rounded-lg bg-white/10 px-2.5 py-1.5 text-xs sm:text-sm font-bold">
          ↻ Reiniciar
        </button>
      </header>

      {/* Área principal */}
      <section className="grid gap-[1.6vmin] grid-cols-1 landscape:grid-cols-[auto_minmax(0,1fr)_auto] items-stretch">
        {/* Bola atual */}
        <div className="flex flex-col items-center justify-center gap-2 rounded-3xl bg-white/[0.04] p-[2vmin]">
          {last ? (
            <Ball n={last} size="xl" animate />
          ) : (
            <div className="w-[min(38vmin,22rem)] h-[min(38vmin,22rem)] rounded-full border-4 border-dashed border-white/20 grid place-items-center text-white/40 text-[min(4vmin,1.6rem)] font-bold text-center p-6">
              {state.players.length === 0 ? 'Aguardando jogadores…' : 'Pronto para começar!'}
            </div>
          )}
          <p className="text-white/60 font-bold text-[min(3vmin,1.25rem)]">
            Bolas: <DrawCount drawn={drawn} />
          </p>
        </div>

        {/* Controles + últimas bolas */}
        <div className="flex flex-col gap-[1.6vmin] justify-center min-w-0">
          <div className="order-2 landscape:order-none">
            <p className="text-white/50 font-bold uppercase tracking-wider text-[min(2.4vmin,0.9rem)] mb-1">
              Últimas bolas
            </p>
            <div className="flex gap-[1.2vmin] items-center min-h-[min(13vmin,6rem)]">
              {drawn
                .slice(-6, -1)
                .reverse()
                .map((n, i) => (
                  <Ball
                    key={n}
                    n={n}
                    size="lg"
                    className={cx('!w-[min(12vmin,6rem)] !h-[min(12vmin,6rem)] !text-[min(4vmin,1.9rem)]', i > 2 && 'opacity-60')}
                  />
                ))}
              {drawn.length <= 1 && <span className="text-white/30">—</span>}
            </div>
          </div>

          <button
            onClick={draw}
            data-testid="draw"
            disabled={busy || finished || !connected}
            className="w-full rounded-3xl bg-yellow-400 text-slate-900 font-black text-[min(6vmin,2.6rem)] py-[3vmin] shadow-2xl active:scale-[0.98] transition disabled:opacity-40"
          >
            {finished ? 'Todas as bolas saíram' : '🎱 Sortear Próximo Número'}
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setAuto(!state.auto.enabled)}
              disabled={finished}
              className={cx(
                'rounded-xl px-4 py-2.5 font-black text-[min(3vmin,1.15rem)] transition disabled:opacity-40',
                state.auto.enabled ? 'bg-rose-500' : 'bg-emerald-500',
              )}
            >
              {state.auto.enabled ? '⏸ Pausar automático' : '▶ Sorteio automático'}
            </button>
            <div className="flex rounded-xl bg-white/10 p-1">
              {AUTO_INTERVALS.map((ms) => (
                <button
                  key={ms}
                  onClick={() => setAuto(state.auto.enabled, ms)}
                  className={cx(
                    'rounded-lg px-2.5 py-1.5 font-bold text-sm tabular-nums',
                    state.auto.intervalMs === ms ? 'bg-white text-slate-900' : 'text-white/70',
                  )}
                >
                  {ms / 1000}s
                </button>
              ))}
            </div>
          </div>
          {state.auto.enabled && (
            <div className="h-2 rounded-full bg-white/10 overflow-hidden" aria-hidden>
              <div
                key={drawn.length}
                className="h-full bg-emerald-400 origin-left"
                style={{ animation: `auto-progress ${state.auto.intervalMs}ms linear both` }}
              />
              <style>{`@keyframes auto-progress { from { transform: scaleX(0) } to { transform: scaleX(1) } }`}</style>
            </div>
          )}
        </div>

        {/* QR + jogadores */}
        <aside
          className={cx(
            'rounded-3xl bg-white/[0.04] p-[2vmin] flex flex-col items-center gap-[1.2vmin]',
            qrBig ? 'landscape:w-[min(40vmin,24rem)]' : 'landscape:w-[min(28vmin,16rem)]',
          )}
        >
          <div className="bg-white p-[1.4vmin] rounded-2xl">
            <QRCodeSVG
              value={joinUrl}
              size={512}
              level="M"
              className={cx('h-auto', qrBig ? 'w-[min(32vmin,18rem)]' : 'w-[min(18vmin,10rem)]')}
            />
          </div>
          <div className="text-center leading-tight">
            <p className="text-white/50 font-bold text-[min(2.4vmin,0.9rem)] uppercase tracking-wider">Código da sala</p>
            <p
              className={cx(
                'font-display font-black tracking-[0.15em] text-yellow-300',
                qrBig ? 'text-[min(8vmin,3.5rem)]' : 'text-[min(5vmin,2.2rem)]',
              )}
            >
              {state.code}
            </p>
            {qrBig && <p className="text-white/40 text-xs break-all mt-1">{joinUrl.replace(/^https?:\/\//, '')}</p>}
          </div>
          <div className="w-full">
            <p className="font-bold text-[min(2.8vmin,1.1rem)] text-center mb-1">
              👥 {state.players.length} jogador{state.players.length === 1 ? '' : 'es'}
              {state.players.length > 0 && online < state.players.length && (
                <span className="text-white/40 font-normal"> ({online} online)</span>
              )}
            </p>
            <ul className="flex flex-wrap gap-1.5 justify-center max-h-[22vmin] overflow-y-auto">
              {state.players.map((p) => (
                <li key={p.id}>
                  <button
                    onClick={() => kick(p.id, p.nickname)}
                    title="Toque para remover"
                    className={cx(
                      'rounded-full px-2.5 py-1 text-sm font-semibold',
                      p.online ? 'bg-white/15' : 'bg-white/5 text-white/40 line-through decoration-white/30',
                    )}
                  >
                    {p.nickname}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </section>

      {/* Painel geral 1..75 */}
      <section className="rounded-3xl bg-white/[0.04] p-[1.6vmin]">
        <NumberBoard drawn={drawn} />
      </section>

      {/* Histórico de vencedores da rodada */}
      {state.winners.length > 0 && pending.length === 0 && (
        <section className="rounded-2xl bg-white/[0.04] px-4 py-2 text-sm text-white/70">
          🏆{' '}
          {state.winners.map((w) => `${w.nickname} (${w.patterns.map(patternLabel).join(', ')})`).join(' · ')}
        </section>
      )}

      {pending.length > 0 && (
        <WinnerModal
          winners={pending}
          drawn={drawn}
          onContinue={() => call('host:continue')}
          onRestart={async () => {
            await call('host:restart');
          }}
        />
      )}
    </main>
  );
}

function WinnerModal({
  winners,
  drawn,
  onContinue,
  onRestart,
}: {
  winners: Winner[];
  drawn: number[];
  onContinue: () => void;
  onRestart: () => void;
}) {
  const drawnSet = new Set(drawn);
  return (
    <Modal>
      <div className="w-full max-w-5xl rounded-3xl bg-gradient-to-b from-indigo-950 to-slate-950 border-4 border-yellow-400 p-[3vmin] text-white shadow-2xl">
        <h2 className="text-center font-display font-black text-yellow-300 text-[min(10vmin,6rem)] leading-none drop-shadow">
          BINGO!
        </h2>
        <p className="text-center text-white/60 text-[min(3vmin,1.2rem)] mb-[2vmin]">✅ Conferido pelo servidor</p>
        <div className="flex flex-wrap justify-center gap-[3vmin]">
          {winners.map((w) => {
            const winning = new Set(w.patterns.flatMap((p) => patternCells(w.card, p)));
            const marked = new Set(cardNumbers(w.card).filter((n) => drawnSet.has(n)));
            return (
              <div key={w.id} className="flex flex-col landscape:flex-row items-center gap-[2vmin]">
                <div className="flex flex-col items-center gap-1 landscape:max-w-[30vw]">
                <p className="font-black text-[min(7vmin,3rem)] text-center leading-tight break-words max-w-full">
                  {w.nickname}
                </p>
                <p className="font-bold text-yellow-300 text-[min(3.5vmin,1.4rem)] text-center">
                  {w.patterns.map(patternLabel).join(' + ')} · na bola {ballLabel(w.ball)} ({w.drawCount}ª)
                </p>
                </div>
                <div className="w-[min(80vw,44vmin,20rem)] bg-slate-900/80 rounded-2xl p-2 landscape:order-first">
                  <CardView card={w.card} marked={marked} winning={winning} size="sm" />
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-[3vmin] grid gap-3 sm:grid-cols-2">
          <button
            onClick={onContinue}
            autoFocus
            className="rounded-2xl bg-emerald-500 font-black text-[min(4vmin,1.4rem)] py-4 active:scale-[0.98] transition"
          >
            ▶ Continuar rodada (próximo prêmio)
          </button>
          <button
            onClick={onRestart}
            className="rounded-2xl bg-white/10 border border-white/20 font-black text-[min(4vmin,1.4rem)] py-4 active:scale-[0.98] transition"
          >
            ↻ Reiniciar partida (novas cartelas)
          </button>
        </div>
      </div>
    </Modal>
  );
}
