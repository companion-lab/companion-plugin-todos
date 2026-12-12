// Pointer-based drag & drop for the board's cards. The HTML5 drag API only
// follows a mouse and gives no say in how the list reacts mid-drag; here the
// other cards make room as the pointer moves (the board renders the slot
// described by `preview`), while the card in hand is a ghost that follows
// the pointer frame by frame without re-rendering React.
//
// The lifted card's own node stays in its column as the placeholder marking
// its slot there, and is merely hidden while the pointer aims elsewhere.
// That is not only cosmetic: a touch keeps targeting the element it began
// on, so a node removed mid-drag takes the whole touch stream with it — the
// board's scroll blocker never hears of it, and the browser turns the
// gesture into a scroll. (A slot in another column is marked by a plain
// outline instead: moving the node there would unmount it all the same.)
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
  /** The lifted card's size: the ghost's width, the outline's height. */
  width: number;
  height: number;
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
  onMove: (e: PointerEvent) => void;
  onUp: (e: PointerEvent) => void;
  onCancel: (e: PointerEvent) => void;
};

/**
 * Vertical midpoints of a column's cards as laid out with no placeholder in
 * the list, in viewport coordinates — wherever the lifted card currently
 * sits. Layout offsets (offsetTop/offsetHeight) rather than client rects:
 * those ignore transforms, so a card still gliding into place after a change
 * of slot cannot skew the aim.
 */
function restingMidpoints(column: HTMLElement): number[] {
  const list = column.querySelector<HTMLElement>("ul");
  if (!list) return [];
  const style = getComputedStyle(list);
  const spacing = parseFloat(style.rowGap) || 0;
  // The list is its own scroll container: start from the top of its visible
  // content, so cards scrolled out of view do not shift the midpoints.
  let y =
    list.getBoundingClientRect().top +
    (parseFloat(style.paddingTop) || 0) -
    list.scrollTop;
  const mids: number[] = [];
  for (const el of list.children) {
    if (!(el instanceof HTMLElement) || !el.hasAttribute("data-todo-id")) continue;
    if (el.classList.contains("is-lifted")) continue;
    mids.push(y + el.offsetHeight / 2);
    y += el.offsetHeight + spacing;
  }
  return mids;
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
    // The card lands after every card whose midpoint sits above its top
    // edge: it goes where it is drawn, snapped to half a card. Judging the
    // top edge (not the pointer) makes this independent of where the card
    // was grabbed, and reading the resting layout keeps the placeholder
    // from feeding back into the aim — so a card set back down where it
    // came from stays put.
    return {
      status: column.dataset.status as TodoStatus,
      index: dropIndex(restingMidpoints(column), y - p.offY),
    };
  }

  /** Scroll the board sideways when the pointer rides its left or right
   *  edge, and the column under the pointer when it rides that list's top
   *  or bottom. */
  function autoScroll(x: number, y: number) {
    const board = boardRef.current;
    if (!board) return;
    const view = board.getBoundingClientRect();
    if (y >= view.top && y <= view.bottom) {
      let speed = 0;
      if (x < view.left + AUTOSCROLL_ZONE) {
        speed = -(view.left + AUTOSCROLL_ZONE - x) / AUTOSCROLL_ZONE;
      } else if (x > view.right - AUTOSCROLL_ZONE) {
        speed = (x - (view.right - AUTOSCROLL_ZONE)) / AUTOSCROLL_ZONE;
      }
      if (speed) {
        board.scrollLeft += Math.max(-1, Math.min(1, speed)) * AUTOSCROLL_MAX;
      }
    }
    // Each column's card list scrolls on its own; follow the pointer there.
    const list = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-status]")
      ?.querySelector<HTMLElement>("ul");
    if (!list) return;
    const box = list.getBoundingClientRect();
    let dy = 0;
    if (y < box.top + AUTOSCROLL_ZONE) {
      dy = -(box.top + AUTOSCROLL_ZONE - y) / AUTOSCROLL_ZONE;
    } else if (y > box.bottom - AUTOSCROLL_ZONE) {
      dy = (y - (box.bottom - AUTOSCROLL_ZONE)) / AUTOSCROLL_ZONE;
    }
    if (dy) list.scrollTop += Math.max(-1, Math.min(1, dy)) * AUTOSCROLL_MAX;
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
    document.body.classList.add("todos-dragging");
    setDragging({
      todo: p.todo,
      from: p.from,
      originIndex: p.originIndex,
      width: p.width,
      height: p.height,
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
      // A press that only wobbled is a click, not a move. Open the card
      // here: the click that follows is swallowed as a drag's (and on touch
      // there may be none at all).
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

  // A finger that has picked up a card must not hand the gesture back to the
  // scroller. Browsers only consult touch listeners that already existed
  // when the touch began — one added at drag start is never asked — so this
  // sits on the board from the start and blocks nothing until a card is in
  // hand. Element-level on purpose: touches elsewhere in the page scroll
  // without waiting for it.
  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const hold = (e: TouchEvent) => {
      const p = pending.current;
      if (p?.active && p.touch) e.preventDefault();
    };
    board.addEventListener("touchmove", hold, { passive: false });
    return () => board.removeEventListener("touchmove", hold);
  }, [boardRef]);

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
