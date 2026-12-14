/** Teste ponta a ponta: servidor real + clientes Socket.io. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { cardNumbers, type Card } from '../shared/bingo';
import type { ClientToServer, RoomState, ServerToClient } from '../shared/protocol';
import { createBingoServer } from '../server/app';

type C = Socket<ServerToClient, ClientToServer>;

let bingo: ReturnType<typeof createBingoServer>;
let url: string;
const sockets: C[] = [];

function client(): Promise<C> {
  const s: C = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  sockets.push(s);
  return new Promise((resolve) => s.on('connect', () => resolve(s)));
}

/** Emite um evento com ack e devolve a resposta como Promise. */
function call<T = any>(s: C, event: string, ...args: unknown[]): Promise<T> {
  return new Promise((resolve) => (s.emit as any)(event, ...args, resolve));
}

function nextState(s: C, pred: (st: RoomState) => boolean = () => true): Promise<RoomState> {
  return new Promise((resolve) => {
    const h = (st: RoomState) => {
      if (pred(st)) {
        s.off('room:state', h);
        resolve(st);
      }
    };
    s.on('room:state', h);
  });
}

beforeAll(async () => {
  bingo = createBingoServer();
  const port = await bingo.listen(0, '127.0.0.1');
  url = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  sockets.forEach((s) => s.disconnect());
  await bingo.close();
});

describe('fluxo multiplayer', () => {
  it('anfitrião cria sala, jogador entra, sorteio, bingo validado, reinício', async () => {
    const host = await client();
    const created = await call(host, 'host:create');
    expect(created.ok).toBe(true);
    const { code, hostToken } = created;

    const player = await client();
    const joinedState = nextState(host, (s) => s.players.length === 1);
    const joined = await call(player, 'player:join', { code: code.toLowerCase(), nickname: 'Ana' });
    expect(joined.ok).toBe(true);
    const card: Card = joined.card;
    expect((await joinedState).players[0]).toMatchObject({ nickname: 'Ana', online: true });

    // Jogador não pode sortear
    expect((await call(player, 'host:draw')).ok).toBe(false);

    // BINGO falso antes de qualquer sorteio
    const fake = await call(player, 'player:claim', { marked: card[0] });
    expect(fake.ok).toBe(true);
    expect(fake.result.ok).toBe(false);
    expect(fake.result.reason).toBe('not-drawn');

    await call(host, 'host:setMode', { mode: 'full' });

    // Sorteia tudo; cartela cheia garantida
    for (let i = 0; i < 75; i++) expect((await call(host, 'host:draw')).ok).toBe(true);
    expect((await call(host, 'host:draw')).ok).toBe(false);

    await new Promise((r) => setTimeout(r, 1600)); // cooldown anti-spam
    const winState = nextState(host, (s) => s.winners.length === 1);
    const claim = await call(player, 'player:claim', { marked: cardNumbers(card) });
    expect(claim.result.ok).toBe(true);
    expect(claim.result.patterns).toEqual(['full']);
    const st = await winState;
    expect(st.winners[0]).toMatchObject({ nickname: 'Ana', acknowledged: false, patterns: ['full'] });

    // Reinício: jogador recebe nova cartela
    const newCard = new Promise<Card>((r) => player.once('player:card', (p) => r(p.card)));
    await call(host, 'host:restart');
    const fresh = await newCard;
    expect(fresh).not.toEqual(card);

    // Reconexão do anfitrião em outro socket com o token
    const host2 = await client();
    expect((await call(host2, 'host:resume', { code, hostToken: 'errado' })).ok).toBe(false);
    expect((await call(host2, 'host:resume', { code, hostToken })).ok).toBe(true);
  });

  it('jogador reconecta com o mesmo playerId e recebe a mesma cartela', async () => {
    const host = await client();
    const { code } = await call(host, 'host:create');
    const p1 = await client();
    const first = await call(p1, 'player:join', { code, nickname: 'Bia' });
    const offline = nextState(host, (s) => s.players[0]?.online === false);
    p1.disconnect();
    await offline;

    const p2 = await client();
    const online = nextState(host, (s) => s.players[0]?.online === true);
    const again = await call(p2, 'player:join', { code, nickname: 'Bia', playerId: first.playerId });
    expect(again.playerId).toBe(first.playerId);
    expect(again.card).toEqual(first.card);
    expect((await online).players).toHaveLength(1);
  });

  it('código de sala inválido ou inexistente', async () => {
    const p = await client();
    expect((await call(p, 'player:join', { code: 'AB', nickname: 'X' })).error).toMatch(/4 a 6/);
    expect((await call(p, 'player:join', { code: 'ZZZZZ', nickname: 'X' })).error).toMatch(/não encontrada/);
  });
});
