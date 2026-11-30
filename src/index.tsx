// Todos feature plugin: settings tab + section (UI), with all data living
// in the Rust backend's SQLite store (`todos.db` in the plugin's data dir).
// The avatar mutates the same list through the todos__todo_* tools the
// backend registers; changes from either side propagate via todos-changed.

import { definePlugin, type PluginContext } from "@companion-lab/plugin";
import { TodoSection } from "./TodoSection";

export default definePlugin((ctx: PluginContext) => {
  ctx.log.info("activating todos plugin");

  // Settings: the tab holds one section (the list itself).
  ctx.settings.registerTab({
    id: "todos",
    label: "Todos",
    group: "Companion",
    order: 32,
    desc: "A shared todo list you and the avatar both maintain.",
    icon: ({ className }: { className?: string }) => (
      <svg className={className} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="4" ry="4" /><path d="m8 12 3 3 5-6" /></svg>
    ),
  });
  ctx.settings.registerSection({
    id: "todos.list",
    tabId: "todos",
    slot: "top",
    order: 100,
    component: function TodoSectionViaCtx() {
      return <TodoSection ctx={ctx} />;
    },
  });
});
