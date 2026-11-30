// Backend access layer: typed wrappers over ctx.backend.call plus the
// todos-changed push-event hook, mirroring the calendar plugin's backend.ts.
// Every mutation returns the fresh list, and the backend also emits
// `todos-changed` when the avatar's todo tools change the same store, so
// both windows stay in sync with whatever path made the change.

import { useCallback, useEffect, useState } from "react";
import type { PluginContext } from "@companion-lab/plugin";

export type TodoPriority = "low" | "normal" | "high";

export type Todo = {
  id: number;
  text: string;
  description: string | null;
  done: boolean;
  due: string | null;
  priority: TodoPriority | null;
  created_at: string;
  updated_at: string;
};

type ListReply = { todos: Todo[] };

export function makeTodosApi(ctx: PluginContext) {
  return {
    list: () => ctx.backend.call<ListReply>("todo.list").then((r) => r.todos),
    create: (input: {
      text: string;
      description?: string | null;
      due?: string | null;
      priority?: TodoPriority | null;
    }) => ctx.backend.call<ListReply>("todo.create", input).then((r) => r.todos),
    update: (input: {
      id: number;
      text?: string;
      description?: string | null;
      due?: string | null;
      priority?: TodoPriority | null;
      done?: boolean;
    }) => ctx.backend.call<ListReply>("todo.update", input).then((r) => r.todos),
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
      }
    },
    [],
  );

  const create = useCallback(
    (input: { text: string; due?: string | null; priority?: TodoPriority | null }) =>
      run(() => api.create(input)),
    [run],
  );
  const update = useCallback(
    (input: Parameters<TodosApi["update"]>[0]) => run(() => api.update(input)),
    [run],
  );
  const remove = useCallback((id: number) => run(() => api.remove(id)), [run]);
  const clearDone = useCallback(() => run(() => api.clearDone()), [run]);

  return { todos, error, refresh, create, update, remove, clearDone };
}
