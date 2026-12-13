// New-card modal: a column's "+ Add a card" opens this instead of an inline
// composer, so title, column, due date, priority, and notes all have room in
// a narrow lane. The sheet chrome (header, scrolling body, pinned actions)
// is shared with the card and column editors.

import { useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import type { PluginContext } from "@companion-lab/plugin";
import type { Column, TodoPriority, TodoStatus } from "./backend";
import { columnLabel } from "./board";
import { columnDot } from "./colors";
import { CardIcon } from "./icons";
import { ModalShell, SubmitHint } from "./ModalShell";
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

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Enter adds from the title; ⌘/Ctrl+Enter from anywhere (the notes field
    // keeps Enter for newlines).
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey || e.target === titleRef.current)) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <ModalShell
      title="New card"
      subtitle={`Adding to ${columnLabel(columns, status)}`}
      icon={<CardIcon />}
      onClose={onClose}
      onKeyDown={onKeyDown}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={!text.trim()}>
            Add card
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
    </ModalShell>
  );
}
