// Pointer-based drag & drop for the board's cards. The HTML5 drag API only
// follows a mouse and gives no say in how the list reacts mid-drag; here the
// other cards make room as the pointer moves (the board renders the slot
// described by `preview`), while the card in hand is a ghost that follows
// the pointer frame by frame without re-rendering React.
//
// Touch needs a long press before a drag, so a plain swipe still scrolls the
// board.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { Todo, TodoStatus } from "./backend";
import { dropIndex } from "./board";

/** Where a lifted card would land. `index` counts the column's other cards. */
export type DragPreview = { status: TodoStatus; index: number };

export type DragState = {
  todo: Todo;
  from: TodoStatus;
  originIndex: number;
  /** The lifted card's size: the gap it leaves behind, the ghost's width. */
  height: number;
  width: number;
  /** Where the ghost first appears, under the pointer exactly as grabbed. */
  transform: string;
};

/** Pointer travel that turns a press into a drag (mouse and pen). */
const DRAG_THRESHOLD = 4;
/** A drag that never got further than this reads as a click. */
const CLICK_WOBBLE = 6;
/** Touch: hold this long without moving to pick a card up. */
const LONG_PRESS_MS = 220;
const AUTOSCROLL_ZONE = 44;
const AUTOSCROLL_MAX = 12;

type Pending = {
  pointerId: number;
  touch: boolean;
  todo: Todo;
  from: TodoStatus;
  originIndex: number;
  startX: number;
  startY: number;
  /** Where in the card the pointer grabbed it. */
  offX: number;
  offY: number;
  width: number;
  height: number;
  x: number;
  y: number;
  /** Farthest the pointer has been from the press point. */
  wander: number;
  active: boolean;
  pressTimer: ReturnType<typeof setTimeout> | null;
  blockScroll: ((e: TouchEvent) => void) | null;
  onMove: (e: PointerEvent) => void;
  onUp: (e: PointerEvent) => void;
  onCancel: (e: PointerEvent) => void;
};

type RestingLayout = {
  /** Viewport y of the list's first slot. */
  base: number;
  spacing: number;
  cards: { top: number; mid: number; bottom: number }[];
};

/**
 * A column's cards as laid out with no placeholder in the list, in viewport
 * coordinates. Layout offsets (offsetTop/offsetHeight) rather than client
 * rects: those ignore transforms, so a card still gliding into place after a
 * change of slot cannot skew the aim.
 */
function restingLayout(column: HTMLElement): RestingLayout {
  const layout: RestingLayout = { base: 0, spacing: 0, cards: [] };
  const list = column.querySelector<HTMLElement>("ul");
  if (!list) return layout;
  const style = getComputedStyle(list);
  const top = column.getBoundingClientRect().top + list.offsetTop + (parseFloat(style.paddingTop) || 0);
  layout.base = top;
  layout.spacing = parseFloat(style.rowGap) || 0;
  let y = top;
  for (const el of list.children) {
    if (!(el instanceof HTMLElement) || !el.hasAttribute("data-todo-id")) continue;
    const height = el.offsetHeight;
    layout.cards.push({ top: y, mid: y + height / 2, bottom: y + height });
    y += height + layout.spacing;
  }
  return layout;
}

