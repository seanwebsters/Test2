import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { bestHint, bestLevel, Hint, missing } from '../game/guide';
import { useGame, questReady } from '../game/store';
import { COLS } from '../game/board';
import { GeneratorId, GENERATORS, itemLore, itemName, key, nextOf, parse, CHAINS, ItemKey } from '../game/items';
import { questForStep } from '../game/quests';
import { STEP } from '../game/story';
import { ItemIcon, GenIcon } from './ItemIcon';
import { Sprig } from './Icons';
import { unlockAudio } from '../game/audio';

const seen = new Set<number>();

interface Drag {
  from: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  moved: boolean;
  item?: ItemKey;
  gen?: boolean;
}

export function MergeScreen() {
  const board = useGame((s) => s.board);
  const step = useGame((s) => s.step);
  const selected = useGame((s) => s.selected);
  const fx = useGame((s) => s.fx);
  // the drag lives in a ref so moving a finger never re-renders the board
  const dragRef = useRef<Drag | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [burst, setBurst] = useState<{ i: number; k: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLElement | null>(null);
  const delivered = useGame((s) => s.delivered);
  const tutorial = !useGame((s) => s.mergeTutorial);
  const q = questForStep(step);
  const quest = q && !delivered.includes(q.id) ? q : undefined;
  const hint = quest || step >= STEP.q1 ? bestHint(board, quest) : null;
  // hints show at once while learning, otherwise after a few idle seconds
  const [idle, setIdle] = useState(false);
  const idleT = useRef<number>(0);
  const poke = () => {
    setIdle(false);
    clearTimeout(idleT.current);
    idleT.current = window.setTimeout(() => setIdle(true), 4500);
  };
  useEffect(() => {
    poke();
    return () => clearTimeout(idleT.current);
  }, []);
  const showHint = !!hint && (tutorial || idle) && dragFrom === null;
  const hand = useHand(rootRef, showHint ? hint : null, board);

  useEffect(() => {
    // the first render marks everything already on the board as seen
    board.forEach((c) => c && seen.add(c.uid));
  });

  const cellEl = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('[data-cell]') as HTMLElement | null;

  const setHover = (el: HTMLElement | null, d: Drag) => {
    if (hoverRef.current === el) return;
    hoverRef.current?.classList.remove('hover', 'can-merge');
    hoverRef.current = el;
    if (!el) return;
    const c = useGame.getState().board[Number(el.dataset.cell)];
    const merge = c && c.kind === 'item' && !!d.item && c.item === d.item && !!nextOf(c.item) && Number(el.dataset.cell) !== d.from;
    el.classList.add(merge ? 'can-merge' : 'hover');
  };

  const onDown = (e: React.PointerEvent, i: number) => {
    unlockAudio();
    const c = board[i];
    poke();
    const st = useGame.getState();
    // tap an item, then tap an empty space to move it there
    if (!c && st.selected !== null && st.board[st.selected]?.kind === 'item') {
      st.dropCell(st.selected, i);
      st.setSelected(null);
      return;
    }
    if (!c || c.frozen) {
      if (c?.frozen) st.setSelected(i);
      return;
    }
    // capture on the whole screen so the drag survives leaving the cell
    rootRef.current?.setPointerCapture?.(e.pointerId);
    dragRef.current = { from: i, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, item: c.kind === 'item' ? c.item : undefined, gen: c.kind === 'gen' };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 6) {
      d.moved = true;
      setDragFrom(d.from);
    }
    if (d.moved) {
      if (ghostRef.current) ghostRef.current.style.transform = `translate(${d.x}px, ${d.y}px) translate(-50%, -62%) scale(1.12)`;
      setHover(cellEl(e.clientX, e.clientY), d);
    }
  };
  const onUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    const s = useGame.getState();
    if (!d.moved) {
      const c = board[d.from];
      const prev = s.selected !== null ? s.board[s.selected] : null;
      // tap one item, then tap its twin: they merge
      if (c?.kind === 'item' && prev?.kind === 'item' && s.selected !== d.from && prev.item === c.item && nextOf(c.item)) {
        const before = s.board[d.from];
        s.dropCell(s.selected!, d.from);
        if (useGame.getState().board[d.from] !== before) setBurst({ i: d.from, k: Date.now() });
      } else {
        if (c?.kind === 'gen') s.tapGenerator(d.from);
        s.setSelected(d.from);
      }
    } else {
      const el = cellEl(e.clientX, e.clientY);
      const to = el ? Number(el.dataset.cell) : null;
      if (to !== null && to !== d.from) {
        const before = s.board[to];
        const wasMerge = before && before.kind === 'item' && d.item && before.item === d.item;
        s.dropCell(d.from, to);
        if (wasMerge && useGame.getState().board[to] !== before) setBurst({ i: to, k: Date.now() });
      }
    }
    hoverRef.current?.classList.remove('hover', 'can-merge');
    hoverRef.current = null;
    setDragFrom(null);
  };
  const dragItem = dragFrom !== null ? board[dragFrom] : null;

  const sel = selected !== null ? board[selected] : null;

  return (
    <div className="merge-screen" ref={rootRef} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => {
        dragRef.current = null;
        setDragFrom(null);
      }}>
      <div className="merge-head">
        <Sprig />
        <div className="pill-title">Merge</div>
        <Sprig flip />
      </div>

      <Orders />
      {tutorial && quest && <Coach hint={hint} board={board} />}

      <div className="board-wrap">
        <div className="board" ref={gridRef} style={{ gridTemplateColumns: `repeat(${COLS}, 1fr)` }}>
          {board.map((c, i) => {
            const isNew = c && !seen.has(c.uid);
            const dragging = dragFrom === i;
            const isQuest = c?.kind === 'item' && !c.frozen && quest?.requires.includes(c.item);
            const hinted = showHint && hint && ((hint.kind === 'merge' && (hint.a === i || hint.b === i)) || (hint.kind === 'gen' && hint.i === i));
            const fresh = fx && c && fx.uid === c.uid && Date.now() - fx.t < 900 ? fx : null;
            const fly = fresh?.kind === 'spawn' ? { '--dc': (fresh.from % COLS) - (i % COLS), '--dr': Math.floor(fresh.from / COLS) - Math.floor(i / COLS) } : undefined;
            return (
              <div
                key={i}
                data-cell={i}
                className={`cell ${c?.frozen ? 'frozen' : ''} ${selected === i ? 'sel' : ''} ${hinted ? 'hinted' : ''}`}
                onPointerDown={(e) => onDown(e, i)}
              >
                {c && !dragging && (
                  <div
                    key={c.uid}
                    className={`piece ${fresh?.kind === 'spawn' ? 'fly' : fresh?.kind === 'merge' ? 'merged' : isNew ? 'pop' : 'land'} ${c.kind === 'gen' ? 'gen' : ''}`}
                    style={fly as React.CSSProperties | undefined}
                  >
                    {c.kind === 'item' ? <ItemIcon item={c.item} size={64} /> : <GenIcon gen={c.gen} size={64} />}
                    {c.kind === 'item' && !c.frozen && <span className="lvl">{parse(c.item).level}</span>}
                    {isQuest && <span className="quest-dot" />}
                    {c.kind === 'gen' && !c.frozen && <span className="gen-badge">tap</span>}
                  </div>
                )}
                {burst?.i === i && <div key={burst.k} className="merge-burst" />}
                {fresh?.kind === 'merge' && fresh.combo >= 2 && (
                  <div key={`c${fresh.t}`} className="combo">
                    Combo ×{fresh.combo}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div
          className="ghost"
          ref={ghostRef}
          style={{ display: dragItem ? 'block' : 'none', transform: dragRef.current ? `translate(${dragRef.current.x}px, ${dragRef.current.y}px) translate(-50%, -62%) scale(1.12)` : undefined }}
        >
          {dragItem?.kind === 'item' ? <ItemIcon item={dragItem.item} size={64} /> : dragItem?.kind === 'gen' ? <GenIcon gen={dragItem.gen as GeneratorId} size={64} /> : null}
        </div>
      </div>

      {!(tutorial && quest) && <InfoBar sel={sel} idx={selected} />}
      {hand && <div className={`hand ${hand.kind}`} style={hand.style as React.CSSProperties} aria-hidden />}
    </div>
  );
}

/** where the pointing hand goes, measured from the cells on screen */
function useHand(root: React.RefObject<HTMLDivElement | null>, hint: Hint, board: unknown) {
  const [hand, setHand] = useState<{ kind: string; style: Record<string, string> } | null>(null);
  useLayoutEffect(() => {
    const r = root.current;
    if (!r || !hint) {
      setHand(null);
      return;
    }
    const base = r.getBoundingClientRect();
    const at = (el: Element | null) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left - base.left + b.width / 2, y: b.top - base.top + b.height / 2 };
    };
    if (hint.kind === 'deliver') {
      const p = at(r.querySelector('.order-card.story .deliver'));
      setHand(p ? { kind: 'tap', style: { left: `${p.x}px`, top: `${p.y}px` } } : null);
    } else if (hint.kind === 'gen') {
      const p = at(r.querySelector(`[data-cell="${hint.i}"]`));
      setHand(p ? { kind: 'tap', style: { left: `${p.x}px`, top: `${p.y}px` } } : null);
    } else {
      const a = at(r.querySelector(`[data-cell="${hint.a}"]`));
      const b = at(r.querySelector(`[data-cell="${hint.b}"]`));
      setHand(a && b ? { kind: 'drag', style: { left: `${a.x}px`, top: `${a.y}px`, '--dx': `${b.x - a.x}px`, '--dy': `${b.y - a.y}px` } } : null);
    }
  }, [root, hint && JSON.stringify(hint), board]);
  return hand;
}

/** gentle step-by-step words for the very first order */
function Coach({ hint, board }: { hint: Hint; board: ReturnType<typeof useGame.getState>['board'] }) {
  let text = 'Tap the Flower Cart to grow a seed.';
  if (hint?.kind === 'deliver') text = 'You made it! Tap Deliver.';
  else if (hint?.kind === 'merge') {
    const lvl = parse(hint.item).level;
    text = lvl === 1 ? 'Two seeds! Drag one onto the other to merge them.' : `Lovely. Two of a kind make something new: merge the ${itemName(hint.item)}s.`;
  } else if (hint?.kind === 'gen') {
    const seeds = board.filter((c) => c?.kind === 'item' && c.item === 'bloom:1').length;
    text = seeds === 1 ? 'One more seed, so you have a pair.' : 'Tap the Flower Cart to grow a seed.';
  }
  return (
    <div className="coach" key={text}>
      <img src={`${import.meta.env.BASE_URL}art/bust_him_smile.webp`} alt="" />
      <span>{text}</span>
    </div>
  );
}

function Orders() {
  const step = useGame((s) => s.step);
  const board = useGame((s) => s.board);
  const deliver = useGame((s) => s.deliver);
  const delivered = useGame((s) => s.delivered);
  const requests: { id: number; items: never[]; line: string; reward: { dew: number } }[] = [];
  const quest = questForStep(step);
  const story = quest && !delivered.includes(quest.id) ? quest : null;
  const ready = story ? questReady(board, story.requires) : [];
  const all = ready.length > 0 && ready.every(Boolean);
  if (!story && !requests.length) {
    const msg = step <= STEP.explore ? 'The board is waiting. Find someone in the city first.' : 'No order right now. Wander the city, or merge for fun.';
    return (
      <div className="orders empty">
        <p>{msg}</p>
      </div>
    );
  }
  return (
    <div className="order-strip">
      {story && (
        <div className={`order-card story ${all ? 'ready' : ''}`}>
          <div className="oc-head">
            <span className="oc-tag">Story</span>
            <span className="oc-title">{story.title}</span>
          </div>
          <div className="oc-row">
            {story.requires.map((it, i) => (
              <div key={i} className={`order-item ${ready[i] ? 'have' : ''}`} title={itemName(it)}>
                <ItemIcon item={it} size={36} />
                {ready[i] && <span className="tick">✓</span>}
              </div>
            ))}
            <button className="btn deliver" disabled={!all} onClick={() => deliver(story.id)}>
              {all ? 'Deliver' : 'Needed'}
            </button>
          </div>
          <Recipe board={board} quest={story} />
        </div>
      )}
    </div>
  );
}

/** the steps to the next thing the order needs, and how far along you are */
function Recipe({ board, quest }: { board: ReturnType<typeof useGame.getState>['board']; quest: NonNullable<ReturnType<typeof questForStep>> }) {
  const need = missing(board, quest)[0];
  if (!need) return null;
  const have = bestLevel(board, need.chain, need.level);
  return (
    <div className="recipe">
      <div className="recipe-label">
        Make a <b>{itemName(key(need.chain, need.level))}</b>
      </div>
      <div className="recipe-row">
        {Array.from({ length: need.level }, (_, i) => i + 1).map((l) => (
          <span key={l} className={`rstep ${l <= have ? 'done' : l === have + 1 ? 'next' : ''}`}>
            {l > 1 && <i className="rarrow">›</i>}
            <ItemIcon item={key(need.chain, l)} size={28} />
          </span>
        ))}
      </div>
    </div>
  );
}

function InfoBar({ sel, idx }: { sel: ReturnType<typeof useGame.getState>['board'][number]; idx: number | null }) {
  const s = useGame();
  if (!sel || idx === null) {
    return (
      <div className="infobar hint">
        <span>Tap a generator to make something. Drag (or tap) two of a kind together to merge.</span>
      </div>
    );
  }
  if (sel.frozen) {
    return (
      <div className="infobar">
        <div className="info-main">
          <div className="info-name">Suspended in time</div>
          <div className="info-lore">Merge something beside it, or drop its twin on top, and it will wake.</div>
        </div>
      </div>
    );
  }
  if (sel.kind === 'gen') {
    const g = GENERATORS[sel.gen];
    return (
      <div className="infobar">
        <GenIcon gen={sel.gen} size={44} />
        <div className="info-main">
          <div className="info-name">{g.name}</div>
          <div className="info-lore">{g.hint} Tap it as often as you like.</div>
        </div>
      </div>
    );
  }
  const { chain, level } = parse(sel.item);
  const next = nextOf(sel.item);
  return (
    <div className="infobar">
      <ItemIcon item={sel.item} size={44} />
      <div className="info-main">
        <div className="info-name">
          {itemName(sel.item)} <span className="info-lvl">· {CHAINS[chain].name} {level}/{CHAINS[chain].levels.length}</span>
        </div>
        <div className="info-lore">{next ? `Tap or drag onto another ${itemName(sel.item)} to make a ${itemName(next)}.` : `${itemLore(sel.item)} The finest of its kind.`}</div>
      </div>
      <div className="info-actions">
        <button className="btn small ghost-btn" onClick={() => s.sell(idx)} title="Clear this item from the board">
          Remove
        </button>
      </div>
    </div>
  );
}
