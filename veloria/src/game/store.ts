import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Board, bumpUid, drop, nearestEmpty, firstEmpty, starterBoard, take, uid, idx } from './board';
import { GENERATORS, GeneratorId, ItemKey, key, parse, rollGenerator, sellValue, itemName } from './items';
import { QUESTS, questForStep, RestoreId } from './quests';
import { CASS_GIFT, CASS_IDLE, GIFT_LINES, IDLE_LINES, INSPECT, LetterId, Line, MEMORIES, SCRIPTS, ScriptId, STEP, TIERS } from './story';
import { GLIMMERS, GLIMMER_RESPAWN_MS, PLACES, V2 } from './layout';
import { sfx } from './audio';
import type { Request } from './requests';
import { neededChains } from './guide';

function buzz(p: number | number[]) {
  try {
    navigator.vibrate?.(p);
  } catch {
    // no haptics here
  }
}

export const MAX_ENERGY = 100;
export const ENERGY_MS = 20_000;
export const SATCHEL_SIZE = 10;
export const GIFTS_PER_DAY = 4;

export type Tab = 'explore' | 'merge' | 'story' | 'love' | 'satchel';
export type Focus = 'square' | 'garden' | 'bookshop' | 'tower' | 'tree' | 'alone' | 'canal' | null;
export type Look = 'rose' | 'moon' | 'ember';

interface Toast {
  id: number;
  text: string;
  item?: ItemKey;
  heart?: boolean;
}

interface Dialogue {
  id: ScriptId | 'inspect' | 'gift';
  lines: Line[];
  i: number;
}

interface BookState {
  open: boolean;
  view: 'chapters' | 'chapter' | 'letters' | 'letter' | 'end' | 'moments';
  chapter: number;
  page: number;
  letter?: LetterId;
}

interface Saved {
  step: number;
  board: Board;
  energy: number;
  energyAt: number;
  dew: number;
  satchel: (ItemKey | null)[];
  affection: number;
  gifts: { day: string; n: number };
  restored: Partial<Record<RestoreId, number>>;
  letters: LetterId[];
  lettersRead: LetterId[];
  inspected: string[];
  memories: ScriptId[];
  knowName: boolean;
  player: V2;
  glimmers: Record<string, number>;
  mergeTutorial: boolean;
  muted: boolean;
  delivered: string[];
  requests: Request[];
  heroName: string;
  look: Look;
  affC: number;
  knowCass: boolean;
  seenCg: string[];
}

interface Live {
  screen: 'title' | 'game';
  tab: Tab;
  dialogue: Dialogue | null;
  focus: Focus;
  vanish: number; // 0 visible .. 1 gone
  book: BookState;
  toasts: Toast[];
  fade: number; // full-screen white fade target 0..1
  selected: number | null;
  /** player is told to walk somewhere: set by the world on tap */
  walkTo: V2 | null;
  hint: string | null;
  near: string | null;
  himSaid: string | null;
  /** last board event, for animations: a spawn flying out of a generator, or a merge */
  fx: { kind: 'spawn' | 'merge'; uid: number; from: number; to: number; combo: number; t: number } | null;
  combo: { n: number; at: number };
  /** the big moment after an order is delivered */
  celebrate: { title: string; sub: string; t: number } | null;
}

interface Actions {
  begin(): void;
  closeBook(): void;
  openBook(view?: BookState['view'], chapter?: number): void;
  setBook(b: Partial<BookState>): void;
  setTab(t: Tab): void;
  play(id: ScriptId): void;
  say(lines: Line[], id?: Dialogue['id']): void;
  next(): void;
  choose(i: number): void;
  inspect(id: string): void;
  tapGenerator(i: number): boolean;
  dropCell(from: number, to: number): void;
  sell(i: number): void;
  store(i: number): void;
  unstore(slot: number): void;
  gift(i: number, to?: 'him' | 'cass'): void;
  setHero(name: string, look: Look): void;
  markCg(id: string): void;
  talkToCass(): void;
  deliver(questId: string): void;
  fulfil(requestId: number): void;
  topUpRequests(): void;
  collectGlimmer(id: string): void;
  tickEnergy(): void;
  buyEnergy(): void;
  toast(t: Omit<Toast, 'id'>): void;
  setSelected(i: number | null): void;
  setWalkTo(p: V2 | null): void;
  setNear(id: string | null): void;
  setPlayer(p: V2): void;
  readLetter(id: LetterId): void;
  sleepAgain(): void;
  playMemory(id: ScriptId): void;
  toggleMute(): void;
  finishMergeTutorial(): void;
  talkToHim(): void;
  resetSave(): void;
}

