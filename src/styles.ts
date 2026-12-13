// Styles for the todos plugin, inlined: plugin bundles cannot rely on the
// host loading a separate stylesheet (see the calendar plugin's styles.ts).
// Only the pieces the host UI kit can't express live here — columns, cards,
// composer, editor fields — and they read the settings window's design
// tokens (settings.css :root) so the tab matches the rest of the app.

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
/* ── Board ────────────────────────────────────────────────────────────────
   TodoBoard gives the board a height of its own so it scrolls its columns
   instead of the page: that is what lets the column headers and add-buttons
   stay pinned (position: sticky) while the cards move. It is also the query
   container for the width-dependent layouts at the bottom. */
.todos-board {
  container-type: inline-size;
  /* One row of columns: the board scrolls sideways, each column's card
     list scrolls down on its own (and pages as it does). */
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  min-height: 200px;
  /* Rounds off the pinned headers and footers where they meet the edges. */
  border-radius: var(--radius-md);
}
.todos-board::-webkit-scrollbar-thumb {
  background: rgba(216, 180, 254, 0.22);
}
.todos-board-grid {
  display: grid;
  /* Columns are user-defined: they share the width while they fit and spill
     into a horizontal scroll past that, never wrapping under each other. */
  grid-auto-flow: column;
  grid-auto-columns: minmax(220px, 1fr);
  gap: 8px;
  /* Fill the board, so short columns keep their height as drop targets. */
  min-height: 100%;
  height: 100%;
}

/* ── Columns ────────────────────────────────────────────────────────────── */
/* The lane is an opaque surface, and the pinned header and footer share
   it: cards sliding underneath must disappear behind them, which a
   translucent fill (with or without backdrop-filter) does not guarantee. */
.todos-column {
  --todos-lane: #0c0922;
  position: relative; /* anchors slot offsets and the card toggles */
  display: flex;
  flex-direction: column;
  min-width: 0;
  /* Full board height: the card list inside is the scroller. */
  height: 100%;
  min-height: 0;
  background: var(--todos-lane);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
/* --todos-dot is set per column inline (see colors.ts). */
.todos-column.is-target {
  --todos-lane: #150f2e;
  border-color: rgba(168, 85, 247, 0.55);
}
.todos-colhead,
.todos-colfoot {
  position: sticky;
  z-index: 2;
  background: var(--todos-lane);
  transition: background-color 0.15s ease;
}
.todos-colhead {
  top: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 10px 7px;
  border-radius: calc(var(--radius-md) - 1px) calc(var(--radius-md) - 1px) 0 0;
}
.todos-colname {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
}
.todos-coldot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--todos-dot);
  box-shadow: 0 0 6px var(--todos-dot);
}
.todos-colcount {
  flex: none;
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-secondary);
}
.todos-colmenu {
  flex: none;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.todos-colmenu:hover { background: rgba(255, 255, 255, 0.07); color: var(--text-primary); }
.todos-colmenu:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 1px; }
/* The trailing tile that adds a column. */
.todos-addcol {
  min-height: 120px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1.5px dashed var(--border-subtle);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
}
.todos-addcol:hover {
  border-color: rgba(168, 85, 247, 0.55);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-primary);
}
.todos-addcol:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.todos-cards {
  list-style: none;
  margin: 0;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  /* The per-column scroller: paging hangs off its bottom edge. */
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.todos-cards::-webkit-scrollbar { width: 6px; }
.todos-cards::-webkit-scrollbar-thumb {
  background: rgba(216, 180, 254, 0.22);
  border-radius: 999px;
}
.todos-loading {
  flex: none;
  min-height: 18px;
  padding: 4px;
  text-align: center;
  font-size: 11px;
  color: var(--text-muted);
}
.todos-empty {
  padding: 10px 6px;
  text-align: center;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-muted);
}
.todos-dropgap {
  flex: none;
  border: 1.5px dashed rgba(168, 85, 247, 0.5);
  border-radius: 8px;
  background: rgba(168, 85, 247, 0.07);
}
/* The card in hand, standing in for itself at its aimed-at slot. Its node
   stays in the list while a drag lasts (see useCardDrag), so only what it
   shows changes: everything but the outline goes away. */
