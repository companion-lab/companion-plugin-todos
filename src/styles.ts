// Styles for the todos plugin, inlined: plugin bundles cannot rely on the
// host loading a separate stylesheet (see the calendar plugin's styles.ts).
// Only the pieces the host UI kit can't express live here — rows, badges,
// filter chips — and they read the settings window's design tokens
// (settings.css :root) so the section matches the rest of the app.

let injected = false;

export function injectStyles(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  const style = document.createElement("style");
  style.id = "todos-plugin-styles";
  style.textContent = TODOS_CSS;
  document.head.appendChild(style);
}

const TODOS_CSS = `
.todos-toolbar { display: flex; align-items: center; gap: 6px; margin-bottom: 12px; }
.todos-chip {
  font-family: var(--font-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.12em; text-transform: uppercase;
  padding: 4px 11px; border-radius: 999px; cursor: pointer;
  background: transparent; color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
  transition: all 0.2s ease;
}
.todos-chip:hover { color: var(--text-primary); border-color: rgba(168, 85, 247, 0.35); }
.todos-chip.active {
  background: var(--accent-subtle); color: var(--accent-soft);
  border-color: rgba(168, 85, 247, 0.4);
}
.todos-list { display: flex; flex-direction: column; gap: 6px; }
.todos-row {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 12px;
  background: var(--bg-input);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  transition: border-color 0.2s ease;
}
.todos-row:hover { border-color: rgba(168, 85, 247, 0.35); }
.todos-row.done { opacity: 0.5; }
.todos-row.done .todos-text { text-decoration: line-through; }
.todos-check { accent-color: var(--accent); width: 15px; height: 15px; margin: 0; cursor: pointer; flex-shrink: 0; }
.todos-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; cursor: default; }
.todos-body .todos-text { flex: none; }
.todos-editrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.todos-text { min-width: 0; font-size: 13px; line-height: 1.4; color: var(--text-primary); overflow-wrap: anywhere; }
.todos-desc {
  font-size: 11.5px; line-height: 1.45; color: var(--text-secondary);
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.todos-badge {
  font-family: var(--font-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
  padding: 3px 9px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;
  background: rgba(255, 255, 255, 0.05); border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}
.todos-badge.due { background: var(--accent-subtle); border-color: rgba(168, 85, 247, 0.3); color: var(--accent-soft); }
.todos-badge.overdue { background: var(--danger-subtle); border-color: rgba(251, 113, 133, 0.3); color: var(--danger); }
.todos-badge.high { background: var(--accent-subtle); border-color: rgba(168, 85, 247, 0.3); color: var(--accent-soft); }
.todos-badge.low { opacity: 0.6; }
.todos-x {
  background: transparent; border: 0; color: var(--text-muted);
  cursor: pointer; font-size: 13px; line-height: 1; padding: 3px 5px;
  border-radius: 6px; flex-shrink: 0; transition: all 0.15s ease;
}
.todos-x:hover { color: var(--text-primary); background: rgba(255, 255, 255, 0.06); }
.todos-x.danger:hover { color: var(--danger); background: var(--danger-subtle); }
.todos-empty {
  padding: 20px 8px; text-align: center; font-size: 12px;
  color: var(--text-muted);
  border: 1px dashed var(--border-subtle); border-radius: var(--radius-md);
}
.todos-error { font-size: 12px; color: var(--danger); margin: 8px 0; }
`;
