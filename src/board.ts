// Board bookkeeping with no React or DOM in it, so it stays easy to test:
// which column a card sits in, where a drop lands, how a move reshuffles
// the list before the store confirms it, and what a due date reads as.

import type { Column, Todo, TodoStatus } from "./backend";

export type Columns = Record<TodoStatus, Todo[]>;

/** The board's display name for a column key. */
export function columnLabel(
  columns: readonly Column[],
  key: TodoStatus,
): string {
  return columns.find((c) => c.key === key)?.label ?? key;
}

/** Cards per column, each top to bottom. */
export function byColumn(
  todos: readonly Todo[],
  columns: readonly Column[],
): Columns {
  const grouped: Columns = {};
  for (const column of columns) grouped[column.key] = [];
  // The store already sorts this way; re-sorting keeps the board right
  // while an optimistic move is still waiting on its reply.
  const ordered = [...todos].sort(
    (a, b) => a.position - b.position || a.id - b.id,
  );
  for (const todo of ordered) grouped[todo.status]?.push(todo);
  return grouped;
}

/**
 * Slot a card takes when its top edge is released at `top`: after every card
 * whose vertical midpoint sits above that edge. `midpoints` lists the
 * destination's cards (the dragged one excluded) top to bottom.
 */
export function dropIndex(midpoints: readonly number[], top: number): number {
  let index = 0;
  for (const mid of midpoints) {
    if (mid > top) break;
    index += 1;
  }
  return index;
}

/**
 * Apply a move to a list locally, exactly the way the store's `move_to`
 * does: lift the item out of its column, slot it into the destination
 * (counted without the item), and renumber whichever columns changed.
 */
export function moveInList(
  todos: readonly Todo[],
  id: number,
  status: TodoStatus,
  index: number,
  columns: readonly Column[],
): Todo[] {
  const moved = todos.find((t) => t.id === id);
  if (!moved) return [...todos];

  const grouped = byColumn(todos, columns);
  const from = (grouped[moved.status] ?? []).filter((t) => t.id !== id);
  const target = (grouped[status] ?? []).filter((t) => t.id !== id);
  const at = Math.max(0, Math.min(index, target.length));
  const done = columns.find((c) => c.key === status)?.is_done ?? false;
  target.splice(at, 0, { ...moved, status, done });

  const out: Todo[] = [];
  for (const column of columns) {
    const list =
      column.key === status
        ? target
        : column.key === moved.status
          ? from
          : grouped[column.key] ?? [];
    list.forEach((t, slot) => out.push({ ...t, position: slot }));
  }
  return out;
}

export type DueBadge = {
  /** Short label for the card, e.g. "Today" or "Dec 24". */
  label: string;
  kind: "overdue" | "today" | "upcoming";
  /** Full wording for tooltips and assistive tech. */
  title: string;
};

function isoDate(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Short local "Mon D" (with the year when it differs from `now`). */
function shortDate(d: Date, now: Date): string {
  const opts: Intl.DateTimeFormatOptions =
    d.getFullYear() === now.getFullYear()
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" };
  return d.toLocaleDateString(undefined, opts);
}

/** Describe a normalized YYYY-MM-DD due date relative to `today` (also
 *  YYYY-MM-DD; defaults to the real date). A finished item is never
 *  "overdue" — it is done. */
export function dueBadge(
  due: string,
  today = isoDate(new Date()),
  finished = false,
): DueBadge {
  const d = new Date(due + "T00:00:00");
  if (Number.isNaN(d.getTime())) return { label: due, kind: "upcoming", title: `Due ${due}` };
  const now = new Date(today + "T00:00:00");
  // Local midnights: a DST shift inside the interval is under an hour, so
  // rounding gives the whole-day distance.
  const days = Math.round((d.getTime() - now.getTime()) / 86_400_000);
  const date = shortDate(d, now);
  if (days === 0) return { label: "Today", kind: "today", title: "Due today" };
  if (days === 1) return { label: "Tomorrow", kind: "upcoming", title: "Due tomorrow" };
  if (days < 0 && !finished) {
    return { label: date, kind: "overdue", title: `Overdue · due ${date}` };
  }
  if (days > 0 && days <= 6) {
    const weekday = d.toLocaleDateString(undefined, { weekday: "short" });
    return { label: weekday, kind: "upcoming", title: `Due ${weekday}, ${date}` };
  }
  return { label: date, kind: "upcoming", title: `Due ${date}` };
}
