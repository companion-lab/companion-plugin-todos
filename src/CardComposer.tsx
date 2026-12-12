// New-card modal: a column's "+ Add a card" opens this instead of an inline
// composer, so title, column, due date, priority, and notes all have room in
// a narrow lane. It reuses the host settings window's modal classes.

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import type { PluginContext } from "@companion-lab/plugin";
import type { Column, TodoPriority, TodoStatus } from "./backend";
import { createPortal } from "./portal";
import { Segmented } from "./Segmented";

/** The fields of a card being created. */
export type NewCard = {
  text: string;
  description?: string;
  due?: string;
  priority?: TodoPriority;
  status: TodoStatus;
};

type Props = {
  ui: PluginContext["ui"];
  columns: Column[];
  /** The column whose "+ Add a card" was clicked. */
  initialStatus: TodoStatus;
  onCreate: (card: NewCard) => void;
  onClose: () => void;
};

export function CardComposer({ ui, columns, initialStatus, onCreate, onClose }: Props) {
  const { Button, TextInput, TextArea } = ui;
  const [text, setText] = useState("");
  const [description, setDescription] = useState("");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState<TodoPriority>("normal");
  const [status, setStatus] = useState<TodoStatus>(initialStatus);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  const submit = () => {
    if (!text.trim()) return;
    onCreate({
      text: text.trim(),
      description: description.trim() || undefined,
      due: due || undefined,
      priority: priority === "normal" ? undefined : priority,
      status,
    });
    onClose();
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /** Keep Tab inside the dialog. */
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

  return createPortal(
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card todos-editor"
        role="dialog"
        aria-modal="true"
        aria-label="New card"
        onKeyDown={(e) => {
          if (e.key === "Tab") trapTab(e);
          // Enter adds from the title; ⌘/Ctrl+Enter from anywhere (the notes
          // field keeps Enter for newlines).
          if (
            e.key === "Enter" &&
            (e.metaKey || e.ctrlKey || e.target === titleRef.current)
          ) {
            e.preventDefault();
            submitRef.current();
          }
        }}
      >
        <div className="modal-head">
          <div className="modal-title">New card</div>
          <button type="button" className="modal-x" aria-label="Close" onClick={onClose}>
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
              options={columns.map((c) => [c.key, c.label] as [TodoStatus, string])}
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
            <span className="todos-label">Notes · markdown</span>
            <TextArea
              rows={3}
              value={description}
              placeholder="Details, links, steps… (optional · markdown)"
              aria-label="Notes"
              style={{ resize: "none", minHeight: 72, overflow: "auto" }}
              onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
                setDescription(e.target.value)
              }
            />
          </div>
        </div>

        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={!text.trim()}>
            Add card
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
