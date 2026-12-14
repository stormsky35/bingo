/**
 * Lógica pura do Bingo de 75 bolas (B-I-N-G-O).
 * Sem dependências de rede/DOM: usada pelo servidor (validação oficial),
 * pelo cliente (feedback imediato) e pelos testes unitários.
 */

export const LETTERS = ['B', 'I', 'N', 'G', 'O'] as const;
export type Letter = (typeof LETTERS)[number];

export const TOTAL_BALLS = 75;
export const BALLS_PER_COLUMN = 15;
/** Valor que representa o espaço central LIVRE (FREE). */
export const FREE = 0;

/** Coluna vertical, linha horizontal, linha OU coluna, ou cartela cheia. */
export type GameMode = 'column' | 'row' | 'line' | 'full';
export const GAME_MODES: readonly GameMode[] = ['column', 'row', 'line', 'full'];

/**
 * Cartela 5x5 armazenada por COLUNA: card[col][row].
 * card[2][2] === FREE.
 */
export type Card = number[][];

export type PatternId =
  | 'col-B' | 'col-I' | 'col-N' | 'col-G' | 'col-O'
  | 'row-1' | 'row-2' | 'row-3' | 'row-4' | 'row-5'
  | 'full';

/** Gerador de números aleatórios em [0, 1). Injetável para testes determinísticos. */
export type Rng = () => number;

export const MODE_LABEL: Record<GameMode, string> = {
  column: 'Apenas Coluna',
  row: 'Apenas Linha',
  line: 'Linha ou Coluna',
  full: 'Cartela Cheia',
};

export function letterFor(n: number): Letter {
  if (!Number.isInteger(n) || n < 1 || n > TOTAL_BALLS) {
    throw new RangeError(`Bola inválida: ${n}`);
  }
  return LETTERS[Math.floor((n - 1) / BALLS_PER_COLUMN)];
}

export function ballLabel(n: number): string {
  return `${letterFor(n)}-${n}`;
}

/** Faixa [min, max] da coluna (0 = B ... 4 = O). */
export function columnRange(col: number): [number, number] {
  return [col * BALLS_PER_COLUMN + 1, col * BALLS_PER_COLUMN + BALLS_PER_COLUMN];
}

function randomInt(maxExclusive: number, rng: Rng): number {
  return Math.min(maxExclusive - 1, Math.floor(rng() * maxExclusive));
}

