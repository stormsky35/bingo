import { useEffect, useState, type ReactNode } from 'react';
import { type Card, FREE, LETTERS, TOTAL_BALLS, letterFor } from '../../shared/bingo';
import type { ToastMsg, WakeLockStatus } from './hooks';
import { LETTER_STYLE, cx, styleFor } from './lib';

/** Bola de bingo colorida pela letra. */
export function Ball({
  n,
  size = 'md',
  animate = false,
  className,
}: {
  n: number;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  animate?: boolean;
  className?: string;
}) {
  const s = styleFor(n);
  const sizes = {
    sm: 'w-10 h-10 text-sm',
    md: 'w-16 h-16 text-xl',
    lg: 'w-24 h-24 text-3xl',
    xl: 'w-[min(38vmin,22rem)] h-[min(38vmin,22rem)]',
  };
  return (
    <div
      key={animate ? n : undefined}
      className={cx(
        'relative shrink-0 rounded-full grid place-items-center font-display font-black shadow-lg',
        s.bg,
        s.text,
        sizes[size],
        animate && 'animate-ball-in',
        className,
      )}
      aria-label={`${letterFor(n)} ${n}`}
    >
      {/* brilho */}
      <div className="absolute inset-[8%] rounded-full bg-gradient-to-br from-white/45 to-transparent pointer-events-none" />
      <div
        className={cx(
          'relative rounded-full bg-white text-slate-900 grid place-items-center leading-none',
          size === 'xl' ? 'w-[68%] h-[68%]' : 'w-[74%] h-[74%]',
        )}
      >
        {size === 'xl' ? (
          <div className="flex flex-col items-center">
            <span className="text-[min(8vmin,4.5rem)]">{letterFor(n)}</span>
            <span className="text-[min(14.5vmin,8.5rem)] -mt-[1vmin] tabular-nums">{n}</span>
          </div>
        ) : (
          <span className="tabular-nums flex flex-col items-center">
            {size !== 'sm' && <span className="text-[0.5em] -mb-[0.1em]">{letterFor(n)}</span>}
            {n}
          </span>
        )}
      </div>
    </div>
  );
}

