// Backend access layer: typed wrappers over ctx.backend.call plus the
// todos-changed push-event hook, mirroring the calendar plugin's backend.ts.
// Every mutation returns the fresh list, and the backend also emits
// `todos-changed` when the avatar's todo tools change the same store, so
// both windows stay in sync with whatever path made the change.

import { useCallback, useEffect, useState } from "react";
import type { PluginContext } from "@companion-lab/plugin";
import { moveInList } from "./board";

export type TodoPriority = "low" | "normal" | "high";

/** Board columns, left to right (see STATUSES in board.ts). */
export type TodoStatus = "todo" | "in_progress" | "done";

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

type ListReply = { todos: Todo[] };

export type MoveInput = { id: number; status: TodoStatus; index: number };

export function makeTodosApi(ctx: PluginContext) {
  return {
    list: () => ctx.backend.call<ListReply>("todo.list").then((r) => r.todos),
    create: (input: {
      text: string;
      description?: string | null;
      due?: string | null;
      priority?: TodoPriority | null;
      status?: TodoStatus;
    }) => ctx.backend.call<ListReply>("todo.create", input).then((r) => r.todos),
    update: (input: {
      id: number;
      text?: string;
      description?: string | null;
      due?: string | null;
      priority?: TodoPriority | null;
      done?: boolean;
      status?: TodoStatus;
    }) => ctx.backend.call<ListReply>("todo.update", input).then((r) => r.todos),
    /** Drop an item in a column slot. `index` counts the destination's
     *  cards without the item itself. */
    move: (input: MoveInput) =>
      ctx.backend.call<ListReply>("todo.move", input).then((r) => r.todos),
    remove: (id: number) =>
      ctx.backend.call<ListReply>("todo.delete", { id }).then((r) => r.todos),
    clearDone: () =>
      ctx.backend.call<ListReply>("todo.clear_done", {}).then((r) => r.todos),
  };
}

export type TodosApi = ReturnType<typeof makeTodosApi>;

/** Live todo list: refreshed on mount and on every todos-changed push. */
export function useTodos(ctx: PluginContext) {
  // The api object is cheap; keep a stable ref so hooks below stay put.
  const api = makeTodosApi(ctx);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setTodos(await api.list());
      setError(null);
    } catch (e) {
      // Backend not ready yet (or the tab is open while the backend loads);
      // the next push event re-syncs.
      setError(e instanceof Error ? e.message : String(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void refresh();
    // The Rust backend emits this after any mutation — from the UI or from
    // the avatar's todos__todo_* tools in any window.
    return ctx.events.on("todos-changed", () => void refresh());
  }, [refresh, ctx]);

  const run = useCallback(
    async (fn: () => Promise<Todo[]>) => {
      try {
        setTodos(await fn());
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        // A move may already have reshuffled the list locally; fall back to
        // what the store really holds, without clearing the error.
        api.list().then(setTodos).catch(() => {});
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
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
    (input: MoveInput) => {
      // The card is already lying where it was dropped; keep it there while
      // the store confirms.
      setTodos((prev) =>
        moveInList(prev, input.id, input.status, input.index),
      );
      return run(() => api.move(input));
    },
    [run],
  );
  const remove = useCallback((id: number) => run(() => api.remove(id)), [run]);
  const clearDone = useCallback(() => run(() => api.clearDone()), [run]);

  return { todos, error, refresh, create, update, move, remove, clearDone };
}
