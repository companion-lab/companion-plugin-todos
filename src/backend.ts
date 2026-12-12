// Backend access layer: typed wrappers over ctx.backend.call plus the
// todos-changed push-event hook, mirroring the calendar plugin's backend.ts.
// The board is paged: it loads one page per column and fetches more as a
// column scrolls, so showing the tab never pulls the whole list. The backend
// also emits `todos-changed` when the avatar's todo tools change the same
// store, so both windows stay in sync with whatever path made the change.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PluginContext } from "@companion-lab/plugin";

export type TodoPriority = "low" | "normal" | "high";

/** A board column's stable key (e.g. "todo", "on_review"). Columns are
 *  user-defined, so this is a plain string rather than a fixed union. */
export type TodoStatus = string;

/** A board column, left to right. `is_done` marks finished columns. */
export type Column = {
  key: string;
  label: string;
  position: number;
  is_done: boolean;
};

export type Todo = {
  id: number;
  text: string;
  description: string | null;
  done: boolean;
  due: string | null;
  priority: TodoPriority | null;
  created_at: string;
  updated_at: string;
  status: TodoStatus;
  /** Slot inside the column, 0 = top. */
  position: number;
};

/** One column's slice of cards. */
export type ColumnPage = {
  status: TodoStatus;
  todos: Todo[];
  has_more: boolean;
  total: number;
};

/** The board's first paint: columns plus the first page of each. */
export type BoardReply = { columns: Column[]; pages: ColumnPage[] };

/** One more page of a single column. */
export type PageReply = {
  columns: Column[];
  status: TodoStatus;
  todos: Todo[];
  has_more: boolean;
  total: number;
};

/** Mutations reply with the columns only; the board reloads its pages. */
export type MutationReply = { columns: Column[] };

export type MoveInput = { id: number; status: TodoStatus; index: number };

export function makeTodosApi(ctx: PluginContext) {
  const call = <T>(method: string, payload?: unknown) =>
    ctx.backend.call<T>(method, payload);
  return {
    board: (limit: number) => call<BoardReply>("todo.board", { limit }),
    page: (status: TodoStatus, offset: number, limit: number) =>
      call<PageReply>("todo.page", { status, offset, limit }),
    create: (input: {
      text: string;
      description?: string | null;
      due?: string | null;
      priority?: TodoPriority | null;
      status?: TodoStatus;
    }) => call<MutationReply>("todo.create", input),
    update: (input: {
      id: number;
      text?: string;
      description?: string | null;
      due?: string | null;
      priority?: TodoPriority | null;
      done?: boolean;
      status?: TodoStatus;
    }) => call<MutationReply>("todo.update", input),
    /** Drop an item in a column slot. `index` counts the destination's
     *  cards without the item itself. */
    move: (input: MoveInput) => call<MutationReply>("todo.move", input),
    remove: (id: number) => call<MutationReply>("todo.delete", { id }),
    clearDone: () => call<MutationReply>("todo.clear_done", {}),
    addColumn: (label: string) => call<MutationReply>("column.create", { label }),
    updateColumn: (input: { key: string; label?: string; is_done?: boolean }) =>
      call<MutationReply>("column.update", input),
    moveColumn: (key: string, index: number) =>
      call<MutationReply>("column.move", { key, index }),
    removeColumn: (key: string) => call<MutationReply>("column.delete", { key }),
  };
}

export type TodosApi = ReturnType<typeof makeTodosApi>;

/** Cards fetched per column per page. */
export const PAGE_SIZE = 50;

/** What the board holds for one column: loaded cards plus the paging state. */
export type LoadedPage = {
  cards: Todo[];
  hasMore: boolean;
  total: number;
  loading: boolean;
};

/**
 * Live, paged board. Each column starts with one page and fetches more as
 * its list scrolls (`loadMore`). A `todos-changed` push (from this window or
 * the avatar) reloads the pages already on screen, keeping their depth.
 */
