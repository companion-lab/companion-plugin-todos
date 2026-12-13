// Column editor: the board's column menu (rename, done flag, reorder,
// delete) and its "add column" composer, in one modal. It shares the sheet
// chrome with the card modals.

import { useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import type { PluginContext } from "@companion-lab/plugin";
import type { Column } from "./backend";
import { ColumnsIcon } from "./icons";
import { ModalShell, SubmitHint } from "./ModalShell";
import { Segmented } from "./Segmented";

export type ColumnChanges = { label: string; isDone: boolean };

type Props = {
  ui: PluginContext["ui"];
  /** The column being edited, or null when creating one. */
  column: Column | null;
  /** All columns, left to right (for the move buttons' edges). */
  columns: Column[];
  /** A dialog is stacked on top: hold off on Escape and backdrop close. */
  blocked: boolean;
  onSave: (changes: ColumnChanges) => void;
  /** Move the edited column by -1 (left) or +1 (right). */
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
  onClose: () => void;
};

export function ColumnEditor({
  ui,
  column,
  columns,
  blocked,
  onSave,
  onMove,
  onDelete,
  onClose,
}: Props) {
  const { Button, TextInput } = ui;
  const [label, setLabel] = useState(column?.label ?? "");
  const [isDone, setIsDone] = useState(column?.is_done ?? false);
  const inputRef = useRef<HTMLInputElement>(null);
  const at = column ? columns.findIndex((c) => c.key === column.key) : -1;
  const creating = column === null;

  const save = () => {
    if (!label.trim()) return;
    onSave({ label: label.trim(), isDone });
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" && e.target === inputRef.current) {
      e.preventDefault();
      save();
    }
  };

  return (
    <ModalShell
      title={creating ? "New column" : "Edit column"}
      subtitle={
        creating
          ? "A new lane on the board"
          : `${columns.length} columns · position ${at + 1}`
      }
      icon={<ColumnsIcon />}
      blocked={blocked}
      onClose={onClose}
      onKeyDown={onKeyDown}
      footer={
        <>
          {!creating && (
            <Button variant="danger" onClick={onDelete}>
              Delete
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={!label.trim()}>
            {creating ? "Add column" : "Save"}
            <SubmitHint />
          </Button>
        </>
      }
    >
      <div className="todos-field">
        <span className="todos-label">Name</span>
        <TextInput
          ref={inputRef}
          autoFocus
          value={label}
          placeholder="e.g. On Review"
          aria-label="Column name"
          onChange={(e: ChangeEvent<HTMLInputElement>) => setLabel(e.target.value)}
        />
      </div>

      {!creating && (
        <>
          <div className="todos-field">
            <span className="todos-label">Counts as done</span>
            <Segmented
              label="Counts as done"
              value={isDone ? "done" : "open"}
              options={[
                { value: "open", label: "Open" },
                { value: "done", label: "Done" },
              ]}
              onChange={(next) => setIsDone(next === "done")}
            />
          </div>

          <div className="todos-field">
            <span className="todos-label">Position</span>
            <div className="todos-colpos">
              <Button variant="secondary" onClick={() => onMove(-1)} disabled={at <= 0}>
                ← Move left
              </Button>
              <Button
                variant="secondary"
                onClick={() => onMove(1)}
                disabled={at < 0 || at >= columns.length - 1}
              >
                Move right →
              </Button>
            </div>
          </div>
        </>
      )}
    </ModalShell>
  );
}
