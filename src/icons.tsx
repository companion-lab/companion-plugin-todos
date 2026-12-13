// Small icons for the modal headers. The board's own icons live in
// TodoBoard, next to the markup that uses them.

export function CardIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="3.5" width="16" height="17" rx="2.5" />
      <path d="M8 8.5h8M8 12.5h8M8 16.5h5" />
    </svg>
  );
}

export function ColumnsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="5.5" height="16" rx="1.8" />
      <rect x="9.25" y="4" width="5.5" height="11" rx="1.8" />
      <rect x="15.5" y="4" width="5.5" height="14" rx="1.8" />
    </svg>
  );
}
