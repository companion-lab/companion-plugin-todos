// Todos tab: a kanban board (To Do / In Progress / Done). The columns and
// each card's slot live in the Rust store (`status` + `position`), so the
// avatar's todos__todo_* tools and this board always show one arrangement;
// every change round-trips through the backend, and the todos-changed push
// event keeps the board live while the avatar works.

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import type { PluginContext } from "@companion-lab/plugin";
import { useTodos, type Todo, type TodoStatus } from "./backend";
import { COLUMN_LABEL, STATUSES, byColumn, dueBadge } from "./board";
import { CardEditor } from "./CardEditor";
import { createPortal } from "./portal";
import { injectStyles } from "./styles";
import { useCardDrag, type CardDrag, type DragPreview } from "./useCardDrag";

injectStyles();

/** Smallest board worth scrolling on its own; below it the page scrolls. */
const MIN_BOARD_HEIGHT = 240;

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

function DueIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" />
    </svg>
  );
}

/** Overdue gets its own shape, not just a color. */
function OverdueIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5v.5" />
    </svg>
  );
}

function NotesIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h16M4 12h16M4 17h10" />
    </svg>
  );
}

function cardClass(todo: Todo, fresh: boolean): string {
  let cls = "todos-cardwrap";
  if (todo.status === "done") cls += " is-done";
  if (todo.priority === "high") cls += " is-high";
  else if (todo.priority === "low") cls += " is-low";
  if (fresh) cls += " is-fresh";
  return cls;
}

/** What a card shows; the drag ghost renders the very same thing. */
function CardBody({ todo }: { todo: Todo }) {
  const due = dueOf(todo);
  const notes = Boolean(todo.description?.trim());
  return (
    <>
      <span className="todos-card-text">{todo.text}</span>
      {/* Read out once, in full, by the card's own label. */}
      <span className="todos-card-meta" aria-hidden="true">
        {due && (
          <span className={`todos-due is-${due.kind}`} title={due.title}>
            {due.kind === "overdue" ? <OverdueIcon /> : <DueIcon />}
            {due.label}
          </span>
        )}
        {notes && (
          <span className="todos-notes">
            <NotesIcon />
          </span>
        )}
      </span>
    </>
  );
}

/** The one-click toggle every card carries: finish it, or reopen it. */
function Toggle({ todo, onClick }: { todo: Todo; onClick: () => void }) {
  const done = todo.status === "done";
  return (
    <button
      type="button"
      className="todos-toggle"
      aria-label={done ? `Reopen ${todo.text}` : `Complete ${todo.text}`}
      title={done ? "Back to To Do" : "Mark done"}
      onClick={onClick}
    >
      <CheckIcon />
    </button>
  );
}

/** A press on these must not steal focus from the composer's input. */
const keepFocus = (e: ReactMouseEvent) => e.preventDefault();

/** One rendered list entry: a card, or the outline marking an aimed-at slot
 *  in a column the card in hand does not live in. */
type Entry = { todo: Todo; lifted: boolean } | { gap: true };

type Lift = {
  todo: Todo;
  /** The lifted card lives in this column: its node stays in this list. */
  owns: boolean;
  /** The pointer aims at a slot in this column. */
  here: boolean;
  /** That slot, counted over the column's other cards (-1 when not here). */
  index: number;
  /** The lifted card's height, for the outline standing in for it. */
  height: number;
};

