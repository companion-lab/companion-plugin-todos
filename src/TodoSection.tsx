// Todos settings section, built on the host UI kit via ctx.ui (SectionCard,
// TextInput, Select, Button — the same composition the memory plugin's
// sections use) so it matches the settings window's design system. All
// state changes round-trip through the Rust backend's SQLite store, shared
// with the avatar's todos__todo_* tools; the todos-changed push event keeps
// the list live while the avatar works.

import { useState } from "react";
import type { PluginContext } from "@companion-lab/plugin";
import { useTodos, type Todo, type TodoPriority } from "./backend";
import { injectStyles } from "./styles";

injectStyles();

type Filter = "open" | "done" | "all";
type ChangeEvent = { target: { value: string } };

const FILTERS: { key: Filter; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "done", label: "Done" },
  { key: "all", label: "All" },
];

function todayIso(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Compact uppercase badge content for a normalized YYYY-MM-DD due date. */
function dueBadge(due: string): { label: string; overdue: boolean } {
  const d = new Date(due + "T00:00:00");
  if (Number.isNaN(d.getTime())) return { label: due, overdue: false };
  const today = new Date(todayIso() + "T00:00:00");
  const days = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return { label: "today", overdue: false };
  if (days === 1) return { label: "tomorrow", overdue: false };
  if (days < 0) return { label: `${due} · overdue`, overdue: true };
  if (days <= 6) {
    return {
      label: d.toLocaleDateString(undefined, { weekday: "short" }),
      overdue: false,
    };
  }
  return {
    label: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    overdue: false,
  };
}

export function TodoSection({ ctx }: { ctx: PluginContext }) {
  const { SectionCard, TextInput, TextArea, Select, Button } = ctx.ui as Record<string, any>;
  const { todos, error, create, update, remove, clearDone } = useTodos(ctx);
  const [filter, setFilter] = useState<Filter>("open");
  const [draft, setDraft] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [draftDue, setDraftDue] = useState("");
  const [draftPriority, setDraftPriority] = useState<TodoPriority | "none">("none");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editDue, setEditDue] = useState("");

  const visible = todos.filter((t) =>
    filter === "all" ? true : filter === "done" ? t.done : !t.done,
  );
  const openCount = todos.filter((t) => !t.done).length;
  const doneCount = todos.length - openCount;

  const addItem = () => {
    const text = draft.trim();
    if (!text) return;
    void create({
      text,
      description: draftDesc.trim() || null,
      due: draftDue.trim() || null,
      priority: draftPriority === "none" ? null : draftPriority,
    });
    setDraft("");
    setDraftDesc("");
    setDraftDue("");
    setDraftPriority("none");
  };

  const startEdit = (t: Todo) => {
    setEditingId(t.id);
    setEditText(t.text);
    setEditDesc(t.description ?? "");
    setEditDue(t.due ?? "");
  };

  const saveEdit = () => {
    const text = editText.trim();
    if (editingId !== null && text) {
      // The edit row changes text, description, and due together; emptied
      // fields clear what's stored (the backend reads "" as "clear").
      void update({
        id: editingId,
        text,
        description: editDesc.trim() || "",
        due: editDue.trim() || "",
      });
    }
    setEditingId(null);
    setEditText("");
    setEditDesc("");
    setEditDue("");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditText("");
    setEditDesc("");
    setEditDue("");
  };

  // Shared by the single-line edit fields; with several inputs, blur no
  // longer commits (tabbing to the date field would end the edit early) —
  // explicit Save button, Enter, or Escape instead. The description TextArea
  // keeps Enter for newlines and binds only Escape.
  const editKeys = (e: { key: string }) => {
    if (e.key === "Enter") saveEdit();
    if (e.key === "Escape") cancelEdit();
  };

  return (
    <SectionCard
      title="Todos"
      badge={`${openCount} open`}
      action={
        doneCount > 0 ? (
          <Button variant="ghost" onClick={() => void clearDone()}>
            Clear done ({doneCount})
          </Button>
        ) : undefined
      }
    >
      <div className="todos-toolbar" role="group" aria-label="Filter">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`todos-chip${f.key === filter ? " active" : ""}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <TextInput
            placeholder="New todo…"
            value={draft}
            style={{ width: "auto", flex: "1 1 200px" }}
            onChange={(e: ChangeEvent) => setDraft(e.target.value)}
            onKeyDown={(e: { key: string }) => e.key === "Enter" && addItem()}
            aria-label="New todo text"
          />
          <TextInput
            type="date"
            value={draftDue}
            style={{ width: "auto", flex: "0 1 160px" }}
            onChange={(e: ChangeEvent) => setDraftDue(e.target.value)}
            onKeyDown={(e: { key: string }) => e.key === "Enter" && addItem()}
            aria-label="New todo due date"
          />
          <Select
            value={draftPriority}
            style={{ flex: "0 0 auto" }}
            onChange={(e: ChangeEvent) => setDraftPriority(e.target.value as TodoPriority | "none")}
            aria-label="New todo priority"
          >
            <option value="none">No priority</option>
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </Select>
          <Button variant="primary" onClick={addItem} disabled={!draft.trim()}>
            Add
          </Button>
        </div>
        <TextArea
          placeholder="Description (optional)"
          value={draftDesc}
          rows={2}
          style={{ width: "100%" }}
          onChange={(e: ChangeEvent) => setDraftDesc(e.target.value)}
          aria-label="New todo description"
        />
      </div>

      {error && <div className="todos-error">{error}</div>}

      <div className="todos-list">
        {visible.length === 0 ? (
          <div className="todos-empty">
            {filter === "open" && openCount === 0
              ? "Nothing open. Add a todo above, or ask the avatar to add one."
              : filter === "done"
                ? "No completed todos."
                : "No todos yet."}
          </div>
        ) : (
          visible.map((t) => (
            <div key={t.id} className={`todos-row${t.done ? " done" : ""}`}>
              <input
                type="checkbox"
                className="todos-check"
                checked={t.done}
                onChange={() => void update({ id: t.id, done: !t.done })}
                aria-label={t.done ? `Reopen ${t.text}` : `Complete ${t.text}`}
              />
              {editingId === t.id ? (
                <div className="todos-body">
                  <div className="todos-editrow">
                    <TextInput
                      autoFocus
                      value={editText}
                      style={{ width: "auto", flex: "1 1 120px", minWidth: 0 }}
                      onChange={(e: ChangeEvent) => setEditText(e.target.value)}
                      onKeyDown={editKeys}
                      aria-label="Edit todo text"
                    />
                    <TextInput
                      type="date"
                      value={editDue}
                      style={{ width: "auto", flex: "0 1 160px" }}
                      onChange={(e: ChangeEvent) => setEditDue(e.target.value)}
                      onKeyDown={editKeys}
                      aria-label="Edit todo due date"
                    />
                    {editDue && (
                      <button
                        type="button"
                        className="todos-x"
                        title="Clear due date"
                        onClick={() => setEditDue("")}
                      >
                        ⌫
                      </button>
                    )}
                    <button
                      type="button"
                      className="todos-x"
                      title="Save changes"
                      onClick={saveEdit}
                    >
                      ✓
                    </button>
                    <button
                      type="button"
                      className="todos-x danger"
                      title="Cancel editing"
                      onClick={cancelEdit}
                    >
                      ✕
                    </button>
                  </div>
                  <TextArea
                    value={editDesc}
                    rows={2}
                    placeholder="Description (optional)"
                    style={{ width: "100%" }}
                    onChange={(e: ChangeEvent) => setEditDesc(e.target.value)}
                    onKeyDown={(e: { key: string }) => e.key === "Escape" && cancelEdit()}
                    aria-label="Edit todo description"
                  />
                </div>
              ) : (
                <div className="todos-body" onDoubleClick={() => startEdit(t)}>
                  <span className="todos-text">{t.text}</span>
                  {t.description && <span className="todos-desc">{t.description}</span>}
                </div>
              )}
              {t.due &&
                (() => {
                  const badge = dueBadge(t.due);
                  return (
                    <span className={`todos-badge${badge.overdue ? " overdue" : " due"}`}>
                      {badge.label}
                    </span>
                  );
                })()}
              {t.priority && t.priority !== "normal" && (
                <span className={`todos-badge ${t.priority}`}>{t.priority}</span>
              )}
              <button type="button" className="todos-x" title="Edit" onClick={() => startEdit(t)}>
                ✎
              </button>
              <button
                type="button"
                className="todos-x danger"
                title="Delete"
                onClick={() => void remove(t.id)}
              >
                ✕
              </button>
            </div>
          ))
        )}
      </div>
    </SectionCard>
  );
}
