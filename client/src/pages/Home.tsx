import { useState } from 'react';
import { isValidRoomCode, normalizeRoomCode } from '../../../shared/bingo';
import { useConnected } from '../hooks';
import { call, navigate, store } from '../lib';
import { ConnectionBadge } from '../components';

export function Home() {
  const connected = useConnected();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saved = store.getHost();

  async function createRoom() {
    setBusy(true);
    setError('');
    const res = await call<{ code: string; hostToken: string }>('host:create');
    setBusy(false);
    if (!res.ok) return setError(res.error);
    store.setHost({ code: res.code, hostToken: res.hostToken });
    navigate(`host=${res.code}`);
  }

  function join(e: React.FormEvent) {
    e.preventDefault();
    const c = normalizeRoomCode(code);
    if (!isValidRoomCode(c)) return setError('O código tem de 4 a 6 letras/números.');
    navigate(`room=${c}`);
  }

  return (
    <main className="min-h-dvh flex flex-col items-center justify-center gap-8 px-5 py-10 text-white">
      <div className="absolute top-3 right-3">
        <ConnectionBadge connected={connected} />
      </div>

      <header className="text-center">
        <div className="flex justify-center gap-1.5 sm:gap-3 mb-3" aria-hidden>
          {(['B', 'I', 'N', 'G', 'O'] as const).map((l, i) => (
            <span
              key={l}
              className={`w-14 h-14 sm:w-20 sm:h-20 rounded-full grid place-items-center font-display text-3xl sm:text-5xl font-black shadow-lg animate-ball-in ${
                ['bg-sky-500', 'bg-rose-500', 'bg-slate-100 text-slate-900', 'bg-emerald-500', 'bg-amber-400 text-slate-900'][i]
              }`}
              style={{ animationDelay: `${i * 90}ms` }}
            >
              {l}
            </span>
          ))}
        </div>
        <p className="text-white/60 text-lg">75 bolas · multiplayer em tempo real</p>
      </header>

      <section className="w-full max-w-md flex flex-col gap-4">
        <button
          onClick={createRoom}
          disabled={busy || !connected}
          className="w-full rounded-2xl bg-yellow-400 text-slate-900 font-black text-xl py-5 shadow-xl active:scale-[0.98] transition disabled:opacity-50"
        >
          {busy ? 'Criando…' : '📺 Criar Nova Sala (Anfitrião)'}
        </button>

        {saved && (
          <button
            onClick={() => navigate(`host=${saved.code}`)}
            className="w-full rounded-2xl border border-yellow-400/40 text-yellow-300 font-bold py-3 active:scale-[0.98] transition"
          >
            ↩ Voltar para minha sala {saved.code}
          </button>
        )}

        <div className="flex items-center gap-3 text-white/40 text-sm my-2">
          <div className="h-px flex-1 bg-white/15" /> ou <div className="h-px flex-1 bg-white/15" />
        </div>

        <form onSubmit={join} className="rounded-2xl bg-white/5 border border-white/10 p-4 flex flex-col gap-3">
          <label htmlFor="code" className="font-bold text-lg">
            🎟️ Entrar em uma Sala (Jogador)
          </label>
          <input
            id="code"
            value={code}
            onChange={(e) => setCode(normalizeRoomCode(e.target.value).slice(0, 6))}
            placeholder="CÓDIGO"
            autoComplete="off"
            autoCapitalize="characters"
            inputMode="text"
            maxLength={6}
            className="w-full rounded-xl bg-slate-900 border-2 border-white/15 focus:border-sky-400 outline-none text-center text-4xl font-black tracking-[0.3em] py-3 uppercase placeholder:text-white/20 placeholder:tracking-widest"
          />
          <button
            type="submit"
            disabled={code.length < 4}
            className="w-full rounded-xl bg-sky-500 font-black text-lg py-4 active:scale-[0.98] transition disabled:opacity-40"
          >
            Entrar
          </button>
        </form>

        {error && (
          <p role="alert" className="text-center text-rose-300 font-semibold">
            {error}
          </p>
        )}
      </section>

      <footer className="text-white/35 text-sm text-center max-w-sm">
        Sem cadastro: o anfitrião mostra um QR Code e cada jogador recebe uma cartela única no celular.
      </footer>
    </main>
  );
}
