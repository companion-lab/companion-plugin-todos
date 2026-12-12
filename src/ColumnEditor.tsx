// Column editor: the board's column menu (rename, done flag, reorder,
// delete) and its "add column" composer, in one modal. It reuses the host
// settings window's modal classes like CardEditor does.

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import type { PluginContext } from "@companion-lab/plugin";
import type { Column } from "./backend";
import { createPortal } from "./portal";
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
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const at = column ? columns.findIndex((c) => c.key === column.key) : -1;
  const creating = column === null;

  const save = () => {
    if (!label.trim()) return;
    onSave({ label: label.trim(), isDone });
    onClose();
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !blocked) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [blocked, onClose]);

  /** Keep Tab inside the dialog while it is the top-most one. */
  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      "input, button:not(:disabled)",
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
        if (e.target === e.currentTarget && !blocked) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card todos-editor"
        role="dialog"
        aria-modal="true"
        aria-label={creating ? "New column" : "Edit column"}
        onKeyDown={(e) => {
          if (e.key === "Tab") trapTab(e);
          if (e.key === "Enter" && e.target === inputRef.current) {
            e.preventDefault();
            saveRef.current();
          }
        }}
      >
        <div className="modal-head">
          <div className="modal-title">{creating ? "New column" : "Edit column"}</div>
          <button type="button" className="modal-x" aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="modal-form">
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
                    ["open", "Open"],
                    ["done", "Done"],
                  ]}
                  onChange={(next) => setIsDone(next === "done")}
                />
              </div>

              <div className="todos-field">
                <span className="todos-label">Position</span>
                <div className="todos-colpos">
                  <Button
                    variant="secondary"
                    onClick={() => onMove(-1)}
                    disabled={at <= 0}
                  >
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
        </div>

        <div className="modal-actions">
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
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
