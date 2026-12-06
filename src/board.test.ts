// Board bookkeeping (src/board.ts). The move tests mirror the Rust store's
// move_to cases: the board reorders cards locally before the store replies,
// so the two must land a card in the very same slot.

import { describe, expect, it } from "vitest";
import { byColumn, dropIndex, dueBadge, moveInList } from "./board";
import type { Todo } from "./backend";

const card = (
  id: number,
  status: Todo["status"],
  position: number,
  extra: Partial<Todo> = {},
): Todo => ({
  id,
  text: `card ${id}`,
  description: null,
  done: status === "done",
  due: null,
  priority: null,
  created_at: "",
  updated_at: "",
  status,
  position,
  ...extra,
});

/** Texts of each column, top to bottom. */
const layout = (todos: Todo[]) => {
  const columns = byColumn(todos);
  return Object.fromEntries(
    Object.entries(columns).map(([status, cards]) => [
      status,
      cards.map((t) => t.text),
    ]),
  );
};

describe("byColumn", () => {
  it("groups by column and orders by slot, then id", () => {
    const columns = byColumn([
      card(2, "todo", 1),
      card(3, "done", 0),
      card(1, "todo", 0),
      card(4, "in_progress", 0),
    ]);
    expect(columns.todo.map((t) => t.id)).toEqual([1, 2]);
    expect(columns.in_progress.map((t) => t.id)).toEqual([4]);
    expect(columns.done.map((t) => t.id)).toEqual([3]);
  });

  it("breaks slot ties by id, as the store does", () => {
    const columns = byColumn([card(9, "todo", 0), card(4, "todo", 0)]);
    expect(columns.todo.map((t) => t.id)).toEqual([4, 9]);
  });
});

describe("dropIndex", () => {
  const midpoints = [30, 80, 130];

  it("is 0 above the first card and in an empty column", () => {
    expect(dropIndex(midpoints, 5)).toBe(0);
    expect(dropIndex([], 500)).toBe(0);
  });

  it("counts the cards whose midpoint is above the card's top edge", () => {
    expect(dropIndex(midpoints, 55)).toBe(1);
    expect(dropIndex(midpoints, 104)).toBe(2);
  });

  it("lands past the last card below it, and exactly on a midpoint counts it", () => {
    expect(dropIndex(midpoints, 400)).toBe(3);
    expect(dropIndex(midpoints, 80)).toBe(2);
  });
});

describe("moveInList", () => {
  const board = () => [
    card(1, "todo", 0),
    card(2, "todo", 1),
    card(3, "todo", 2),
    card(4, "todo", 3),
  ];

  it("reorders within a column, counting slots without the moved card", () => {
    expect(layout(moveInList(board(), 1, "todo", 3))).toEqual({
      todo: ["card 2", "card 3", "card 4", "card 1"],
      in_progress: [],
      done: [],
    });
    expect(layout(moveInList(board(), 4, "todo", 0)).todo).toEqual([
      "card 4",
      "card 1",
      "card 2",
      "card 3",
    ]);
    expect(layout(moveInList(board(), 1, "todo", 1)).todo).toEqual([
      "card 2",
      "card 1",
      "card 3",
      "card 4",
    ]);
  });

  it("clamps an out-of-range slot instead of dropping the card", () => {
    expect(layout(moveInList(board(), 1, "todo", 99)).todo).toEqual([
      "card 2",
      "card 3",
      "card 4",
      "card 1",
    ]);
    expect(layout(moveInList(board(), 4, "todo", -5)).todo).toEqual([
      "card 4",
      "card 1",
      "card 2",
      "card 3",
    ]);
  });

  it("moves between columns and renumbers both sides", () => {
    const todos = [
      card(1, "todo", 0),
      card(2, "todo", 1),
      card(3, "todo", 2),
      card(7, "in_progress", 0),
      card(8, "in_progress", 1),
    ];
    const moved = moveInList(todos, 1, "in_progress", 1);
    expect(layout(moved)).toEqual({
      todo: ["card 2", "card 3"],
      in_progress: ["card 7", "card 1", "card 8"],
      done: [],
    });
    const slots = (status: Todo["status"]) =>
      byColumn(moved)[status].map((t) => t.position);
    expect(slots("todo")).toEqual([0, 1]);
    expect(slots("in_progress")).toEqual([0, 1, 2]);
  });

  it("keeps done in step with the column", () => {
    expect(moveInList(board(), 2, "done", 0).find((t) => t.id === 2)?.done).toBe(true);
    const done = [card(5, "done", 0, { done: true })];
    expect(moveInList(done, 5, "todo", 0).find((t) => t.id === 5)?.done).toBe(false);
  });

  it("leaves the list untouched for an id it does not hold", () => {
    const todos = board();
    expect(moveInList(todos, 4242, "done", 0)).toEqual(todos);
  });

  it("does not mutate the input", () => {
    const todos = board();
    const snapshot = structuredClone(todos);
    moveInList(todos, 1, "done", 0);
    expect(todos).toEqual(snapshot);
  });
});

describe("dueBadge", () => {
  // A Saturday, so "tomorrow" and the next days are unambiguous weekdays.
  const today = "2026-12-05";
  const local = (y: number, m: number, d: number, opts: object) =>
    new Date(y, m, d).toLocaleDateString(undefined, opts);
  const kind = (due: string) => dueBadge(due, today).kind;

  it("flags today, tomorrow, and overdue", () => {
    expect(dueBadge("2026-12-05", today)).toMatchObject({ kind: "today", label: "Today" });
    expect(dueBadge("2026-12-06", today)).toMatchObject({
      kind: "upcoming",
      label: "Tomorrow",
    });
    expect(dueBadge("2026-12-04", today)).toMatchObject({ kind: "overdue" });
    expect(dueBadge("2025-01-01", today).kind).toBe("overdue");
  });

  it("names the weekday inside the coming week", () => {
    const expected = new Date(2026, 11, 9).toLocaleDateString(undefined, { weekday: "short" });
    expect(dueBadge("2026-12-09", today).label).toBe(expected);
    expect(kind("2026-12-09")).toBe("upcoming");
  });

  it("falls back to the date beyond a week, adding the year when it changes", () => {
    const short = { month: "short", day: "numeric" } as const;
    expect(dueBadge("2026-12-15", today).label).toBe(local(2026, 11, 15, short));
    expect(dueBadge("2027-01-05", today).label).toBe(
      local(2027, 0, 5, { ...short, year: "numeric" }),
    );
  });

  it("carries a full wording for tooltips", () => {
    expect(dueBadge("2026-12-04", today).title).toBe(
      `Overdue · due ${local(2026, 11, 4, { month: "short", day: "numeric" })}`,
    );
    expect(dueBadge("2026-12-05", today).title).toBe("Due today");
  });

  it("never calls a finished card overdue", () => {
    expect(dueBadge("2026-12-04", today, true)).toMatchObject({ kind: "upcoming" });
    expect(dueBadge("2026-12-04", today, true).title).toBe(
      `Due ${local(2026, 11, 4, { month: "short", day: "numeric" })}`,
    );
    // Unfinished cards are unaffected by the flag.
    expect(dueBadge("2026-12-04", today, false).kind).toBe("overdue");
  });

  it("shows an unparseable date verbatim rather than crashing", () => {
    expect(dueBadge("eventually", today)).toEqual({
      label: "eventually",
      kind: "upcoming",
      title: "Due eventually",
    });
  });
});
