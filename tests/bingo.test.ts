import { describe, expect, it } from 'vitest';
import {
  type Card,
  FREE,
  LETTERS,
  ballLabel,
  cardNumbers,
  closestPattern,
  columnRange,
  completedPatterns,
  evaluateClaim,
  generateCard,
  letterFor,
  normalizeRoomCode,
  patternCells,
  pickUnique,
  validateCard,
} from '../shared/bingo';

/** RNG determinístico (mulberry32) para testes reprodutíveis. */
function seeded(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cartela fixa usada nos testes de vitória. */
const CARD: Card = [
  [1, 2, 3, 4, 5], // B
  [16, 17, 18, 19, 20], // I
  [31, 32, FREE, 33, 34], // N
  [46, 47, 48, 49, 50], // G
  [61, 62, 63, 64, 65], // O
];

describe('letras e faixas', () => {
  it('mapeia cada bola para a letra certa', () => {
    expect(letterFor(1)).toBe('B');
    expect(letterFor(15)).toBe('B');
    expect(letterFor(16)).toBe('I');
    expect(letterFor(30)).toBe('I');
    expect(letterFor(31)).toBe('N');
    expect(letterFor(45)).toBe('N');
    expect(letterFor(46)).toBe('G');
    expect(letterFor(60)).toBe('G');
    expect(letterFor(61)).toBe('O');
    expect(letterFor(75)).toBe('O');
    expect(ballLabel(52)).toBe('G-52');
  });

  it('rejeita bolas fora de 1..75', () => {
    for (const n of [0, 76, -1, 1.5, NaN]) expect(() => letterFor(n)).toThrow(RangeError);
  });

  it('faixas das colunas', () => {
    expect([0, 1, 2, 3, 4].map(columnRange)).toEqual([
      [1, 15],
      [16, 30],
      [31, 45],
      [46, 60],
      [61, 75],
    ]);
  });

  it('pickUnique devolve números únicos dentro da faixa', () => {
    const rng = seeded(7);
    for (let i = 0; i < 500; i++) {
      const nums = pickUnique(1, 15, 5, rng);
      expect(new Set(nums).size).toBe(5);
      nums.forEach((n) => expect(n >= 1 && n <= 15).toBe(true));
    }
    expect(pickUnique(1, 5, 5, seeded(1)).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('pickUnique aguenta rng que devolve valores extremos', () => {
    expect(new Set(pickUnique(1, 15, 5, () => 0.9999999999)).size).toBe(5);
    expect(new Set(pickUnique(1, 15, 5, () => 0)).size).toBe(5);
  });
});

describe('geração de cartelas', () => {
  it('10.000 cartelas aleatórias são todas válidas', () => {
    for (let i = 0; i < 10_000; i++) {
      const card = generateCard();
      expect(validateCard(card)).toEqual([]);
    }
  });

  it('estrutura B-I-N-G-O correta (5x5, FREE no centro, 24 números únicos)', () => {
    const rng = seeded(42);
    for (let i = 0; i < 2000; i++) {
      const card = generateCard(rng);
      expect(card).toHaveLength(5);
      card.forEach((col, c) => {
        expect(col).toHaveLength(5);
        const [min, max] = columnRange(c);
        col.forEach((n, r) => {
          if (c === 2 && r === 2) expect(n).toBe(FREE);
          else {
            expect(n).toBeGreaterThanOrEqual(min);
            expect(n).toBeLessThanOrEqual(max);
          }
        });
      });
      const nums = cardNumbers(card);
      expect(nums).toHaveLength(24);
      expect(new Set(nums).size).toBe(24);
      expect(card[2].filter((n) => n !== FREE)).toHaveLength(4);
    }
  });

  it('cartelas variam (não é sempre a mesma)', () => {
    const sigs = new Set(Array.from({ length: 200 }, () => JSON.stringify(generateCard())));
    expect(sigs.size).toBe(200);
  });

  it('usa todos os números possíveis de cada coluna ao longo do tempo', () => {
    const seen = new Set<number>();
    const rng = seeded(3);
    for (let i = 0; i < 500; i++) cardNumbers(generateCard(rng)).forEach((n) => seen.add(n));
    expect(seen.size).toBe(75);
  });

  it('validateCard detecta cartelas inválidas', () => {
    expect(validateCard(CARD)).toEqual([]);
    const dup = structuredClone(CARD);
    dup[0][1] = 1;
    expect(validateCard(dup).join()).toMatch(/repetido/);
    const range = structuredClone(CARD);
    range[1][0] = 5;
    expect(validateCard(range).join()).toMatch(/fora da faixa/);
    const center = structuredClone(CARD);
    center[2][2] = 40;
    expect(validateCard(center).join()).toMatch(/FREE/);
    expect(validateCard([[1]])).not.toEqual([]);
    expect(validateCard('x')).not.toEqual([]);
  });
});

describe('padrões de vitória', () => {
  it('coluna N tem só 4 números (FREE já conta como marcado)', () => {
    expect(patternCells(CARD, 'col-N')).toEqual([31, 32, 33, 34]);
    expect(patternCells(CARD, 'full')).toHaveLength(24);
  });

  it('detecta cada coluna completa no modo coluna', () => {
    LETTERS.forEach((l, c) => {
      const covered = new Set(CARD[c].filter((n) => n !== FREE));
      expect(completedPatterns(CARD, covered, 'column')).toEqual([`col-${l}`]);
      // Uma coluna não é cartela cheia
      expect(completedPatterns(CARD, covered, 'full')).toEqual([]);
    });
  });

  it('linha horizontal NÃO vale no modo coluna (sem falso positivo)', () => {
    const row = new Set(CARD.map((col) => col[0]));
    expect(completedPatterns(CARD, row, 'column')).toEqual([]);
    const diag = new Set([1, 17, 49, 65]);
    expect(completedPatterns(CARD, diag, 'column')).toEqual([]);
  });

  it('detecta cada linha horizontal completa no modo linha', () => {
    for (let r = 0; r < 5; r++) {
      const covered = new Set(CARD.map((col) => col[r]).filter((n) => n !== FREE));
      expect(completedPatterns(CARD, covered, 'row')).toEqual([`row-${r + 1}`]);
      // Linha não vale nos outros modos
      expect(completedPatterns(CARD, covered, 'column')).toEqual([]);
      expect(completedPatterns(CARD, covered, 'full')).toEqual([]);
    }
  });

  it('linha do meio fecha com 4 números (LIVRE no centro)', () => {
    expect(patternCells(CARD, 'row-3')).toEqual([3, 18, 48, 63]);
    expect(completedPatterns(CARD, new Set([3, 18, 48, 63]), 'row')).toEqual(['row-3']);
  });

  it('coluna e diagonal NÃO valem no modo linha (sem falso positivo)', () => {
    expect(completedPatterns(CARD, new Set([1, 2, 3, 4, 5]), 'row')).toEqual([]);
    expect(completedPatterns(CARD, new Set([1, 17, 49, 65]), 'row')).toEqual([]);
    expect(completedPatterns(CARD, new Set([1, 16, 31, 46]), 'row')).toEqual([]); // 4 de 5
  });

  it('modo linha ou coluna aceita qualquer linha e qualquer coluna', () => {
    for (let r = 0; r < 5; r++) {
      const row = new Set(CARD.map((col) => col[r]).filter((n) => n !== FREE));
      expect(completedPatterns(CARD, row, 'line')).toEqual([`row-${r + 1}`]);
    }
    LETTERS.forEach((l, c) => {
      const col = new Set(CARD[c].filter((n) => n !== FREE));
      expect(completedPatterns(CARD, col, 'line')).toEqual([`col-${l}`]);
    });
    // Linha e coluna completas ao mesmo tempo: paga as duas
    expect(completedPatterns(CARD, new Set([1, 2, 3, 4, 5, 16, 31, 46, 61]), 'line')).toEqual(['col-B', 'row-1']);
    // Diagonal e 4 de 5 não valem
    expect(completedPatterns(CARD, new Set([1, 17, 49, 65]), 'line')).toEqual([]);
    expect(completedPatterns(CARD, new Set([1, 2, 3, 4, 16, 31, 46]), 'line')).toEqual([]);
  });

  it('modo linha ou coluna: antifraude e próximo prêmio', () => {
    const colB = [1, 2, 3, 4, 5];
    expect(evaluateClaim(CARD, [1, 2, 3, 4], colB, 'line').reason).toBe('not-drawn');
    expect(evaluateClaim(CARD, colB, colB, 'line').patterns).toEqual(['col-B']);
    const more = [...colB, 16, 31, 46, 61];
    expect(evaluateClaim(CARD, more, more, 'line', ['col-B']).patterns).toEqual(['row-1']);
    expect(evaluateClaim(CARD, colB, colB, 'line', ['col-B']).reason).toBe('already-won');
  });

  it('cartela cheia exige os 24 números', () => {
    const all = new Set(cardNumbers(CARD));
    expect(completedPatterns(CARD, all, 'full')).toEqual(['full']);
    for (const n of cardNumbers(CARD)) {
      const missingOne = new Set(all);
      missingOne.delete(n);
      expect(completedPatterns(CARD, missingOne, 'full')).toEqual([]);
    }
  });

  it('coluna com 4 de 5 não ganha', () => {
    expect(completedPatterns(CARD, new Set([1, 2, 3, 4]), 'column')).toEqual([]);
  });

  it('closestPattern calcula o que falta', () => {
    expect(closestPattern(CARD, new Set([1, 2, 3]), 'column')).toEqual({ pattern: 'col-B', missing: 2 });
    expect(closestPattern(CARD, new Set([31, 32]), 'column')).toEqual({ pattern: 'col-N', missing: 2 });
    expect(closestPattern(CARD, new Set(), 'full')).toEqual({ pattern: 'full', missing: 24 });
  });
});

describe('evaluateClaim (antifraude)', () => {
  it('aceita coluna marcada e sorteada', () => {
    const drawn = [1, 2, 3, 4, 5, 70];
    const r = evaluateClaim(CARD, drawn, [1, 2, 3, 4, 5], 'column');
    expect(r.ok).toBe(true);
    expect(r.patterns).toEqual(['col-B']);
  });

  it('aceita coluna N com apenas 4 números (FREE)', () => {
    const r = evaluateClaim(CARD, [31, 32, 33, 34], [31, 32, 33, 34], 'column');
    expect(r.ok).toBe(true);
    expect(r.patterns).toEqual(['col-N']);
  });

  it('rejeita números marcados que não foram sorteados', () => {
    const r = evaluateClaim(CARD, [1, 2, 3, 4], [1, 2, 3, 4, 5], 'column');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('not-drawn');
    expect(r.notDrawn).toEqual([5]);
  });

  it('rejeita coluna incompleta mesmo com muitos números sorteados', () => {
    const drawn = [1, 2, 3, 4, 16, 17, 18, 19, 31, 32, 33, 46, 47, 48, 49, 61, 62, 63, 64];
    const r = evaluateClaim(CARD, drawn, drawn, 'column');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('incomplete');
    expect(r.missing).toBe(1);
  });

  it('marcar números que não estão na cartela não ajuda nem prejudica', () => {
    const drawn = [1, 2, 3, 4, 6];
    const r = evaluateClaim(CARD, drawn, [1, 2, 3, 4, 6, 99, 0], 'column');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('incomplete');
  });

  it('avisa quando há números sorteados não marcados que fechariam o bingo', () => {
    const r = evaluateClaim(CARD, [1, 2, 3, 4, 5], [1, 2, 3], 'column');
    expect(r.ok).toBe(false);
    expect(r.hasUnmarkedDrawn).toBe(true);
  });

  it('marcação automática (marked=null) usa só o que foi sorteado', () => {
    expect(evaluateClaim(CARD, [61, 62, 63, 64, 65], null, 'column').ok).toBe(true);
    expect(evaluateClaim(CARD, [61, 62, 63, 64], null, 'column').ok).toBe(false);
  });

  it('modo linha: aceita linha marcada e sorteada, recusa número não sorteado', () => {
    const row1 = [1, 16, 31, 46, 61];
    const ok = evaluateClaim(CARD, row1, row1, 'row');
    expect(ok.ok).toBe(true);
    expect(ok.patterns).toEqual(['row-1']);
    const fraud = evaluateClaim(CARD, [1, 16, 31, 46], row1, 'row');
    expect(fraud.reason).toBe('not-drawn');
    expect(fraud.notDrawn).toEqual([61]);
    // Depois de ganhar a linha 1, a linha 2 ainda pode ganhar
    const both = [...row1, 2, 17, 32, 47, 62];
    expect(evaluateClaim(CARD, both, both, 'row', ['row-1']).patterns).toEqual(['row-2']);
    expect(closestPattern(CARD, new Set([2, 17, 32]), 'row')).toEqual({ pattern: 'row-2', missing: 2 });
  });

  it('cartela cheia: só com os 24 números sorteados', () => {
    const all = cardNumbers(CARD);
    expect(evaluateClaim(CARD, all, all, 'full').ok).toBe(true);
    expect(evaluateClaim(CARD, all.slice(1), all.slice(1), 'full').ok).toBe(false);
    // Colunas completas não valem no modo cartela cheia
    const cols = [1, 2, 3, 4, 5, 16, 17, 18, 19, 20];
    expect(evaluateClaim(CARD, cols, cols, 'full').ok).toBe(false);
  });

  it('não paga duas vezes o mesmo padrão, mas paga um padrão novo', () => {
    const drawn = [1, 2, 3, 4, 5];
    const again = evaluateClaim(CARD, drawn, drawn, 'column', ['col-B']);
    expect(again.ok).toBe(false);
    expect(again.reason).toBe('already-won');
    const drawn2 = [...drawn, 16, 17, 18, 19, 20];
    const next = evaluateClaim(CARD, drawn2, drawn2, 'column', ['col-B']);
    expect(next.ok).toBe(true);
    expect(next.patterns).toEqual(['col-I']);
  });

  it('nenhum falso positivo em simulação aleatória', () => {
    const rng = seeded(99);
    for (let game = 0; game < 300; game++) {
      const card = generateCard(rng);
      const balls = pickUnique(1, 75, 75, rng);
      for (let k = 0; k <= 75; k++) {
        const drawn = balls.slice(0, k);
        const drawnSet = new Set(drawn);
        const has = (n: number) => n === FREE || drawnSet.has(n);
        const anyRow = [0, 1, 2, 3, 4].some((row) => card.every((col) => has(col[row])));
        const anyCol = card.some((col) => col.every(has));
        for (const mode of ['column', 'row', 'line', 'full'] as const) {
          const r = evaluateClaim(card, drawn, null, mode);
          const expected =
            mode === 'full'
              ? cardNumbers(card).every((n) => drawnSet.has(n))
              : mode === 'row'
                ? anyRow
                : mode === 'line'
                  ? anyRow || anyCol
                  : anyCol;
          expect(r.ok).toBe(expected);
        }
      }
    }
  });
});

describe('códigos de sala', () => {
  it('normaliza entrada do usuário', () => {
    expect(normalizeRoomCode(' ab-c1 2 ')).toBe('ABC12');
  });
});