.todos-cardwrap.is-lifted .todos-card > *,
.todos-cardwrap.is-lifted .todos-toggle { visibility: hidden; }
.todos-cardwrap.is-lifted .todos-card {
  border: 1.5px dashed rgba(168, 85, 247, 0.5);
  background: rgba(168, 85, 247, 0.07);
  box-shadow: none;
  cursor: grabbing;
}
/* Aimed at another column, or off the board: out of sight, still in the DOM. */
.todos-cardwrap.is-out { display: none; }
.todos-colfoot {
  bottom: 0;
  padding: 0 6px 6px;
  border-radius: 0 0 calc(var(--radius-md) - 1px) calc(var(--radius-md) - 1px);
}

/* ── Cards ──────────────────────────────────────────────────────────────── */
.todos-cardwrap { position: relative; flex: none; }
.todos-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 9px 7px;
  background:
    linear-gradient(145deg, rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0.02)),
    rgba(13, 9, 28, 0.5);
  border: 1px solid var(--border-card);
  border-radius: 8px;
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  transition: border-color 0.15s ease, background-color 0.15s ease;
  /* Priority reads as a stripe down the left edge. */
  box-shadow: inset 3px 0 0 var(--todos-stripe, transparent);
}
.todos-card:hover { border-color: rgba(168, 85, 247, 0.45); }
.todos-card:focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: 2px;
}
.todos-cardwrap.is-high { --todos-stripe: var(--danger); }
.todos-cardwrap.is-low { --todos-stripe: rgba(255, 255, 255, 0.24); }
.todos-card-text {
  font-size: 12.5px;
  line-height: 1.35;
  font-weight: 500;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
.todos-cardwrap.is-done .todos-card-text {
  color: var(--text-secondary);
  text-decoration: line-through;
  text-decoration-color: rgba(255, 255, 255, 0.35);
}
.todos-cardwrap.is-fresh .todos-card { animation: todos-land 0.5s ease-out; }
@keyframes todos-land {
  from {
    border-color: var(--accent-hover);
    box-shadow:
      inset 3px 0 0 var(--todos-stripe, transparent),
      0 0 0 2px rgba(168, 85, 247, 0.6);
  }
}
/* The footer strip always exists: it holds the due chip, the notes mark,
   and room for the toggle, so a card's text never runs under a button. */
.todos-card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-height: 18px;
  padding-right: 24px;
}
.todos-due {
  order: 1;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  white-space: nowrap;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-secondary);
}
.todos-due.is-today { background: var(--accent-subtle); color: var(--accent-soft); }
.todos-due.is-overdue { background: var(--danger-subtle); color: var(--danger); }
.todos-notes { order: 3; display: inline-flex; color: var(--text-muted); }
.todos-toggle {
  position: absolute;
  right: 6px;
  bottom: 6px;
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1.5px solid rgba(255, 255, 255, 0.22);
  background: transparent;
  color: transparent;
  cursor: pointer;
  transition: all 0.15s ease;
}
.todos-toggle:hover {
  border-color: var(--accent-hover);
  background: var(--accent-subtle);
  color: var(--accent-soft);
}
.todos-toggle:focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: 1px;
}
.todos-cardwrap.is-done .todos-toggle {
  border-color: transparent;
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  color: #ffffff;
}

