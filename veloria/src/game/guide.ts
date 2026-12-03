import { Board } from './board';
import { ChainId, GENERATORS, GeneratorId, ItemKey, nextOf, parse } from './items';
import { Quest } from './quests';

/** Which order items are still missing from the board, by chain and level. */
export function missing(board: Board, quest: Quest | undefined): { chain: ChainId; level: number }[] {
  if (!quest) return [];
  const pool = board.slice();
  const out: { chain: ChainId; level: number }[] = [];
  for (const it of quest.requires) {
    const i = pool.findIndex((c) => c && c.kind === 'item' && !c.frozen && c.item === it);
    if (i >= 0) pool[i] = null;
    else out.push(parse(it));
  }
  return out;
}

/** The highest level of a chain on the board, up to `cap` (0 if none). */
export function bestLevel(board: Board, chain: ChainId, cap: number): number {
  let best = 0;
  for (const c of board) {
    if (!c || c.kind !== 'item' || c.frozen) continue;
    const p = parse(c.item);
    if (p.chain === chain && p.level <= cap && p.level > best) best = p.level;
  }
  return best;
}

/** chains the current order still needs, most urgent first */
export function neededChains(board: Board, quest: Quest | undefined): ChainId[] {
  return missing(board, quest).map((m) => m.chain);
}

export type Hint =
  | { kind: 'deliver' }
  | { kind: 'merge'; a: number; b: number; item: ItemKey }
  | { kind: 'gen'; i: number }
  | null;

function pairs(board: Board) {
  const byItem = new Map<ItemKey, number[]>();
  board.forEach((c, i) => {
    if (c && c.kind === 'item' && !c.frozen) {
      const l = byItem.get(c.item) ?? [];
      l.push(i);
      byItem.set(c.item, l);
    }
  });
  return byItem;
}

/**
 * The single most useful next move: deliver if the order is ready, else merge
 * a pair towards what the order needs, else tap the generator that makes it.
 */
export function bestHint(board: Board, quest: Quest | undefined): Hint {
  const need = missing(board, quest);
  if (quest && !need.length) return { kind: 'deliver' };
  const byItem = pairs(board);
  // merges that climb a needed chain, highest first (closest to done)
  let best: Hint = null;
  let bestScore = -1;
  for (const [item, cells] of byItem) {
    if (cells.length < 2) continue;
    const { chain, level } = parse(item);
    const want = need.find((m) => m.chain === chain && level < m.level);
    if (!want) continue;
    const score = level * 10 + (want ? 5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = { kind: 'merge', a: cells[0], b: cells[1], item };
    }
  }
  if (best) return best;
  // otherwise the generator that makes the first thing still needed
  for (const m of need) {
    const gi = board.findIndex((c) => c && c.kind === 'gen' && !c.frozen && GENERATORS[c.gen as GeneratorId].yields.some((y) => y.chain === m.chain));
    if (gi >= 0) return { kind: 'gen', i: gi };
  }
  // nothing needed: any merge at all keeps the board tidy
  for (const [item, cells] of byItem) if (cells.length >= 2 && nextOf(item)) return { kind: 'merge', a: cells[0], b: cells[1], item };
  return null;
}
