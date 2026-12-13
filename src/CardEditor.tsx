// Card editor: the board's one editing surface (click a card). It reuses the
// shared sheet chrome and sends back only the fields that changed — an edit
// never overwrites what the avatar wrote to the same card in the meantime.

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import type { PluginContext } from "@companion-lab/plugin";
import type { Column, Todo, TodoPriority, TodoStatus } from "./backend";
import { columnLabel } from "./board";
import { columnDot } from "./colors";
import { CardIcon } from "./icons";
import { Markdown } from "./markdown";
import { ModalShell, SubmitHint } from "./ModalShell";
import { Segmented } from "./Segmented";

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
  /** The board's columns, left to right. */
  columns: Column[];
  /** A dialog is stacked on top: hold off on Escape and backdrop close. */
  blocked: boolean;
  onChange: (changes: TodoChanges) => void;
  onDelete: (todo: Todo) => void;
  onClose: () => void;
};

export function CardEditor({ ui, todo, columns, blocked, onChange, onDelete, onClose }: Props) {
  const { Button, TextInput, TextArea } = ui;
  const [text, setText] = useState(todo.text);
  const [description, setDescription] = useState(todo.description ?? "");
  const [due, setDue] = useState(todo.due ?? "");
  const [priority, setPriority] = useState<TodoPriority>(todo.priority ?? "normal");
  const [status, setStatus] = useState<TodoStatus>(todo.status);
  const [previewing, setPreviewing] = useState(false);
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

  // The notes field grows with its text up to a cap, then scrolls.
  useEffect(() => {
    const el = notesRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [description, previewing]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Enter saves from the title; ⌘/Ctrl+Enter from anywhere (the notes
    // field keeps Enter for newlines).
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey || e.target === titleRef.current)) {
      e.preventDefault();
      close();
    }
  };

  return (
    <ModalShell
      title="Edit card"
      subtitle={`Editing · ${columnLabel(columns, status)}`}
      icon={<CardIcon />}
      blocked={blocked}
      onClose={close}
      onKeyDown={onKeyDown}
      footer={
        <>
          <Button variant="danger" onClick={() => onDelete(todo)}>
            Delete
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Discard
          </Button>
          <Button variant="primary" onClick={close} disabled={!text.trim()}>
            Save
            <SubmitHint />
          </Button>
        </>
      }
    >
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
          options={columns.map((column, index) => ({
            value: column.key,
            label: column.label,
            dot: columnDot(column, index),
          }))}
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
              { value: "low", label: "Low", tone: "low" },
              { value: "normal", label: "Normal", tone: "normal" },
              { value: "high", label: "High", tone: "high" },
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
              { value: "write", label: "Write" },
              { value: "preview", label: "Preview" },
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
    </ModalShell>
  );
}