/** Painel geral 1..75 (linhas B, I, N, G, O). */
export function NumberBoard({ drawn, compact = false }: { drawn: number[]; compact?: boolean }) {
  const set = new Set(drawn);
  const last = drawn[drawn.length - 1];
  return (
    <div className="grid gap-[0.5vmin] w-full" role="table" aria-label="Painel de números sorteados">
      {LETTERS.map((L, row) => (
        <div key={L} className="grid grid-cols-[auto_repeat(15,minmax(0,1fr))] gap-[0.5vmin] items-center" role="row">
          <div
            className={cx(
              'grid place-items-center rounded-md font-display font-black aspect-square',
              compact ? 'w-7 text-sm' : 'w-[min(5vmin,3rem)] text-[min(3.2vmin,1.8rem)] landscape:h-[6vmin] landscape:aspect-auto',
              LETTER_STYLE[L].bg,
              LETTER_STYLE[L].text,
            )}
          >
            {L}
          </div>
          {Array.from({ length: 15 }, (_, i) => {
            const n = row * 15 + i + 1;
            const on = set.has(n);
            return (
              <div
                key={n}
                role="cell"
                className={cx(
                  'grid place-items-center rounded-md font-bold tabular-nums transition-colors duration-500',
                  compact
                    ? 'text-[0.65rem] aspect-square'
                    : 'text-[min(2.8vmin,1.6rem)] aspect-square landscape:aspect-auto landscape:h-[6vmin]',
                  on ? cx(LETTER_STYLE[L].bg, LETTER_STYLE[L].text) : 'bg-white/5 text-white/25',
                  n === last && 'ring-4 ring-yellow-300 scale-110 z-10 relative',
                )}
              >
                {n}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Cartela 5x5. */
export function CardView({
  card,
  marked,
  drawn,
  highlightDrawn = false,
  winning,
  onToggle,
  size = 'lg',
}: {
  card: Card;
  marked: Set<number>;
  drawn?: Set<number>;
  highlightDrawn?: boolean;
  winning?: Set<number>;
  onToggle?: (n: number) => void;
  size?: 'lg' | 'sm';
}) {
  const lg = size === 'lg';
  return (
    <div className={cx('grid grid-cols-5 w-full', lg ? 'gap-1.5 sm:gap-2' : 'gap-1')}>
      {LETTERS.map((L) => (
        <div
          key={L}
          className={cx(
            'grid place-items-center rounded-lg font-display font-black',
            lg ? 'text-3xl sm:text-4xl py-1' : 'text-xl py-0.5',
            LETTER_STYLE[L].bg,
            LETTER_STYLE[L].text,
          )}
        >
          {L}
        </div>
      ))}
      {[0, 1, 2, 3, 4].flatMap((row) =>
        LETTERS.map((L, col) => {
          const n = card[col][row];
          if (n === FREE) {
            return (
              <div
                key="free"
                className={cx(
                  'aspect-square rounded-xl grid place-items-center bg-yellow-400 text-slate-900 font-black leading-tight text-center',
                  lg ? 'text-sm sm:text-base' : 'text-[0.6rem]',
                )}
              >
                <span>
                  ★<br />
                  LIVRE
                </span>
              </div>
            );
          }
          const isMarked = marked.has(n);
          const isDrawn = drawn?.has(n) ?? false;
          const isWin = winning?.has(n) ?? false;
          return (
            <button
              key={n}
              type="button"
              disabled={!onToggle}
              onClick={() => onToggle?.(n)}
              aria-pressed={isMarked}
              aria-label={`${L} ${n}${isMarked ? ', marcado' : ''}`}
              className={cx(
                'relative aspect-square rounded-xl grid place-items-center font-black tabular-nums transition-all duration-150 select-none',
                lg ? 'text-[min(9vw,2.6rem)]' : 'text-base',
                onToggle && 'active:scale-90',
                isMarked
                  ? cx(LETTER_STYLE[L].bg, LETTER_STYLE[L].text, 'shadow-inner')
                  : 'bg-slate-800 text-white border-2 border-slate-700',
                isWin && 'ring-4 ring-yellow-300 z-10',
                highlightDrawn && isDrawn && !isMarked && 'border-yellow-300 border-dashed bg-yellow-300/15',
              )}
            >
              {n}
              {isMarked && (
                <span
                  className="absolute inset-[12%] rounded-full border-4 border-current opacity-40 animate-pop"
                  aria-hidden
                />
              )}
            </button>
          );
        }),
      )}
    </div>
  );
}

export function Toasts({ toasts }: { toasts: ToastMsg[] }) {
  return (
    <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[60] flex flex-col gap-2 w-[min(92vw,28rem)] pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={cx(
            'rounded-2xl px-4 py-3 font-semibold shadow-2xl text-center animate-pop',
            t.tone === 'error' && 'bg-rose-600 text-white',
            t.tone === 'success' && 'bg-emerald-500 text-white',
            t.tone === 'info' && 'bg-slate-100 text-slate-900',
          )}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function ConnectionBadge({ connected }: { connected: boolean }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold',
        connected ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/20 text-rose-300 animate-pulse',
      )}
      title={connected ? 'Conectado' : 'Reconectando…'}
    >
      <span className={cx('w-2 h-2 rounded-full', connected ? 'bg-emerald-400' : 'bg-rose-400')} />
      {connected ? 'Online' : 'Reconectando…'}
    </span>
  );
}

export function WakeBadge({ status }: { status: WakeLockStatus }) {
  if (status === 'active') return null;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold bg-amber-500/15 text-amber-300"
      title={
        status === 'unsupported'
          ? 'Tela sempre ligada exige HTTPS (npm run dev:https). Ajuste o bloqueio de tela do aparelho.'
          : 'Toque na tela para manter a tela ligada'
      }
    >
      ☀︎ {status === 'unsupported' ? 'Tela pode apagar' : 'Toque p/ manter tela'}
    </span>
  );
}

export function Modal({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm grid place-items-center p-3 overflow-y-auto"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div onClick={(e) => e.stopPropagation()} className="animate-pop w-full flex justify-center">
        {children}
      </div>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
      <span>
        <span className="block font-semibold">{label}</span>
        {hint && <span className="block text-sm text-white/50">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative w-14 h-8 rounded-full transition-colors shrink-0',
          checked ? 'bg-emerald-500' : 'bg-white/20',
        )}
      >
        <span
          className={cx(
            'absolute top-1 left-1 w-6 h-6 rounded-full bg-white transition-transform',
            checked && 'translate-x-6',
          )}
        />
      </button>
    </label>
  );
}

/** Contador "12/75". */
export function DrawCount({ drawn }: { drawn: number[] }) {
  return (
    <span className="tabular-nums">
      {drawn.length}/{TOTAL_BALLS}
    </span>
  );
}

/** Retorna true por alguns ms após `value` mudar (para animações pontuais). */
export function useFlash(value: unknown, ms = 900) {
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (value === undefined) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return flash;
}