export type State = Saved & Live & Actions;

function fresh(): Saved {
  return {
    step: STEP.title,
    board: starterBoard(),
    energy: MAX_ENERGY,
    energyAt: Date.now(),
    dew: 40,
    satchel: new Array(SATCHEL_SIZE).fill(null),
    affection: 0,
    gifts: { day: '', n: 0 },
    restored: {},
    letters: [],
    lettersRead: [],
    inspected: [],
    memories: [],
    knowName: false,
    player: [...PLACES.wake] as V2,
    glimmers: {},
    mergeTutorial: false,
    muted: false,
    delivered: [],
    requests: [],
    heroName: '',
    look: 'rose',
    affC: 0,
    knowCass: false,
    seenCg: [],
  };
}

let toastId = 1;

const CELEBRATE: Record<string, string> = {
  spark: 'A Small Spark!',
  fountain: 'The Fountain Flows',
  garden: 'The Garden Blooms',
  bookshop: 'The Bookshop Wakes',
  bell: 'The Great Bell Rings',
  lanterns: 'Lanterns on the Water',
  festival: 'The Festival Begins',
};

/** put her name into a script */
function personalise(lines: Line[], name: string): Line[] {
  const n = name || 'Dreamer';
  const fix = (t: string) => t.replace(/\{name\}/g, n);
  return lines.map((l) => ({
    ...l,
    text: fix(l.text),
    choices: l.choices?.map((c) => ({ ...c, text: fix(c.text), reply: c.reply ? personalise(c.reply, n) : undefined })),
  }));
}
const today = () => new Date().toISOString().slice(0, 10);

export function timeLevel(restored: Saved['restored']): number {
  return (['clock', 'fountain', 'garden', 'bookshop', 'bell'] as RestoreId[]).filter((r) => restored[r]).length;
}

export function tierOf(aff: number) {
  let t = TIERS[0];
  let i = 0;
  TIERS.forEach((x, j) => {
    if (aff >= x.at) {
      t = x;
      i = j;
    }
  });
  const nextAt = TIERS[i + 1]?.at ?? 100;
  return { ...t, index: i, nextAt, progress: Math.min(1, (aff - t.at) / Math.max(1, nextAt - t.at)) };
}