export function useCardDrag({
  boardRef,
  onDrop,
  onTap,
}: {
  boardRef: RefObject<HTMLDivElement | null>;
  onDrop: (todo: Todo, to: DragPreview) => void;
  /** The card was pressed without really moving: open it. */
  onTap: (todo: Todo) => void;
}) {
  const [dragging, setDragging] = useState<DragState | null>(null);
  const [preview, setPreviewState] = useState<DragPreview | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);

  // The pointer handlers run between renders (every pointermove and
  // animation frame), so everything they touch lives in refs.
  const pending = useRef<Pending | null>(null);
  const previewRef = useRef<DragPreview | null>(null);
  const frame = useRef(0);
  const latest = useRef({ onDrop, onTap });
  latest.current = { onDrop, onTap };
  /** The press that just ended was a drag: swallow the click it may emit. */
  const dragged = useRef(false);

  function setPreview(next: DragPreview | null) {
    previewRef.current = next;
    setPreviewState(next);
  }

  /** The column under the pointer (the nearest one when it is off to the
   *  side) and the slot inside it. Null when the pointer left the board. */
  function hitTest(x: number, y: number): DragPreview | null {
    const board = boardRef.current;
    const p = pending.current;
    if (!board || !p) return null;
    const view = board.getBoundingClientRect();
    if (y < view.top - 16 || y > view.bottom + 16) return null;
    let column: HTMLElement | null = null;
    let best = Infinity;
    for (const el of board.querySelectorAll<HTMLElement>("[data-status]")) {
      const r = el.getBoundingClientRect();
      const outside = Math.max(r.left - x, x - r.right, r.top - y, y - r.bottom, 0);
      if (outside < best) {
        best = outside;
        column = el;
      }
    }
    if (!column) return null;
    const status = column.dataset.status as TodoStatus;
    // Where the card in hand lies, ignoring the ghost's tilt.
    const center = y - p.offY + p.height / 2;
    if (status !== p.from) {
      // Another column: plain "how many cards are above my centre".
      const mids = restingLayout(column).cards.map((c) => c.mid);
      return { status, index: dropIndex(mids, center) };
    }
    // The card's own column: judge it against the layout as it was before
    // the card was lifted. The placeholder pushes the cards below it down,
    // so measuring the live list would make a card set back down where it
    // came from hop a slot — and a tall card among short ones flicker.
    const layout = restingLayout(column);
    const above = layout.cards.slice(0, p.originIndex);
    const below = layout.cards.slice(p.originIndex);
    const origin =
      p.originIndex === 0
        ? layout.base
        : layout.cards[p.originIndex - 1].bottom + layout.spacing;
    const originMid = origin + p.height / 2;
    let index = p.originIndex;
    // Down: past the halfway points between neighbours, starting with the
    // card's own.
    for (let i = 0; i < below.length; i++) {
      const bound = i === 0 ? (originMid + below[i].mid) / 2 : (below[i - 1].mid + below[i].mid) / 2;
      if (center <= bound) break;
      index = p.originIndex + 1 + i;
    }
    // Up, the same way.
    for (let i = above.length - 1; i >= 0; i--) {
      const bound =
        i === above.length - 1
          ? (above[i].mid + originMid) / 2
          : (above[i].mid + above[i + 1].mid) / 2;
      if (center >= bound) break;
      index = i;
    }
    return { status, index };
  }

  /** Scroll the board when the pointer rides its top or bottom edge. */
  function autoScroll(x: number, y: number) {
    const board = boardRef.current;
    if (!board) return;
    const view = board.getBoundingClientRect();
    if (x < view.left || x > view.right) return;
    let speed = 0;
    if (y < view.top + AUTOSCROLL_ZONE) {
      speed = -(view.top + AUTOSCROLL_ZONE - y) / AUTOSCROLL_ZONE;
    } else if (y > view.bottom - AUTOSCROLL_ZONE) {
      speed = (y - (view.bottom - AUTOSCROLL_ZONE)) / AUTOSCROLL_ZONE;
    }
    if (speed) board.scrollTop += Math.max(-1, Math.min(1, speed)) * AUTOSCROLL_MAX;
  }

  function tick() {
    const p = pending.current;
    if (!p?.active) return;
    frame.current = requestAnimationFrame(tick);
    autoScroll(p.x, p.y);
    const ghost = ghostRef.current;
    if (ghost) {
      ghost.style.transform = `translate3d(${p.x - p.offX}px, ${p.y - p.offY}px, 0)`;
    }
    const next = hitTest(p.x, p.y);
    const current = previewRef.current;
    if (
      !next ||
      !current ||
      next.status !== current.status ||
      next.index !== current.index
    ) {
      setPreview(next);
    }
  }

  function beginDrag() {
    const p = pending.current;
    if (!p || p.active) return;
    p.active = true;
    dragged.current = true;
    if (p.touch) {
      // The long press matured: keep the scroller from taking over now.
      p.blockScroll = (e) => e.preventDefault();
      window.addEventListener("touchmove", p.blockScroll, {
        passive: false,
        capture: true,
      });
    }
    document.body.classList.add("todos-dragging");
    setDragging({
      todo: p.todo,
      from: p.from,
      originIndex: p.originIndex,
      height: p.height,
      width: p.width,
      transform: `translate3d(${p.x - p.offX}px, ${p.y - p.offY}px, 0)`,
    });
    setPreview({ status: p.from, index: p.originIndex });
    frame.current = requestAnimationFrame(tick);
  }

  const end = useCallback(() => {
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    if (p.pressTimer !== null) clearTimeout(p.pressTimer);
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    window.removeEventListener("pointermove", p.onMove);
    window.removeEventListener("pointerup", p.onUp);
    window.removeEventListener("pointercancel", p.onCancel);
    if (p.blockScroll) window.removeEventListener("touchmove", p.blockScroll, true);
    document.body.classList.remove("todos-dragging");
    previewRef.current = null;
    setDragging(null);
    setPreviewState(null);
  }, []);

  function onMove(e: PointerEvent) {
    const p = pending.current;
    if (!p || e.pointerId !== p.pointerId) return;
    p.x = e.clientX;
    p.y = e.clientY;
    const dist = Math.hypot(p.x - p.startX, p.y - p.startY);
    p.wander = Math.max(p.wander, dist);
    if (p.active) return;
    if (p.touch) {
      // The finger moved before the press matured: this is a scroll.
      if (dist > 10) end();
    } else if (dist >= DRAG_THRESHOLD) {
      beginDrag();
    }
  }

  function onUp(e: PointerEvent) {
    const p = pending.current;
    if (!p || e.pointerId !== p.pointerId) return;
    const target = previewRef.current;
    const home = target?.status === p.from && target.index === p.originIndex;
    const wobbled = p.active && home && p.wander < CLICK_WOBBLE;
    end();
    if (!p.active) return; // a plain press: the card's click handler takes it
    if (wobbled) {
      // A press that only wobbled is a click, not a move — but the card was
      // lifted out of the list, so its click handler never runs. Open it here.
      dragged.current = false;
      latest.current.onTap(p.todo);
      return;
    }
    if (!home && target) latest.current.onDrop(p.todo, target);
  }

  function onCancel(e: PointerEvent) {
    if (pending.current?.pointerId === e.pointerId) end();
  }

  // Unmounting mid-drag (the plugin was disabled) must not leave the
  // listeners or the grabbing cursor behind.
  useEffect(() => end, []);

  return {
    dragging,
    preview,
    ghostRef,
    cancel: end,
    /** True right after a drag: the click it trails is not an "open me". */
    wasDragged: () => dragged.current,
    /** Press-to-drag handlers for one card; `index` is its slot. */
    bindCard: (todo: Todo, index: number) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        // Primary pointer only, and one card at a time.
        if (e.button !== 0 || pending.current) return;
        dragged.current = false;
        const rect = e.currentTarget.getBoundingClientRect();
        const p: Pending = {
          pointerId: e.pointerId,
          touch: e.pointerType === "touch",
          todo,
          from: todo.status,
          originIndex: index,
          startX: e.clientX,
          startY: e.clientY,
          offX: e.clientX - rect.left,
          offY: e.clientY - rect.top,
          width: rect.width,
          height: rect.height,
          x: e.clientX,
          y: e.clientY,
          wander: 0,
          active: false,
          pressTimer: null,
          blockScroll: null,
          onMove,
          onUp,
          onCancel,
        };
        pending.current = p;
        window.addEventListener("pointermove", p.onMove);
        window.addEventListener("pointerup", p.onUp);
        window.addEventListener("pointercancel", p.onCancel);
        if (p.touch) p.pressTimer = setTimeout(beginDrag, LONG_PRESS_MS);
      },
      // No context menu on cards: on touch devices a long press opens one.
      onContextMenu: (e: ReactMouseEvent<HTMLElement>) => e.preventDefault(),
    }),
  };
}

export type CardDrag = ReturnType<typeof useCardDrag>;