function Column({
  status,
  cards,
  lift,
  drag,
  boardEmpty,
  fresh,
  onAdd,
  onToggle,
  onClearDone,
  onCardKey,
  onOpen,
}: {
  status: TodoStatus;
  /** This column's cards as stored — the one in hand included when it lives here. */
  cards: Todo[];
  lift: Lift | null;
  drag: CardDrag;
  /** Nothing anywhere on the board: show the getting-started hint. */
  boardEmpty: boolean;
  fresh: number | null;
  onAdd: (text: string) => void;
  onToggle: (todo: Todo) => void;
  onClearDone: () => void;
  onCardKey: (e: KeyboardEvent<HTMLElement>, todo: Todo) => void;
  onOpen: (todo: Todo) => void;
}) {
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState("");
  const shown = lift?.here ?? false;
  const others = lift?.owns ? cards.filter((t) => t.id !== lift.todo.id) : cards;
  const entries: Entry[] = others.map((todo) => ({ todo, lifted: false }));
  if (lift) {
    if (lift.here) {
      // The aimed-at slot: the lifted card's own node when it lives in this
      // list, an outline when it does not (see useCardDrag for why the node
      // is never moved between lists).
      entries.splice(
        lift.index,
        0,
        lift.owns ? { todo: lift.todo, lifted: true } : { gap: true },
      );
    } else if (lift.owns) {
      // Out of sight but in the list: the node has to stay.
      entries.splice(
        cards.findIndex((t) => t.id === lift.todo.id),
        0,
        { todo: lift.todo, lifted: true },
      );
    }
  }
  const add = (text: string) => {
    onAdd(text);
    setDraft("");
  };

  return (
    <section
      className={`todos-column${shown ? " is-target" : ""}`}
      data-status={status}
      aria-label={COLUMN_LABEL[status]}
    >
      <header className="todos-colhead">
        <span className="todos-colname">
          <i className="todos-coldot" aria-hidden="true" />
          {COLUMN_LABEL[status]}
        </span>
        <span className="todos-colcount">{others.length + (shown ? 1 : 0)}</span>
      </header>

      <ul className="todos-cards">
        {entries.map((entry) => {
          if ("gap" in entry) {
            return (
              <li
                key="gap"
                className="todos-dropgap"
                style={{ height: Math.max(lift?.height ?? 0, 40) }}
                aria-hidden="true"
              />
            );
          }
          const { todo, lifted } = entry;
          // A press only ever starts with nothing in hand, and then this
          // list is the column's stored order — hence the stored slot.
          return (
            <li
              key={todo.id}
              className={
                cardClass(todo, !lifted && fresh === todo.id) +
                (lifted ? ` is-lifted${shown ? "" : " is-out"}` : "")
              }
              data-todo-id={todo.id}
              aria-hidden={lifted || undefined}
            >
              <div
                className="todos-card"
                role="button"
                tabIndex={lifted ? -1 : 0}
                aria-label={cardLabel(todo)}
                {...drag.bindCard(todo, lifted ? -1 : cards.indexOf(todo))}
                onClick={() => {
                  if (!drag.wasDragged()) onOpen(todo);
                }}
                onKeyDown={(e) => onCardKey(e, todo)}
              >
                <CardBody todo={todo} />
              </div>
              <Toggle todo={todo} onClick={() => onToggle(todo)} />
            </li>
          );
        })}
        {others.length === 0 && !shown && (
          <li className="todos-empty">
            {status === "todo" && boardEmpty
              ? "Nothing yet. Add a card below, or ask your companion."
              : "Drop cards here"}
          </li>
        )}
      </ul>

      <div className="todos-colfoot">
        {status === "done" ? (
          others.length > 0 && (
            <button type="button" className="todos-add danger" onClick={onClearDone}>
              Clear done
            </button>
          )
        ) : composing ? (
          <form
            className="todos-composer"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) add(draft);
            }}
          >
            <input
              className="todos-composer-input"
              type="text"
              autoFocus
              value={draft}
              placeholder="Enter a title…"
              aria-label={`New card in ${COLUMN_LABEL[status]}`}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setComposing(false);
                }
              }}
              onBlur={() => {
                // An empty composer closes when it loses focus; one with
                // text stays put rather than vanishing with its text.
                if (!draft.trim()) setComposing(false);
              }}
            />
            <div className="todos-composer-row">
              <button
                type="submit"
                className="todos-btn primary"
                disabled={!draft.trim()}
                onMouseDown={keepFocus}
              >
                Add
              </button>
              <button
                type="button"
                className="todos-btn ghost todos-btn-icon"
                aria-label="Close"
                title="Close"
                onMouseDown={keepFocus}
                onClick={() => setComposing(false)}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
              </button>
            </div>
          </form>
        ) : (
          <button type="button" className="todos-add" onClick={() => setComposing(true)}>
            + Add a card
          </button>
        )}
      </div>
    </section>
  );
}

/** A card's due date as shown on it: finished cards never read "overdue". */
function dueOf(todo: Todo) {
  return todo.due ? dueBadge(todo.due, undefined, todo.status === "done") : null;
}

