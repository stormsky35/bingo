import { afterEach, describe, expect, it, vi } from 'vitest';
import { cardNumbers, cardSignature, validateCard } from '../shared/bingo';
import { CLAIM_COOLDOWN_MS, ROOM_TTL_MS, RoomError, RoomManager } from '../shared/rooms';

function setup() {
  let now = 1_000_000;
  const onChange = vi.fn();
  const mgr = new RoomManager({ now: () => now, onChange });
  return { mgr, onChange, advance: (ms: number) => (now += ms) };
}

afterEach(() => vi.useRealTimers());

describe('RoomManager', () => {
  it('cria salas com código de 5 caracteres sem ambiguidades', () => {
    const { mgr } = setup();
    const codes = new Set(Array.from({ length: 200 }, () => mgr.createRoom().code));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{5}$/);
  });

  it('jogadores recebem cartelas válidas e únicas na sala', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    const sigs = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const p = mgr.join(room, `P${i}`);
      expect(validateCard(p.card)).toEqual([]);
      sigs.add(cardSignature(p.card));
    }
    expect(sigs.size).toBe(100);
  });

  it('reconexão com playerId mantém a mesma cartela', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    const p = mgr.join(room, 'Ana');
    const again = mgr.join(room, 'Ana', p.id);
    expect(again).toBe(p);
    expect(room.players.size).toBe(1);
    // playerId desconhecido cria jogador novo
    expect(mgr.join(room, 'Ana', 'inexistente').id).not.toBe(p.id);
  });

  it('exige apelido e limita o tamanho', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    expect(() => mgr.join(room, '   ')).toThrow(RoomError);
    expect(mgr.join(room, '  Nome   muito    longo demais para caber  ').nickname.length).toBeLessThanOrEqual(20);
  });

  it('sorteia as 75 bolas sem repetir e depois para', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    const balls = Array.from({ length: 75 }, () => mgr.draw(room));
    expect(new Set(balls).size).toBe(75);
    expect(balls.every((b) => b !== null && b >= 1 && b <= 75)).toBe(true);
    expect(mgr.draw(room)).toBeNull();
  });

  it('valida BINGO só com dados do servidor e pausa o automático', () => {
    const { mgr, advance } = setup();
    const room = mgr.createRoom();
    const p = mgr.join(room, 'Bia');
    const colB = p.card[0];

    // Bingo falso: nada sorteado
    expect(mgr.claim(room, p.id, colB).result.ok).toBe(false);
    advance(CLAIM_COOLDOWN_MS);

    // Sorteia (forçando) apenas a coluna B
    room.drawn = [...colB];
    mgr.setAuto(room, { enabled: true, intervalMs: 5000 });
    const { result, winner } = mgr.claim(room, p.id, colB);
    expect(result.ok).toBe(true);
    expect(winner?.patterns).toEqual(['col-B']);
    expect(winner?.nickname).toBe('Bia');
    expect(room.auto.enabled).toBe(false);
    expect(room.winners).toHaveLength(1);

    // Mesmo padrão de novo não vale
    advance(CLAIM_COOLDOWN_MS);
    expect(mgr.claim(room, p.id, colB).result.reason).toBe('already-won');
  });

  it('modo cartela cheia não aceita coluna', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    mgr.setMode(room, 'full');
    const p = mgr.join(room, 'Caio');
    room.drawn = [...p.card[0]];
    expect(mgr.claim(room, p.id, p.card[0]).result.ok).toBe(false);
  });

  it('modo linha aceita linha horizontal e recusa coluna', () => {
    const { mgr, advance } = setup();
    const room = mgr.createRoom();
    mgr.setMode(room, 'row');
    const p = mgr.join(room, 'Gil');
    room.drawn = [...p.card[0]];
    expect(mgr.claim(room, p.id, p.card[0]).result.ok).toBe(false);
    advance(CLAIM_COOLDOWN_MS);
    const row = p.card.map((col) => col[0]);
    room.drawn = row;
    expect(mgr.claim(room, p.id, row).result.patterns).toEqual(['row-1']);
    expect(() => mgr.setMode(room, 'diagonal' as never)).toThrow(RoomError);
  });

  it('modo cartela cheia aceita os 24', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    mgr.setMode(room, 'full');
    const p = mgr.join(room, 'Duda');
    room.drawn = cardNumbers(p.card);
    expect(mgr.claim(room, p.id, cardNumbers(p.card)).result.patterns).toEqual(['full']);
  });

  it('limita a frequência de pedidos de BINGO (anti-spam)', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    const p = mgr.join(room, 'Edu');
    mgr.claim(room, p.id, []);
    expect(() => mgr.claim(room, p.id, [])).toThrow(/Aguarde/);
  });

  it('reiniciar gera novas cartelas, zera bolas e vencedores', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    const p = mgr.join(room, 'Fabi');
    const old = cardSignature(p.card);
    room.drawn = [...p.card[0]];
    mgr.claim(room, p.id, null);
    mgr.restart(room);
    expect(room.drawn).toEqual([]);
    expect(room.winners).toEqual([]);
    expect(room.round).toBe(2);
    expect(p.wins).toEqual([]);
    expect(cardSignature(p.card)).not.toBe(old);
    expect(validateCard(p.card)).toEqual([]);
  });

  it('sorteio automático chama onChange a cada intervalo', () => {
    vi.useFakeTimers();
    const { mgr, onChange } = setup();
    const room = mgr.createRoom();
    mgr.setAuto(room, { enabled: true, intervalMs: 3000 });
    vi.advanceTimersByTime(9000);
    expect(room.drawn).toHaveLength(3);
    expect(onChange).toHaveBeenCalledTimes(3);
    mgr.setAuto(room, { enabled: false, intervalMs: 3000 });
    vi.advanceTimersByTime(9000);
    expect(room.drawn).toHaveLength(3);
  });

  it('ignora intervalos fora da lista permitida', () => {
    const { mgr } = setup();
    const room = mgr.createRoom();
    mgr.setAuto(room, { enabled: false, intervalMs: 1 });
    expect(room.auto.intervalMs).toBe(5000);
  });

  it('remove salas abandonadas', () => {
    const { mgr, advance } = setup();
    const a = mgr.createRoom();
    const b = mgr.createRoom();
    b.hostConnections = 1;
    advance(ROOM_TTL_MS + 1);
    expect(mgr.sweep()).toEqual([a.code]);
    expect(mgr.get(b.code)).toBeDefined();
  });
});
