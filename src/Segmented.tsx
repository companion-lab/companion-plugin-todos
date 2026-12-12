// Pill group of mutually exclusive choices; each option is a plain button.
// Shared by the card editor, the new-card modal, and the column editor.

export function Segmented<T extends string>({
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