/** Sorteia `count` números únicos em [min, max] (Fisher-Yates parcial). */
export function pickUnique(min: number, max: number, count: number, rng: Rng = Math.random): number[] {
  const pool: number[] = [];
  for (let n = min; n <= max; n++) pool.push(n);
  if (count > pool.length) throw new RangeError('count maior que a faixa');
  for (let i = 0; i < count; i++) {
    const j = i + randomInt(pool.length - i, rng);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

/** Gera uma cartela válida de 75 bolas com FREE no centro. */
export function generateCard(rng: Rng = Math.random): Card {
  return LETTERS.map((_, col) => {
    const [min, max] = columnRange(col);
    if (col === 2) {
      const nums = pickUnique(min, max, 4, rng);
      nums.splice(2, 0, FREE);
      return nums;
    }
    return pickUnique(min, max, 5, rng);
  });
}

/** Os 24 números da cartela (sem o FREE). */
export function cardNumbers(card: Card): number[] {
  return card.flat().filter((n) => n !== FREE);
}

/** Identificador estável da cartela (para garantir cartelas únicas na sala). */
export function cardSignature(card: Card): string {
  return card.map((col) => col.join('.')).join('|');
}

/** Retorna a lista de problemas da cartela (vazia = cartela válida). */
export function validateCard(card: unknown): string[] {
  const errors: string[] = [];
  if (!Array.isArray(card) || card.length !== 5) return ['A cartela deve ter 5 colunas'];
  const seen = new Set<number>();
  card.forEach((col, c) => {
    if (!Array.isArray(col) || col.length !== 5) {
      errors.push(`Coluna ${LETTERS[c]} deve ter 5 casas`);
      return;
    }
    const [min, max] = columnRange(c);
    col.forEach((n, r) => {
      const isCenter = c === 2 && r === 2;
      if (isCenter) {
        if (n !== FREE) errors.push('O centro deve ser FREE');
        return;
      }
      if (!Number.isInteger(n) || n < min || n > max) {
        errors.push(`Número ${n} fora da faixa da coluna ${LETTERS[c]} (${min}-${max})`);
      }
      if (seen.has(n)) errors.push(`Número repetido: ${n}`);
      seen.add(n);
    });
  });
  return errors;
}

export function patternsFor(mode: GameMode): PatternId[] {
  if (mode === 'full') return ['full'];
  const rows = [1, 2, 3, 4, 5].map((r) => `row-${r}` as PatternId);
  const cols = LETTERS.map((l) => `col-${l}` as PatternId);
  if (mode === 'row') return rows;
  if (mode === 'line') return [...cols, ...rows];
  return cols;
}

export function patternLabel(p: PatternId): string {
  if (p === 'full') return 'Cartela Cheia';
  if (p.startsWith('row-')) return `Linha ${p.slice(4)}`;
  return `Coluna ${p.slice(4)}`;
}

/** Números (sem FREE) que precisam estar cobertos para o padrão. */
export function patternCells(card: Card, pattern: PatternId): number[] {
  if (pattern === 'full') return cardNumbers(card);
  if (pattern.startsWith('row-')) {
    // Linha horizontal: a mesma posição em cada coluna. A linha 3 tem o LIVRE.
    const row = Number(pattern.slice(4)) - 1;
    return card.map((col) => col[row]).filter((n) => n !== FREE);
  }
  const col = LETTERS.indexOf(pattern.slice(4) as Letter);
  return card[col].filter((n) => n !== FREE);
}

/** Padrões do modo totalmente cobertos pelo conjunto `covered`. */
export function completedPatterns(card: Card, covered: ReadonlySet<number>, mode: GameMode): PatternId[] {
  return patternsFor(mode).filter((p) => patternCells(card, p).every((n) => covered.has(n)));
}

/** Menor quantidade de números faltando para fechar algum padrão do modo. */
export function closestPattern(
  card: Card,
  covered: ReadonlySet<number>,
  mode: GameMode,
  exclude: readonly PatternId[] = [],
): { pattern: PatternId; missing: number } | null {
  let best: { pattern: PatternId; missing: number } | null = null;
  for (const p of patternsFor(mode)) {
    if (exclude.includes(p)) continue;
    const missing = patternCells(card, p).filter((n) => !covered.has(n)).length;
    if (!best || missing < best.missing) best = { pattern: p, missing };
  }
  return best;
}

export type ClaimFailure = 'not-drawn' | 'incomplete' | 'already-won';

export interface ClaimResult {
  ok: boolean;
  /** Padrões novos conquistados (quando ok). */
  patterns: PatternId[];
  reason?: ClaimFailure;
  /** Números marcados na cartela que AINDA NÃO foram sorteados (tentativa de fraude/erro). */
  notDrawn?: number[];
  /** Quantos números faltam no padrão mais próximo. */
  missing?: number;
  closest?: PatternId;
  /** Já seria bingo se o jogador marcasse números já sorteados. */
  hasUnmarkedDrawn?: boolean;
  message: string;
}

/**
 * Validação oficial (antifraude) de um "BINGO!".
 *
 * - Só contam números que estão NA cartela, foram MARCADOS pelo jogador
 *   e foram SORTEADOS oficialmente na sala.
 * - Se `marked` for null, considera-se tudo que foi sorteado (marcação automática).
 * - Números marcados mas não sorteados invalidam o pedido.
 * - Padrões que o jogador já ganhou não contam de novo.
 */
export function evaluateClaim(
  card: Card,
  drawn: Iterable<number>,
  marked: Iterable<number> | null,
  mode: GameMode,
  alreadyWon: readonly PatternId[] = [],
): ClaimResult {
  const drawnSet = new Set(drawn);
  const nums = cardNumbers(card);
  const onCard = new Set(nums);
  const markedSet = marked === null ? drawnSet : new Set([...marked].filter((n) => onCard.has(n)));

  const notDrawn = [...markedSet].filter((n) => !drawnSet.has(n)).sort((a, b) => a - b);
  if (notDrawn.length > 0) {
    return {
      ok: false,
      patterns: [],
      reason: 'not-drawn',
      notDrawn,
      message: `Número(s) ainda não sorteado(s): ${notDrawn.map(ballLabel).join(', ')}. Desmarque-os.`,
    };
  }

  const covered = new Set(nums.filter((n) => markedSet.has(n) && drawnSet.has(n)));
  const completed = completedPatterns(card, covered, mode);
  const fresh = completed.filter((p) => !alreadyWon.includes(p));
  if (fresh.length > 0) {
    return {
      ok: true,
      patterns: fresh,
      message: `BINGO! ${fresh.map(patternLabel).join(' + ')}`,
    };
  }
  if (completed.length > 0) {
    return {
      ok: false,
      patterns: [],
      reason: 'already-won',
      message: 'Você já ganhou com esse padrão. Complete outro!',
    };
  }

  const closest = closestPattern(card, covered, mode, alreadyWon);
  const allDrawnCovered = new Set(nums.filter((n) => drawnSet.has(n)));
  const hasUnmarkedDrawn =
    marked !== null &&
    completedPatterns(card, allDrawnCovered, mode).some((p) => !alreadyWon.includes(p));
  const missing = closest?.missing ?? 0;
  return {
    ok: false,
    patterns: [],
    reason: 'incomplete',
    missing,
    closest: closest?.pattern,
    hasUnmarkedDrawn,
    message: hasUnmarkedDrawn
      ? 'Quase! Há números já sorteados que você não marcou.'
      : `Ainda não! Faltam ${missing} número${missing === 1 ? '' : 's'} (${closest ? patternLabel(closest.pattern) : ''}).`,
  };
}

/** Pronúncia das letras em pt-BR para o leitor de voz. */
export const LETTER_SPEECH: Record<Letter, string> = { B: 'Bê', I: 'Í', N: 'Êne', G: 'Gê', O: 'Ó' };

export function speechText(n: number): string {
  return `${LETTER_SPEECH[letterFor(n)]}, ${n}`;
}

/** Normaliza um código de sala digitado (maiúsculas, sem espaços). */
export function normalizeRoomCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 5;

export function isValidRoomCode(code: string): boolean {
  return /^[A-Z0-9]{4,6}$/.test(code);
}

export function isGameMode(m: unknown): m is GameMode {
  return GAME_MODES.includes(m as GameMode);
}
