// Card editor: the board's one editing surface (click a card). It reuses the
// host settings window's modal classes for the overlay, header, and action
// bar, and sends back only the fields that changed — an edit never
// overwrites what the avatar wrote to the same card in the meantime.

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import type { PluginContext } from "@companion-lab/plugin";
import type { Todo, TodoPriority, TodoStatus } from "./backend";
import { COLUMN_LABEL, STATUSES } from "./board";
import { Markdown } from "./markdown";
import { createPortal } from "./portal";

/** The changed fields of an edited card (always anchored by `id`). */
export type TodoChanges = {
  id: number;
  text?: string;
  description?: string;
  due?: string;
  priority?: TodoPriority;
  status?: TodoStatus;
};

type Props = {
  ui: PluginContext["ui"];
  todo: Todo;
  /** A dialog is stacked on top: hold off on Escape and backdrop close. */
  blocked: boolean;
  onChange: (changes: TodoChanges) => void;
  onDelete: (todo: Todo) => void;
  onClose: () => void;
};

/** Pill group of mutually exclusive choices; each option is a plain button. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  mini = false,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (next: T) => void;
  mini?: boolean;
}) {
  return (
    <div
      className={`todos-seg${mini ? " todos-seg-mini" : ""}`}
      role="group"
      aria-label={label}
    >
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          className="todos-seg-btn"
          aria-pressed={option === value}
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function CardEditor({ ui, todo, blocked, onChange, onDelete, onClose }: Props) {
  const { Button, TextInput, TextArea } = ui;
  const [text, setText] = useState(todo.text);
  const [description, setDescription] = useState(todo.description ?? "");
  const [due, setDue] = useState(todo.due ?? "");
  const [priority, setPriority] = useState<TodoPriority>(todo.priority ?? "normal");
  const [status, setStatus] = useState<TodoStatus>(todo.status);
  const [previewing, setPreviewing] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);

  /** What differs from the stored card, or null when nothing does. */
  const changes = (): TodoChanges | null => {
    const patch: TodoChanges = { id: todo.id };
    if (text.trim() !== todo.text) patch.text = text.trim();
    if (description.trim() !== (todo.description ?? "")) {
      patch.description = description.trim();
    }
    if (due !== (todo.due ?? "")) patch.due = due;
    if (priority !== (todo.priority ?? "normal")) patch.priority = priority;
    if (status !== todo.status) patch.status = status;
    return Object.keys(patch).length > 1 ? patch : null;
  };

  // Closing keeps what was typed (short of an empty title); only Discard
  // throws it away — a lost edit costs more than a kept one.
  const close = () => {
    if (!text.trim()) {
      onClose();
      return;
    }
    const patch = changes();
    if (patch) onChange(patch);
    onClose();
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !blocked) closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [blocked]);

  // The notes field grows with its text up to a cap, then scrolls.
  useEffect(() => {
    const el = notesRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [description, previewing]);

  /** Keep Tab inside the dialog while it is the top-most one. */
  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      "input, textarea, button:not(:disabled)",
    );
    if (!focusable?.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const dialogKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") trapTab(e);
    // Enter saves from the title; ⌘/Ctrl+Enter from anywhere (the notes
    // field keeps Enter for newlines).
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey || e.target === titleRef.current)) {
      e.preventDefault();
      close();
    }
  };

  return createPortal(
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !blocked) close();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card todos-editor"
        role="dialog"
        aria-modal="true"
        aria-label="Edit card"
        onKeyDown={dialogKeys}
      >
        <div className="modal-head">
          <div className="modal-title">Edit card</div>
          <button
            type="button"
            className="modal-x"
            aria-label="Close"
            onClick={close}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="modal-form">
          <div className="todos-field">
            <span className="todos-label">Title</span>
            <TextInput
              ref={titleRef}
              autoFocus
              value={text}
              placeholder="What needs doing?"
              aria-label="Title"
              onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
            />
          </div>

          <div className="todos-field">
            <span className="todos-label">Column</span>
            <Segmented
              label="Column"
              value={status}
              options={STATUSES.map((s) => [s, COLUMN_LABEL[s]] as [TodoStatus, string])}
              onChange={setStatus}
            />
          </div>

          <div className="modal-grid-2">
            <div className="todos-field">
              <span className="todos-label">Due date</span>
              <div className="todos-date-row">
                <TextInput
                  type="date"
                  value={due}
                  aria-label="Due date"
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setDue(e.target.value)}
                />
                {due && (
                  <button
                    type="button"
                    className="todos-iconbtn"
                    aria-label="Clear due date"
                    title="Clear due date"
                    onClick={() => setDue("")}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                  </button>
                )}
              </div>
            </div>
            <div className="todos-field">
              <span className="todos-label">Priority</span>
              <Segmented
                label="Priority"
                value={priority}
                options={[
                  ["low", "Low"],
                  ["normal", "Normal"],
                  ["high", "High"],
                ]}
                onChange={setPriority}
              />
            </div>
          </div>

          <div className="todos-field">
            <div className="todos-labelrow">
              <span className="todos-label">Notes · markdown</span>
              <Segmented
                mini
                label="Notes view"
                value={previewing ? "preview" : "write"}
                options={[
                  ["write", "Write"],
                  ["preview", "Preview"],
                ]}
                onChange={(next) => setPreviewing(next === "preview")}
              />
            </div>
            {previewing ? (
              description.trim() ? (
                <div className="todos-preview">
                  <Markdown className="todos-md" text={description} />
                </div>
              ) : (
                <div className="todos-preview todos-preview-empty">
                  Nothing to preview yet.
                </div>
              )
            ) : (
              <TextArea
                ref={notesRef}
                rows={3}
                value={description}
                placeholder="Details, links, steps… (optional · markdown)"
                aria-label="Notes"
                style={{ resize: "none", minHeight: 72, overflow: "auto" }}
                onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
                  setDescription(e.target.value)
                }
              />
            )}
          </div>
        </div>

        <div className="modal-actions">
          <Button variant="danger" onClick={() => onDelete(todo)}>
            Delete
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Discard
          </Button>
          <Button variant="primary" onClick={close} disabled={!text.trim()}>
            Save
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
