// Todos feature plugin: a kanban board settings tab (UI), with all data
// living in the Rust backend's SQLite store (`todos.db` in the plugin's data
// dir). The avatar mutates the same board through the todos__todo_* tools
// the backend registers; changes from either side propagate via
// todos-changed.

import { definePlugin, type PluginContext } from "@companion-lab/plugin";
import { TodoBoard } from "./TodoBoard";

export default definePlugin((ctx: PluginContext) => {
  ctx.log.info("activating todos plugin");

  // Settings: the tab is the board itself. It is a whole-tab component
  // rather than a section card — in the fixed-width settings window every
  // pixel of card padding is a narrower column.
  ctx.settings.registerTab({
    id: "todos",
    label: "Todos",
    group: "Companion",
    order: 32,
    desc: "A kanban board you and the avatar both maintain. Drag cards between columns; click one to edit.",
    icon: ({ className }: { className?: string }) => (
      <svg className={className} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="4" ry="4" /><path d="m8 12 3 3 5-6" /></svg>
    ),
    component: function TodoBoardViaCtx() {
      return <TodoBoard ctx={ctx} />;
    },
  });
});
