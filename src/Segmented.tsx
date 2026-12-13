// Pill group of mutually exclusive choices; each option is a plain button.
// Shared by the card editor, the new-card modal, and the column editor.
// Options may carry a colour dot (board columns) or a tone that colours the
// selected chip (priority); labels ellipsize instead of spilling out of the
// button when a column name is long.

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  /** A coloured dot before the label. */
  dot?: string;
  /** Colour meaning while selected. */
  tone?: "low" | "normal" | "high";
};

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  mini = false,
}: {
  label: string;
  value: T;
  options: SegmentedOption<T>[];
  onChange: (next: T) => void;
  mini?: boolean;
}) {
  return (
    <div
      className={`todos-seg${mini ? " todos-seg-mini" : ""}`}
      role="group"
      aria-label={label}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="todos-seg-btn"
          data-tone={option.tone}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.dot && (
            <span
              className="todos-seg-dot"
              style={{ background: option.dot }}
              aria-hidden="true"
            />
          )}
          <span className="todos-seg-text">{option.label}</span>
        </button>
      ))}
    </div>
  );
}