/** Everything a card says about itself, for tooltips and assistive tech. */
function cardLabel(todo: Todo): string {
  const parts = [todo.text];
  const due = dueOf(todo);
  if (due) parts.push(due.title);
  if (todo.priority && todo.priority !== "normal") parts.push(`${todo.priority} priority`);
  if (todo.description?.trim()) parts.push("has notes");
  return parts.join(", ");
}

/**
 * Size the board to the room left under it — the tab header above, the page
 * footer and bottom padding below. With a height of its own the board scrolls
 * its columns instead of the page, which is what lets the column headers and
 * add-buttons stay pinned.
 */
function useBoardHeight(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const board = ref.current;
    if (!board) return;
    const fit = () => {
      if (!board.clientWidth) return; // hidden tab: refit once it is shown
      const main = board.closest("main");
      const foot = main?.querySelector<HTMLElement>(":scope > footer:last-child");
      let below = 0;
      if (main && foot) {
        below =
          foot.offsetHeight +
          (parseFloat(getComputedStyle(foot).marginTop) || 0) +
          (parseFloat(getComputedStyle(main).paddingBottom) || 0);
      }
      const room =
        document.documentElement.clientHeight -
        board.getBoundingClientRect().top -
        below;
      board.style.height =
        room >= MIN_BOARD_HEIGHT ? `${Math.floor(room)}px` : "";
    };
    fit();
    // The tab's entrance animation starts the board a few pixels low; fit
    // again once it has settled.
    const settled = setTimeout(fit, 450);
    // Fit a frame later, not inside the observer's own pass: setting the
    // height resizes the very element observed here, and writing to layout
    // mid-pass is what WebKit reports as a ResizeObserver loop when the tab
    // is un-hidden.
    const observer = new ResizeObserver(() => requestAnimationFrame(fit));
    if (board.parentElement) observer.observe(board.parentElement);
    observer.observe(document.body);
    window.addEventListener("resize", fit);
    return () => {
      clearTimeout(settled);
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [ref]);
}