/* ── Column footer: add composer, clear done ────────────────────────────── */
.todos-add {
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 550;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.todos-add:hover { background: rgba(255, 255, 255, 0.05); color: var(--text-primary); }
.todos-add:focus-visible { outline: 2px solid var(--border-focus); }
.todos-add.danger { color: var(--danger); }
.todos-add.danger:hover { background: var(--danger-subtle); }

/* ── Dragging ───────────────────────────────────────────────────────────── */
.todos-ghost {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 10000;
  pointer-events: none;
  will-change: transform;
}
.todos-ghost .todos-card {
  border-color: rgba(168, 85, 247, 0.5);
  box-shadow:
    inset 3px 0 0 var(--todos-stripe, transparent),
    0 14px 30px rgba(0, 0, 0, 0.55);
  transform: rotate(1.5deg);
}
body.todos-dragging,
body.todos-dragging * {
  cursor: grabbing !important;
  user-select: none;
  -webkit-user-select: none;
}

/* ── Card / column modals ────────────────────────────────────────────────
   The overlay and its pop animation are the host's; the sheet inside is
   ours: a titled header, a scrolling body and a pinned action bar, so a
   long form never pushes Save off-screen. The fill is opaque because the
   host's is 92% translucent and relies on backdrop-filter, which not every
   engine composites the same way. */
.modal-card.todos-sheet {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 540px;
  max-height: min(86vh, 720px);
  max-height: min(86dvh, 720px);
  padding: 0;
  overflow: hidden;
  background:
    radial-gradient(120% 90% at 100% 0%, rgba(168, 85, 247, 0.14), transparent 55%),
    linear-gradient(145deg, rgba(255, 255, 255, 0.05), transparent 40%),
    #0d0821;
  border-color: rgba(168, 85, 247, 0.22);
  box-shadow:
    0 30px 80px rgba(0, 0, 0, 0.6),
    0 0 0 1px rgba(168, 85, 247, 0.08),
    0 0 60px rgba(168, 85, 247, 0.12);
}
.todos-sheet-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 16px 14px 14px 18px;
  border-bottom: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.015);
}
.todos-sheet-heading {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 11px;
}
.todos-sheet-icon {
  flex: none;
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(168, 85, 247, 0.28);
  border-radius: 10px;
  background: linear-gradient(135deg, rgba(168, 85, 247, 0.22), rgba(59, 130, 246, 0.12));
  color: var(--accent-soft);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
.todos-sheet-titles {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.todos-sheet-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.15px;
  color: var(--text-primary);
}
.todos-sheet-sub {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.3;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.todos-sheet-head .modal-x { margin-top: -2px; }
.todos-sheet-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 16px 18px 6px;
  scrollbar-gutter: stable;
}
.todos-sheet-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.02);
}
.todos-sheet-foot .btn-danger { margin-right: auto; }
/* The ⌘↵ / Ctrl↵ hint inside a submit button. */
.todos-kbd {
  margin-left: 7px;
  padding: 1px 4px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.18);
  font-family: var(--font-mono);
  font-size: 9px;
  line-height: 1.4;
  opacity: 0.75;
}

/* ── Modal fields ──────────────────────────────────────────────────────── */
/* Host inputs are 4px-rounded with a flat fill; inside the sheet they take
   its softer geometry and an accent focus ring instead. */
.todos-sheet-body input,
.todos-sheet-body textarea {
  border-radius: 9px !important;
  border-color: rgba(255, 255, 255, 0.1) !important;
  background: rgba(8, 4, 22, 0.55) !important;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.todos-sheet-body input:focus,
.todos-sheet-body textarea:focus {
  outline: none;
  border-color: rgba(168, 85, 247, 0.55) !important;
  box-shadow: 0 0 0 3px rgba(168, 85, 247, 0.12);
}
.todos-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
}
.todos-field:last-child { margin-bottom: 8px; }
.todos-label {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-secondary);
}
.todos-labelrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
/* Choice chips: columns carry their board dot, priority carries its colour. */
.todos-seg {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
}
.todos-seg-btn {
  flex: 1 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.todos-seg-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.todos-seg-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.todos-seg-btn:hover { background: rgba(255, 255, 255, 0.05); color: var(--text-primary); }
.todos-seg-btn[aria-pressed="true"] {
  background: var(--accent-subtle);
  border-color: rgba(168, 85, 247, 0.38);
  color: var(--accent-soft);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
}
.todos-seg-btn[data-tone="high"]:not([aria-pressed="true"]) { color: rgba(251, 113, 133, 0.85); }
.todos-seg-btn[data-tone="high"][aria-pressed="true"] {
  background: var(--danger-subtle);
  border-color: rgba(251, 113, 133, 0.4);
  color: var(--danger);
}
.todos-seg-btn[data-tone="low"]:not([aria-pressed="true"]) { color: var(--text-muted); }
.todos-seg-btn[data-tone="low"][aria-pressed="true"] {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.12);
  color: var(--text-primary);
}
.todos-seg-btn:focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: 1px;
}
.todos-seg-mini .todos-seg-btn {
  flex: 0 0 auto;
  padding: 2px 9px;
  font-size: 11px;
}
.todos-colpos {
  display: flex;
  gap: 6px;
}
.todos-colpos > * { flex: 1 1 0; }
.todos-date-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.todos-date-row input {
  flex: 1 1 0;
  min-width: 0;
  padding-right: 6px !important;
  /* Native date controls follow this: dark field, light calendar glyph. */
  color-scheme: dark;
}
.todos-date-row input::-webkit-calendar-picker-indicator {
  opacity: 0.55;
  cursor: pointer;
}
.todos-date-row input::-webkit-calendar-picker-indicator:hover { opacity: 1; }
.todos-iconbtn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.todos-iconbtn:hover {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.14);
  color: var(--text-primary);
}
.todos-iconbtn:focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: 1px;
}
.todos-preview {
  min-height: 72px;
  max-height: 160px;
  overflow-y: auto;
  padding: 9px 11px;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-input);
}
.todos-preview-empty {
  display: flex;
  align-items: center;
  color: var(--text-muted);
  font-size: 12px;
}
@media (max-width: 480px) {
  .todos-sheet-head { padding: 14px 12px 12px 14px; }
  .todos-sheet-body { padding: 14px 14px 4px; }
  .todos-sheet-foot { flex-wrap: wrap; padding: 10px 14px; }
  .todos-sheet-foot .btn-danger { margin-right: 0; }
  .todos-sheet-foot > .btn-primary { margin-left: auto; }
}

