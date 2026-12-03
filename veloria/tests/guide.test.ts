import { describe, expect, it } from 'vitest';
import { bestHint, bestLevel, missing } from '../src/game/guide';
import { CELLS, Board } from '../src/game/board';
import { QUESTS } from '../src/game/quests';
import { rollGenerator } from '../src/game/items';

const empty = (): Board => new Array(CELLS).fill(null);
const it2 = (item: string, uid: number) => ({ kind: 'item' as const, item: item as `bloom:${number}`, uid });
const q1 = QUESTS[0]; // a Rosebud (bloom:3)

describe('guidance', () => {
  it('points at the generator when there is nothing to merge', () => {
    const b = empty();
    b[5] = { kind: 'gen', gen: 'cart', uid: 1 };
    expect(bestHint(b, q1)).toEqual({ kind: 'gen', i: 5 });
  });
  it('points at a pair that climbs towards the order', () => {
    const b = empty();
    b[5] = { kind: 'gen', gen: 'cart', uid: 1 };
    b[8] = it2('crystal:1', 2);
    b[9] = it2('crystal:1', 3);
    b[10] = it2('bloom:2', 4);
    b[11] = it2('bloom:2', 5);
    expect(bestHint(b, q1)).toMatchObject({ kind: 'merge', item: 'bloom:2' });
  });
  it('says deliver when the order is ready', () => {
    const b = empty();
    b[3] = it2('bloom:3', 1);
    expect(bestHint(b, q1)).toEqual({ kind: 'deliver' });
    expect(missing(b, q1)).toEqual([]);
  });
  it('tracks how far up the recipe you are', () => {
    const b = empty();
    b[3] = it2('bloom:2', 1);
    expect(bestLevel(b, 'bloom', 3)).toBe(2);
  });
  it('generators mostly give what the order needs', () => {
    expect(rollGenerator('tinker', 0.1, 0.5, 'key')).toBe('key:1');
    expect(rollGenerator('tinker', 0.1, 0.5)).toBe('clock:1');
  });
});