export const useGame = create<State>()(
  persist(
    (set, get) => {
      /** a new order is waiting: go straight to the board for it */
      const toBoard = () =>
        setTimeout(() => {
          const st = get();
          if (st.dialogue || st.book.open || st.screen !== 'game') return;
          set({ tab: 'merge', selected: null });
          sfx('tab');
        }, 700);

      /** after a script ends */
      const onEnd = (id: Dialogue['id']) => {
        const s = get();
        switch (id) {
          case 'wake':
            set({ step: STEP.explore, hint: 'Wander the silent streets. Someone is waiting at the clock tower.' });
            break;
          case 'meet':
            set({ step: STEP.q1, hint: null, focus: null });
            toBoard();
            break;
          case 'q1_done':
            set({ step: STEP.q2, focus: null });
            toBoard();
            break;
          case 'q2_done':
            set({ step: STEP.q3, focus: null });
            toBoard();
            break;
          case 'q3_done':
            set({ step: STEP.ending1 });
            setTimeout(() => get().play('ending1'), 600);
            break;
          case 'wake2':
            set({ step: STEP.q4, focus: null });
            toBoard();
            break;
          case 'q4_done':
            set({ step: STEP.q5, focus: null });
            toBoard();
            break;
          case 'wake3':
            set({ step: STEP.q6, focus: null });
            toBoard();
            break;
          case 'q6_done':
            set({ step: STEP.q7, focus: null });
            toBoard();
            break;
          case 'mem_boats':
          case 'mem_ledge':
          case 'mem_almost':
          case 'mem_lamp':
            if (!s.memories.includes(id)) set({ memories: [...s.memories, id] });
            set({ focus: null });
            break;
          default:
            set({ focus: null });
        }
      };

      const runAction = (a: string) => {
        const s = get();
        if (a === 'clockStart') {
          set({ restored: { ...s.restored, clock: Date.now() }, focus: 'tower' });
          sfx('restore');
          setTimeout(() => get().focus === 'tower' && set({ focus: null }), 5200);
        } else if (a === 'follow') {
          set({ focus: null });
        } else if (a === 'knowName') {
          set({ knowName: true });
        } else if (a === 'knowCass') {
          set({ knowCass: true });
        } else if (a.startsWith('letter:')) {
          const id = a.slice(7) as LetterId;
          if (!s.letters.includes(id)) {
            set({ letters: [...s.letters, id] });
            get().toast({ text: 'A letter has been added to your book' });
            sfx('letter');
          }
        } else if (a === 'vanish') {
          set({ vanish: 1 });
          sfx('vanish');
        } else if (a === 'aloneShot') {
          set({ focus: 'alone', fade: 0 });
        } else if (a === 'endChapter1') {
          setTimeout(() => {
            set({ fade: 1 });
            setTimeout(() => {
              set({ step: STEP.ch1End, focus: null, book: { open: true, view: 'end', chapter: 0, page: 0 } });
              set({ fade: 0 });
            }, 1400);
          }, 900);
        } else if (a === 'endChapter2') {
          setTimeout(() => {
            set({ step: STEP.ch2End, focus: null, book: { open: true, view: 'end', chapter: 1, page: 0 } });
          }, 1200);
        } else if (a === 'endChapter3') {
          setTimeout(() => {
            set({ fade: 1 });
            setTimeout(() => set({ step: STEP.ch3End, focus: null, fade: 0, book: { open: true, view: 'end', chapter: 2, page: 0 } }), 1300);
          }, 900);
        }
      };

      return {
        ...fresh(),
        screen: 'title',
        tab: 'explore',
        dialogue: null,
        focus: null,
        vanish: 0,
        book: { open: false, view: 'chapters', chapter: 0, page: 0 },
        toasts: [],
        fade: 0,
        selected: null,
        walkTo: null,
        hint: null,
        near: null,
        himSaid: null,
        fx: null,
        combo: { n: 0, at: 0 },
        celebrate: null,

        begin() {
          const s = get();
          set({ screen: 'game', tab: 'explore' });
          if (s.step === STEP.title) {
            set({ step: STEP.prologue, book: { open: true, view: 'chapter', chapter: 0, page: 0 } });
          } else if (s.step === STEP.wake) {
            get().play('wake');
          } else if (s.step === STEP.ending1) {
            get().play('ending1');
          } else if (s.step === STEP.ch1End) {
            set({ book: { open: true, view: 'end', chapter: 0, page: 0 } });
          } else if (s.step === STEP.explore) {
            set({ hint: 'Wander the silent streets. Someone is waiting at the clock tower.' });
          } else if (s.step === STEP.wake2) {
            set({ focus: 'tree' });
            setTimeout(() => get().play('wake2'), 1200);
          } else if (s.step === STEP.wake3) {
            setTimeout(() => get().play('wake3'), 900);
          } else if (s.step === STEP.ch2End) {
            set({ book: { open: true, view: 'end', chapter: 1, page: 0 } });
          } else {
            // a delivered order whose scene was interrupted by closing the game
            const q = questForStep(s.step);
            if (q && s.delivered.includes(q.id)) setTimeout(() => get().play(q.after), 1000);
          }
        },

        openBook(view = 'chapters', chapter = 0) {
          sfx('page');
          set({ book: { open: true, view, chapter, page: 0 } });
        },
        setBook(b) {
          set({ book: { ...get().book, ...b } });
        },
        closeBook() {
          const s = get();
          set({ book: { ...s.book, open: false } });
          if (s.step === STEP.prologue) {
            set({ step: STEP.wake, player: [...PLACES.wake] as V2, fade: 1 });
            setTimeout(() => set({ fade: 0 }), 300);
            setTimeout(() => get().play('wake'), 1200);
          }
        },

        setTab(t) {
          if (get().dialogue) return;
          sfx('tab');
          if (t === 'story') {
            get().openBook('chapters');
            return;
          }
          set({ tab: t, selected: null });
          if (t === 'merge') get().topUpRequests();
        },

        play(id) {
          get().say(SCRIPTS[id], id);
        },
        say(raw, id = 'inspect') {
          const lines = personalise(raw, get().heroName);
          set({ dialogue: { id, lines, i: 0 }, tab: 'explore' });
          const first = lines[0];
          if (first?.action) runAction(first.action);
          sfx('blip');
        },
        next() {
          const d = get().dialogue;
          if (!d) return;
          const cur = d.lines[d.i];
          if (cur?.choices) return;
          const i = d.i + 1;
          if (i >= d.lines.length) {
            set({ dialogue: null });
            onEnd(d.id);
            return;
          }
          set({ dialogue: { ...d, i } });
          const ln = d.lines[i];
          if (ln.action) runAction(ln.action);
          sfx('blip');
        },
        choose(ci) {
          const d = get().dialogue;
          if (!d) return;
          const cur = d.lines[d.i];
          const c = cur?.choices?.[ci];
          if (!c) return;
          const lines = d.lines.slice();
          lines.splice(d.i, 1, { who: 'you', text: c.text }, ...(c.reply ?? []));
          if (c.aff) {
            if (c.to === 'cass') set({ affC: Math.min(100, get().affC + c.aff) });
            else set({ affection: Math.min(100, get().affection + c.aff) });
            if (c.tone === 'heart' || c.tone === 'spicy') sfx('heart');
            const who = c.to === 'cass' ? (get().knowCass ? 'Cassian' : 'The lamplighter') : get().knowName ? 'Lucien' : 'He';
            get().toast({ text: c.tone === 'spicy' ? `${who} won't forget that.` : c.aff >= 3 ? `${who} will remember that.` : `${who} noticed.`, heart: true });
          }
          sfx('choose');
          set({ dialogue: { ...d, lines } });
          // jump past "your" spoken line straight to his reply
          // skip straight past her echoed line to his answer
          get().next();
        },

        inspect(id) {
          const s = get();
          const lvl = timeLevel(s.restored);
          let text = INSPECT[id];
          if (id === 'fountain' && s.restored.fountain) text = INSPECT.fountain_alive;
          if (id === 'garden' && s.restored.garden) text = INSPECT.garden_alive;
          if (id === 'bookshop' && s.restored.bookshop) text = INSPECT.bookshop_alive;
          if (id === 'bird' && lvl >= 3) text = 'The sparrow is gone. Somewhere above the rooftops, it is very busy being a sparrow.';
          if (id === 'canal' && lvl >= 1) text = 'The paper boat has begun, very slowly, to drift towards the bridge.';
          if (id === 'lamp' && lvl >= 2) text = 'The flame dances now, warm and a little vain about it.';
          if (id === 'tree' && s.letters.includes('roots')) text = 'The blossom tree. You could swear it leans, very slightly, towards the city.';
          const lines: Line[] = [{ who: 'narr', text }];
          if (id === 'tree' && !s.letters.includes('roots')) lines[0].action = 'letter:roots';
          if (!s.inspected.includes(id)) set({ inspected: [...s.inspected, id] });
          get().say(lines, 'inspect');
        },

        tapGenerator(i) {
          const s = get();
          const c = s.board[i];
          if (!c || c.kind !== 'gen' || c.frozen) return false;
          const to = nearestEmpty(s.board, i);
          if (to < 0) {
            get().toast({ text: 'The board is full. Merge something, or remove an item.' });
            sfx('deny');
            return false;
          }
          const prefer = neededChains(s.board, questForStep(s.step)).find((ch) => GENERATORS[c.gen as GeneratorId].yields.some((y) => y.chain === ch));
          const item = rollGenerator(c.gen as GeneratorId, Math.random(), Math.random(), prefer);
          const board = s.board.slice();
          const id = uid();
          board[to] = { kind: 'item', item, uid: id };
          set({ board, fx: { kind: 'spawn', uid: id, from: i, to, combo: 0, t: Date.now() } });
          sfx('spawn');
          buzz(8);
          return true;
        },

        dropCell(from, to) {
          const s = get();
          const { board, res } = drop(s.board, from, to);
          if (res.type === 'none') return;
          set({ board, selected: to });
          if (res.type === 'merge') {
            const now = Date.now();
            const n = now - s.combo.at < 2600 ? s.combo.n + 1 : 1;
            const c = board[to];
            set({ combo: { n, at: now }, fx: { kind: 'merge', uid: c ? c.uid : 0, from, to, combo: n, t: now } });
            sfx('merge', parse(res.result).level + Math.min(4, n - 1));
            buzz(n >= 3 ? [12, 30, 12] : 14);
            if (res.thawed.length) setTimeout(() => sfx('thaw'), 180);
            // every third merge in a row drops a little bonus beside it
            if (n % 3 === 0) {
              const b2 = get().board.slice();
              const at = nearestEmpty(b2, to);
              if (at >= 0) {
                const gen = ['bloom', 'clock', 'crystal'][Math.floor(Math.random() * 3)] as 'bloom';
                const bid = uid();
                b2[at] = { kind: 'item', item: key(gen, n >= 6 ? 2 : 1), uid: bid };
                setTimeout(() => {
                  set({ board: b2.map((x, k) => (k === at && !get().board[at] ? x : get().board[k])), fx: { kind: 'spawn', uid: bid, from: to, to: at, combo: n, t: Date.now() } });
                  sfx('collect');
                }, 260);
              }
            }
          } else sfx('place');
        },

        sell(i) {
          const s = get();
          const c = s.board[i];
          if (!c || c.kind !== 'item' || c.frozen) return;
          const board = s.board.slice();
          board[i] = null;
          set({ board, dew: s.dew + sellValue(c.item), selected: null });
          sfx('coin');
        },

        store(i) {
          const s = get();
          const c = s.board[i];
          if (!c || c.kind !== 'item' || c.frozen) return;
          const slot = s.satchel.findIndex((x) => !x);
          if (slot < 0) {
            get().toast({ text: 'Your satchel is full.' });
            return;
          }
          const board = s.board.slice();
          board[i] = null;
          const satchel = s.satchel.slice();
          satchel[slot] = c.item;
          set({ board, satchel, selected: null });
          sfx('place');
        },

        unstore(slot) {
          const s = get();
          const it = s.satchel[slot];
          if (!it) return;
          const to = firstEmpty(s.board);
          if (to < 0) {
            get().toast({ text: 'The board is full.' });
            return;
          }
          const board = s.board.slice();
          board[to] = { kind: 'item', item: it, uid: uid() };
          const satchel = s.satchel.slice();
          satchel[slot] = null;
          set({ board, satchel });
          sfx('spawn');
        },

        gift(i, to = 'him') {
          const s = get();
          const c = s.board[i];
          if (!c || c.kind !== 'item' || c.frozen) return;
          if (s.step < STEP.q1) return;
          const g = s.gifts.day === today() ? s.gifts : { day: today(), n: 0 };
          if (g.n >= GIFTS_PER_DAY) {
            get().toast({ text: 'He has had enough presents for one night. He insists.' });
            return;
          }
          const { chain, level } = parse(c.item);
          const mult = chain === 'ink' ? 2 : chain === 'bloom' ? 1.5 : 1;
          const gain = Math.max(1, Math.round(level * mult));
          const board = s.board.slice();
          board[i] = null;
          if (to === 'cass') {
            set({ board, affC: Math.min(100, s.affC + gain), gifts: { day: g.day, n: g.n + 1 }, selected: null });
            get().toast({ text: `You gave Cassian a ${itemName(c.item)}  ·  +${gain} affection`, heart: true });
            get().say([{ who: 'cass', text: CASS_GIFT[Math.floor(Math.random() * CASS_GIFT.length)] }], 'gift');
            sfx('heart');
            return;
          }
          set({ board, affection: Math.min(100, s.affection + gain), gifts: { day: g.day, n: g.n + 1 }, selected: null });
          const lines = GIFT_LINES[chain];
          set({ himSaid: lines[Math.floor(Math.random() * lines.length)] });
          get().toast({ text: `You gave Lucien a ${itemName(c.item)}  ·  +${gain} affection`, heart: true });
          sfx('heart');
        },

        deliver(qid) {
          const s = get();
          const q = QUESTS.find((x) => x.id === qid);
          if (!q || questForStep(s.step)?.id !== qid) return;
          const board = take(s.board, q.requires);
          if (!board) return;
          const restored = { ...s.restored };
          if (q.restores) restored[q.restores] = Date.now() + 1600;
          set({
            board,
            dew: s.dew + q.reward.dew,
            energy: Math.min(MAX_ENERGY + 50, s.energy + q.reward.energy),
            delivered: [...s.delivered, qid],
            tab: 'explore',
            focus: q.place,
            restored,
            selected: null,
          });
          sfx('quest');
          buzz([30, 60, 30]);
          if (q.restores) setTimeout(() => sfx('restore'), 1500);
          const lvl = timeLevel(restored);
          set({
            mergeTutorial: true,
            celebrate: { title: CELEBRATE[q.restores ?? 'spark'], sub: lvl ? `Veloria awakens · ${lvl} of 5` : q.title, t: Date.now() },
          });
          setTimeout(() => set({ celebrate: null }), 3000);
          if (q.id === 'q4') {
            // the writing desk wakes with the bookshop, if it has not already
            const b = get().board.map((c) => (c && c.kind === 'gen' && c.gen === 'desk' ? { ...c, frozen: false } : c));
            set({ board: b });
          }
          setTimeout(() => get().play(q.after), q.restores ? 3300 : 500);
        },

        fulfil(rid) {
          const s = get();
          const r = s.requests.find((x) => x.id === rid);
          if (!r) return;
          const board = take(s.board, r.items);
          if (!board) return;
          set({
            board,
            dew: s.dew + r.reward.dew,
            energy: Math.min(MAX_ENERGY + 50, s.energy + r.reward.energy),
            affection: Math.min(100, s.affection + r.reward.aff),
            requests: s.requests.filter((x) => x.id !== rid),
            selected: null,
          });
          sfx('quest');
          buzz([20, 40, 20]);
          get().toast({ text: `+${r.reward.dew} dewdrops · +${r.reward.energy} energy · +${r.reward.aff} affection`, heart: true });
          setTimeout(() => get().topUpRequests(), 700);
        },

        topUpRequests() {
          // side requests are switched off: the game keeps to the story order
        },

        collectGlimmer(id) {
          const s = get();
          if ((s.glimmers[id] ?? 0) > Date.now()) return;
          const g = GLIMMERS.find((x) => x.id === id);
          if (!g) return;
          const level = Math.random() < 0.25 ? 2 : 1;
          const item = key(g.chain, level);
          const to = firstEmpty(s.board);
          const board = s.board.slice();
          if (to >= 0) board[to] = { kind: 'item', item, uid: uid() };
          set({
            board,
            energy: Math.min(MAX_ENERGY + 50, s.energy + 3),
            glimmers: { ...s.glimmers, [id]: Date.now() + GLIMMER_RESPAWN_MS },
          });
          get().toast({ text: to >= 0 ? `${itemName(item)} added to your board` : 'Board full — the light slips away.', item });
          sfx('collect');
        },

        tickEnergy() {
          const s = get();
          const now = Date.now();
          if (s.energy >= MAX_ENERGY) {
            if (now - s.energyAt > ENERGY_MS) set({ energyAt: now });
            return;
          }
          const n = Math.floor((now - s.energyAt) / ENERGY_MS);
          if (n > 0) set({ energy: Math.min(MAX_ENERGY, s.energy + n), energyAt: s.energyAt + n * ENERGY_MS });
        },

        buyEnergy() {
          const s = get();
          if (s.dew < 25) {
            get().toast({ text: 'You need 25 dewdrops. Sell items you no longer need.' });
            sfx('deny');
            return;
          }
          set({ dew: s.dew - 25, energy: s.energy + 40 });
          sfx('collect');
        },

        toast(t) {
          const id = toastId++;
          set({ toasts: [...get().toasts, { ...t, id }].slice(-3) });
          setTimeout(() => set({ toasts: get().toasts.filter((x) => x.id !== id) }), 2800);
        },
        setSelected(i) {
          set({ selected: i });
        },
        setWalkTo(p) {
          set({ walkTo: p });
        },
        setNear(id) {
          if (get().near !== id) set({ near: id });
        },
        setPlayer(p) {
          set({ player: p });
        },
        readLetter(id) {
          const s = get();
          sfx('page');
          set({ book: { ...s.book, open: true, view: 'letter', letter: id } });
          if (!s.lettersRead.includes(id)) set({ lettersRead: [...s.lettersRead, id] });
        },
        sleepAgain() {
          const s = get();
          if (s.step === STEP.ch2End) {
            set({ book: { ...s.book, open: false }, fade: 1, vanish: 0 });
            setTimeout(() => {
              set({ step: STEP.wake3, player: [...PLACES.wake] as V2, focus: null, energy: Math.max(get().energy, 80), requests: [] });
              setTimeout(() => set({ fade: 0 }), 500);
              setTimeout(() => get().play('wake3'), 1600);
            }, 1300);
            return;
          }
          if (s.step !== STEP.ch1End) return;
          set({ book: { ...s.book, open: false }, fade: 1, vanish: 0 });
          setTimeout(() => {
            const board = get().board.map((c) => (c && c.kind === 'gen' && c.gen === 'desk' ? { ...c, frozen: false } : c));
            set({ step: STEP.wake2, player: [...PLACES.wake] as V2, board, focus: 'tree', energy: Math.max(get().energy, 60) });
            setTimeout(() => set({ fade: 0 }), 500);
            setTimeout(() => get().play('wake2'), 2200);
          }, 1300);
        },
        setHero(name, look) {
          set({ heroName: name.trim().slice(0, 18), look });
        },
        markCg(id) {
          if (!get().seenCg.includes(id)) set({ seenCg: [...get().seenCg, id] });
        },
        talkToCass() {
          const s = get();
          if (s.dialogue) return;
          const line = CASS_IDLE[Math.floor(Math.random() * CASS_IDLE.length)];
          get().say(Math.random() < 0.3 ? SCRIPTS.idle_cass : [{ who: 'cass', text: line }], 'gift');
        },
        playMemory(id) {
          const m = MEMORIES.find((x) => x.id === id);
          const s = get();
          if (!m || (m.who === 'cass' ? s.affC : s.affection) < m.at || s.step < m.step) return;
          set({ tab: 'explore' });
          get().play(id);
        },
        toggleMute() {
          set({ muted: !get().muted });
        },
        finishMergeTutorial() {
          set({ mergeTutorial: true });
        },
        talkToHim() {
          const s = get();
          if (s.step === STEP.explore) {
            get().play('meet');
            return;
          }
          if (s.himSaid) {
            const said = s.himSaid;
            set({ himSaid: null });
            get().say([{ who: 'him', text: said }], 'gift');
            return;
          }
          const line = IDLE_LINES[Math.floor(Math.random() * IDLE_LINES.length)];
          const base = s.step <= STEP.q3 ? SCRIPTS.idle_ch1 : s.step < STEP.ch2End ? SCRIPTS.idle_ch2 : SCRIPTS.idle_free;
          get().say(Math.random() < 0.5 ? base : [{ who: 'him', text: line }], 'gift');
        },
        resetSave() {
          try {
            localStorage.removeItem('veloria-save-v1');
          } catch {
            // storage unavailable: nothing saved to forget
          }
          location.reload();
        },
      };
    },
    {
      name: 'veloria-save-v1',
      version: 1,
      partialize: (s) => {
        const out: Partial<Saved> = {};
        (Object.keys(fresh()) as (keyof Saved)[]).forEach((k) => ((out as Record<string, unknown>)[k] = s[k]));
        return out as Saved;
      },
      onRehydrateStorage: () => (s) => {
        if (s) {
          bumpUid(s.board);
          // the simple game has no frosted tiles or side requests
          s.board = s.board.map((c) => (c && c.frozen ? { ...c, frozen: false } : c));
          s.requests = [];
          // resume mid-script safely: restart the step's opening state
          if (s.step === STEP.prologue) s.step = STEP.title;
        }
      },
    },
  ),
);

/** fraction of required quest items present on the board */
export function questReady(board: Board, requires: ItemKey[]): boolean[] {
  const pool = board.slice();
  return requires.map((it) => {
    const i = pool.findIndex((c) => c && c.kind === 'item' && !c.frozen && c.item === it);
    if (i < 0) return false;
    pool[i] = null;
    return true;
  });
}

export { idx };