export function TodoBoard({ ctx }: { ctx: PluginContext }) {
  const { ConfirmModal } = ctx.ui as Record<string, any>;
  const { todos, error, create, update, move, remove, clearDone } = useTodos(ctx);
  const columns = useMemo(() => byColumn(todos), [todos]);
  const boardRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef<number | null>(null);
  const [editing, setEditing] = useState<Todo | null>(null);
  const [deleting, setDeleting] = useState<Todo | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [fresh, setFresh] = useState<number | null>(null);

  useBoardHeight(boardRef);

  const drag = useCardDrag({
    boardRef,
    onDrop: (todo, to) => {
      setFresh(todo.id);
      void move({ id: todo.id, status: to.status, index: to.index });
    },
    onTap: setEditing,
  });

  useEffect(() => {
    if (fresh === null) return;
    const timer = setTimeout(() => setFresh(null), 500);
    return () => clearTimeout(timer);
  }, [fresh]);

  // The avatar works the same store: a card edited or carried while it was
  // deleted elsewhere cannot be saved or dropped.
  const { cancel: cancelDrag } = drag;
  const editingId = editing?.id ?? null;
  const draggingId = drag.dragging?.todo.id ?? null;
  useEffect(() => {
    if (draggingId !== null && !todos.some((t) => t.id === draggingId)) cancelDrag();
    if (editingId !== null && !todos.some((t) => t.id === editingId)) setEditing(null);
  }, [todos, draggingId, editingId, cancelDrag]);

  // Put focus back on a card that just moved by keyboard: React relocates
  // its DOM node to the new slot, which drops focus.
  useLayoutEffect(() => {
    const id = focusNext.current;
    if (id === null) return;
    focusNext.current = null;
    boardRef.current
      ?.querySelector<HTMLElement>(`[data-todo-id="${id}"] > .todos-card`)
      ?.focus();
  }, [todos]);

  const toggle = (todo: Todo) =>
    void update({
      id: todo.id,
      status: todo.status === "done" ? "todo" : "done",
    });

  // Pointer drag, for keyboards: ←/→ walk the columns, Shift+↑/↓ the card's
  // own column, Enter opens, Delete removes.
  const cardKey = (e: KeyboardEvent<HTMLElement>, todo: Todo) => {
    const side = STATUSES.indexOf(todo.status);
    const siblings = columns[todo.status];
    const at = siblings.findIndex((t) => t.id === todo.id);
    const relocate = (status: TodoStatus, index: number) => {
      e.preventDefault();
      focusNext.current = todo.id;
      setFresh(todo.id);
      setAnnouncement(
        `"${todo.text}" moved to ${COLUMN_LABEL[status]}, slot ${index + 1}`,
      );
      void move({ id: todo.id, status, index });
    };
    switch (e.key) {
      case "Enter":
      case " ":
        e.preventDefault();
        setEditing(todo);
        break;
      case "ArrowLeft":
        if (side > 0) relocate(STATUSES[side - 1], columns[STATUSES[side - 1]].length);
        break;
      case "ArrowRight":
        if (side < STATUSES.length - 1) {
          relocate(STATUSES[side + 1], columns[STATUSES[side + 1]].length);
        }
        break;
      case "ArrowUp":
        if (e.shiftKey && at > 0) relocate(todo.status, at - 1);
        break;
      case "ArrowDown":
        if (e.shiftKey && at >= 0 && at < siblings.length - 1) {
          relocate(todo.status, at + 1);
        }
        break;
      case "Delete":
      case "Backspace":
        e.preventDefault();
        focusNext.current = siblings[at + 1]?.id ?? siblings[at - 1]?.id ?? null;
        setDeleting(todo);
        break;
    }
  };

  // The editor reads the live card, so its column picker and its "what
  // changed" diff follow anything the avatar did meanwhile.
  const live = editing ? (todos.find((t) => t.id === editing.id) ?? null) : null;
  // What each column needs to know about the card in hand (see Lift).
  const liftFor = (status: TodoStatus): Lift | null => {
    const hand = drag.dragging;
    if (!hand) return null;
    const here = drag.preview?.status === status;
    return {
      todo: hand.todo,
      owns: columns[status].some((t) => t.id === hand.todo.id),
      here,
      index: here ? (drag.preview as DragPreview).index : -1,
      height: hand.height,
    };
  };

  return (
    <div className="todos-root">
      {error && (
        <div className="todos-error" role="alert">
          {error}
        </div>
      )}

      <div className="todos-board" ref={boardRef}>
        <div className="todos-board-grid">
          {STATUSES.map((status) => (
            <Column
              key={status}
              status={status}
              cards={columns[status]}
              lift={liftFor(status)}
              drag={drag}
              boardEmpty={todos.length === 0}
              fresh={fresh}
              onAdd={(text) => void create({ text, status })}
              onToggle={toggle}
              onClearDone={() => setConfirmClear(true)}
              onCardKey={cardKey}
              onOpen={setEditing}
            />
          ))}
        </div>
      </div>

      <div className="todos-sr" aria-live="polite">
        {announcement}
      </div>

      {drag.dragging &&
        createPortal(
          <div
            className="todos-ghost"
            ref={drag.ghostRef}
            style={{
              width: drag.dragging.width,
              transform: drag.dragging.transform,
            }}
          >
            <div className={cardClass(drag.dragging.todo, false)}>
              <div className="todos-card">
                <CardBody todo={drag.dragging.todo} />
              </div>
            </div>
          </div>,
          document.body,
        )}

      {live && (
        <CardEditor
          ui={ctx.ui}
          todo={live}
          blocked={deleting !== null}
          onChange={(patch) => void update(patch)}
          onDelete={setDeleting}
          onClose={() => setEditing(null)}
        />
      )}

      {deleting && (
        <ConfirmModal
          title="Delete card?"
          message={`Delete "${deleting.text}"? This can't be undone.`}
          confirmLabel="Delete"
          onConfirm={() => {
            void remove(deleting.id);
            setEditing(null);
            setDeleting(null);
          }}
          onClose={() => {
            focusNext.current = deleting.id;
            setDeleting(null);
          }}
        />
      )}

      {confirmClear && (
        <ConfirmModal
          title="Clear done?"
          message={`Delete all ${columns.done.length} completed card(s)? This can't be undone.`}
          confirmLabel="Clear done"
          onConfirm={() => {
            void clearDone();
            setConfirmClear(false);
          }}
          onClose={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