/* ── Shared ─────────────────────────────────────────────────────────────── */
.todos-error {
  font-size: 12px;
  line-height: 1.45;
  color: var(--danger);
  padding: 6px 10px;
  margin-bottom: 8px;
  border: 1px solid rgba(251, 113, 133, 0.28);
  border-radius: var(--radius-md);
  background: var(--danger-subtle);
}
/* Screen-reader-only announcements (keyboard moves). */
.todos-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* Markdown-rendered notes (src/markdown.tsx): structure comes from the
   markdown itself, so pre-wrap makes way for block layout. */
.todos-md { font-size: 12.5px; line-height: 1.5; color: var(--text-secondary); display: flex; flex-direction: column; gap: 4px; }
.todos-md p { margin: 0; }
.todos-md h1, .todos-md h2, .todos-md h3 {
  margin: 2px 0 0; font-weight: 600; color: var(--text-primary); line-height: 1.3;
}
.todos-md h1 { font-size: 14px; }
.todos-md h2 { font-size: 13.5px; }
.todos-md h3 { font-size: 13px; }
.todos-md ul, .todos-md ol { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 2px; }
.todos-md li { overflow-wrap: anywhere; }
.todos-md li.todos-md-task-open, .todos-md li.todos-md-task-done {
  display: flex; align-items: flex-start;
}
.todos-md ul.todos-md-tasks, .todos-md ol.todos-md-tasks { list-style: none; padding-left: 2px; }
.todos-md-taskbox {
  flex: none; width: 11px; height: 11px; margin: 3px 6px 0 0;
  border: 1px solid var(--border-subtle); border-radius: 3px;
  position: relative;
}
.todos-md-taskbox.is-done {
  background: var(--accent-subtle); border-color: rgba(168, 85, 247, 0.4);
}
.todos-md-taskbox.is-done::after {
  content: "✓"; position: absolute; left: 0; top: 0; width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  font-size: 8px; line-height: 1; color: var(--accent-soft);
}
.todos-md-task-done { color: var(--text-muted); }
.todos-md-task-done .todos-md-task-text { text-decoration: line-through; opacity: 0.8; }
.todos-md code {
  font-family: var(--font-mono); font-size: 11px;
  background: rgba(255, 255, 255, 0.06); border-radius: 4px; padding: 1px 4px;
}
.todos-md pre {
  margin: 0; padding: 6px 8px; overflow-x: auto;
  background: rgba(0, 0, 0, 0.25); border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
}
.todos-md pre code { background: none; padding: 0; }
.todos-md a {
  color: var(--accent-soft); text-decoration: underline; text-underline-offset: 2px;
  overflow-wrap: anywhere;
}
.todos-md a:hover { color: var(--accent); }
.todos-md blockquote {
  margin: 0; padding: 1px 0 1px 8px;
  border-left: 2px solid rgba(168, 85, 247, 0.4);
}
.todos-md hr { border: 0; border-top: 1px solid var(--border-subtle); margin: 2px 0; width: 100%; }
.todos-md del { opacity: 0.75; }

/* ── Width-dependent layouts ────────────────────────────────────────────── */
/* Room to breathe: wider boards (the web client) get fuller cards. */
@container (min-width: 641px) {
  .todos-cards { padding: 8px; gap: 8px; }
  .todos-card { padding: 10px 12px 9px; gap: 5px; }
  .todos-card-text { font-size: 13px; -webkit-line-clamp: 4; }
  .todos-colhead { padding: 10px 12px 8px; }
  .todos-colname, .todos-colcount { font-size: 10px; }
  .todos-colfoot { padding: 0 8px 8px; }
}
/* Narrow containers simply get fewer columns per row: auto-fill already
   drops from many to two to one as the room shrinks. */
`;
