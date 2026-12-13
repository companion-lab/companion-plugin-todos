// Column dot colours, shared by the board and the card modals so a column
// reads the same everywhere it appears.

import type { Column } from "./backend";

/** Dot colours for user-defined columns, cycled by position. */
const DOT_COLORS = ["#fbbf24", "#f472b6", "#22d3ee", "#a3e635", "#fb923c", "#c084fc"];
/** The classic columns keep the colours they always had. */
const KNOWN_DOTS: Record<string, string> = {
  todo: "var(--accent)",
  in_progress: "#60a5fa",
  done: "#34d399",
};

export function columnDot(column: Column, index: number): string {
  return KNOWN_DOTS[column.key] ?? DOT_COLORS[index % DOT_COLORS.length];
}