export function useTodos(ctx: PluginContext) {
  // The api object is cheap; keep a stable ref so hooks below stay put.
  const api = makeTodosApi(ctx);
  const [columns, setColumns] = useState<Column[]>([]);
  const [pages, setPages] = useState<Record<TodoStatus, LoadedPage>>({});
  const [error, setError] = useState<string | null>(null);

  // Callbacks read the latest pages without having to re-subscribe.
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  // Bumped whenever a reload replaces the pages, so a late page reply from
  // the old view is dropped instead of mixing two snapshots.
  const generation = useRef(0);
  const inflight = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  const applyBoard = useCallback((reply: BoardReply) => {
    generation.current += 1;
    setColumns(reply.columns);
    setPages(
      Object.fromEntries(
        reply.pages.map((p) => [
          p.status,
          {
            cards: p.todos,
            hasMore: p.has_more,
            total: p.total,
            loading: false,
          },
        ]),
      ),
    );
  }, []);

  const refresh = useCallback(() => {
    // Coalesce bursts (a mutation plus its push) into one board fetch, and
    // run once more when another refresh was asked for mid-flight.
    if (inflight.current) {
      again.current = true;
      return inflight.current;
    }
    const load = async () => {
      do {
        again.current = false;
        // Reload everything already scrolled into view; never less than a page.
        const depth = Object.values(pagesRef.current).reduce(
          (n, p) => Math.max(n, p.cards.length),
          PAGE_SIZE,
        );
        try {
          applyBoard(await api.board(depth));
          setError(null);
        } catch (e) {
          // Backend not ready yet (or the tab is open while it loads); the
          // next push event re-syncs.
          setError(e instanceof Error ? e.message : String(e));
        }
      } while (again.current);
      inflight.current = null;
    };
    inflight.current = load();
    return inflight.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyBoard]);

  useEffect(() => {
    void refresh();
    // The Rust backend emits this after any mutation — from the UI or from
    // the avatar's todos__todo_* tools in any window.
    return ctx.events.on("todos-changed", () => void refresh());
  }, [refresh, ctx]);

  /** Fetch the next page of one column; the scroll sentinel calls this. */
  const loadMore = useCallback(async (status: TodoStatus) => {
    const page = pagesRef.current[status];
    if (!page || page.loading || !page.hasMore) return;
    const gen = generation.current;
    setPages((prev) =>
      prev[status] ? { ...prev, [status]: { ...prev[status], loading: true } } : prev,
    );
    try {
      const reply = await api.page(status, page.cards.length, PAGE_SIZE);
      if (gen !== generation.current) return; // a reload replaced the board
      setColumns(reply.columns);
      setPages((prev) => {
        const current = prev[status];
        if (!current) return prev;
        const seen = new Set(current.cards.map((t) => t.id));
        return {
          ...prev,
          [status]: {
            cards: [...current.cards, ...reply.todos.filter((t) => !seen.has(t.id))],
            hasMore: reply.has_more,
            total: reply.total,
            loading: false,
          },
        };
      });
      setError(null);
    } catch (e) {
      setPages((prev) =>
        prev[status] ? { ...prev, [status]: { ...prev[status], loading: false } } : prev,
      );
      setError(e instanceof Error ? e.message : String(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = useCallback(
    async (fn: () => Promise<MutationReply>) => {
      try {
        const reply = await fn();
        setColumns(reply.columns);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      await refresh();
    },
    [refresh],
  );

  const create = useCallback(
    (input: Parameters<TodosApi["create"]>[0]) => run(() => api.create(input)),
    [run],
  );
  const update = useCallback(
    (input: Parameters<TodosApi["update"]>[0]) => run(() => api.update(input)),
    [run],
  );
  const move = useCallback(
    (input: MoveInput) => run(() => api.move(input)),
    [run],
  );
  const remove = useCallback((id: number) => run(() => api.remove(id)), [run]);
  const clearDone = useCallback(() => run(() => api.clearDone()), [run]);
  const addColumn = useCallback(
    (label: string) => run(() => api.addColumn(label)),
    [run],
  );
  const updateColumn = useCallback(
    (input: Parameters<TodosApi["updateColumn"]>[0]) =>
      run(() => api.updateColumn(input)),
    [run],
  );
  const moveColumn = useCallback(
    (key: string, index: number) => run(() => api.moveColumn(key, index)),
    [run],
  );
  const removeColumn = useCallback(
    (key: string) => run(() => api.removeColumn(key)),
    [run],
  );

  // Flat view of what is loaded, for lookups (the live card being edited, a
  // card that vanished mid-drag) and for the board's own bookkeeping.
  const todos = useMemo(
    () => columns.flatMap((c) => pages[c.key]?.cards ?? []),
    [columns, pages],
  );
  const total = useMemo(
    () => columns.reduce((n, c) => n + (pages[c.key]?.total ?? 0), 0),
    [columns, pages],
  );

  return {
    columns,
    pages,
    todos,
    total,
    error,
    refresh,
    loadMore,
    create,
    update,
    move,
    remove,
    clearDone,
    addColumn,
    updateColumn,
    moveColumn,
    removeColumn,
  };
}
