// The chrome every todos modal shares: overlay, titled header, scrolling
// body and a pinned action bar. It also owns the behaviour each dialog used
// to duplicate — Escape / backdrop close, a Tab trap, handing focus back to
// the opener, and locking the page behind the overlay.
//
// Only the overlay and its pop animation come from the host settings window;
// the sheet inside is laid out here so a long form never pushes Save
// off-screen.

import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "./portal";

type Props = {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  /** A dialog is stacked on top: hold off on Escape and backdrop close. */
  blocked?: boolean;
  onClose: () => void;
  /** Extra key handling (Enter to submit and the like). */
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  footer: ReactNode;
  children: ReactNode;
};

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

// The page behind the overlay stays put while any sheet is open: the first
// sheet to open remembers the original overflow, the last one to close puts
// it back.
let locks = 0;
let savedOverflow = "";

export function ModalShell({
  title,
  subtitle,
  icon,
  blocked = false,
  onClose,
  onKeyDown,
  footer,
  children,
}: Props) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  // The control that opened the sheet gets focus back when it closes. Read
  // during the first render: by the time effects run, autoFocus has already
  // moved focus into the dialog.
  const openerRef = useRef<HTMLElement | null>(null);
  if (openerRef.current === null && typeof document !== "undefined") {
    openerRef.current = document.activeElement as HTMLElement | null;
  }
  // The window listener below outlives any single render, so it reads the
  // latest callbacks through refs instead of re-subscribing every time.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  useEffect(() => {
    const opener = openerRef.current;
    // StrictMode runs effects twice: the cleanup below hands focus back to
    // the opener, so on the second run take it into the dialog again.
    if (!dialogRef.current?.contains(document.activeElement)) {
      const target =
        dialogRef.current?.querySelector<HTMLElement>("input, textarea, select") ??
        dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE);
      target?.focus();
    }
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (locks === 0) savedOverflow = document.body.style.overflow;
    locks += 1;
    document.body.style.overflow = "hidden";
    return () => {
      locks -= 1;
      if (locks === 0) document.body.style.overflow = savedOverflow;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !blockedRef.current) {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Keep Tab inside the dialog. */
  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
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
        className="modal-card todos-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => {
          if (e.key === "Tab") trapTab(e);
          onKeyDown?.(e);
        }}
      >
        <header className="todos-sheet-head">
          <div className="todos-sheet-heading">
            {icon && <span className="todos-sheet-icon">{icon}</span>}
            <div className="todos-sheet-titles">
              <h2 id={titleId} className="todos-sheet-title">
                {title}
              </h2>
              {subtitle && <p className="todos-sheet-sub">{subtitle}</p>}
            </div>
          </div>
          <button type="button" className="modal-x" aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </header>

        <div className="todos-sheet-body">{children}</div>

        <footer className="todos-sheet-foot">{footer}</footer>
      </div>
    </div>,
    document.body,
  );
}

/** The keyboard hint on a submit button: ⌘↵ on Apple, Ctrl↵ elsewhere. */
export function SubmitHint() {
  const mac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  return (
    <kbd className="todos-kbd" aria-hidden="true">
      {mac ? "⌘↵" : "Ctrl↵"}
    </kbd>
  );
}
