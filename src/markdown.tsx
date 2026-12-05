// Tiny dependency-free markdown renderer for todo descriptions: it walks the
// text into React elements directly (never innerHTML), so a note cannot
// inject markup or scripts. Covers the subset a note plausibly uses —
// headings, paragraphs, ordered/unordered/task lists, blockquotes, fenced
// code, rules, and inline **bold**, *italic*, `code`, ~~strike~~,
// [text](url) links and bare http(s) URLs. Block styling lives in styles.ts
// (.todos-md).

import { Fragment, type ReactNode } from "react";

/** Render `text` as markdown inside a div. */
export function Markdown({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return <div className={className}>{parseBlocks(text)}</div>;
}

// ─── Blocks ──────────────────────────────────────────────────────────────────

const FENCE_RE = /^\s*(```+|~~~+)/;
const HEADING_RE = /^(#{1,3})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/;
const QUOTE_RE = /^\s*>/;
const LIST_ITEM_RE = /^(\s*)([-*+]|\d{1,2}[.)])\s+(.+)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;
// Anything a paragraph must yield to: fence, heading, rule, quote, list item.
const BLOCK_START_RE =
  /^\s*(?:```+|~~~+|#{1,3}\s|>|(?:[-*_]\s*){3,}$|(?:[-*+]|\d{1,2}[.)])\s+)/;

function parseBlocks(src: string): ReactNode[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block; an unclosed fence takes the rest of the note.
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const close = fence[1].startsWith("`") ? /^\s*```+\s*$/ : /^\s*~~~+\s*$/;
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !close.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1; // past the closing fence (or end of input)
      out.push(
        <pre key={key++}>
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      const kids = parseInline(heading[2]);
      out.push(
        level === 1 ? (
          <h1 key={key++}>{kids}</h1>
        ) : level === 2 ? (
          <h2 key={key++}>{kids}</h2>
        ) : (
          <h3 key={key++}>{kids}</h3>
        ),
      );
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      out.push(<hr key={key++} />);
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      out.push(
        <blockquote key={key++}>{parseBlocks(quoted.join("\n"))}</blockquote>,
      );
      continue;
    }

    const first = LIST_ITEM_RE.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]);
      const startNo = ordered ? parseInt(first[2], 10) : 1;
      const items: Array<{ text: string; task: boolean | null }> = [];
      while (i < lines.length) {
        const m = LIST_ITEM_RE.exec(lines[i]);
        if (!m || /\d/.test(m[2]) !== ordered) break;
        const task = TASK_RE.exec(m[3]);
        items.push({
          text: task ? task[2] : m[3],
          task: task ? task[1] !== " " : null,
        });
        i += 1;
      }
      const hasTask = items.some((it) => it.task !== null);
      const children = items.map((it, idx) =>
        it.task === null ? (
          <li key={idx}>{parseInline(it.text)}</li>
        ) : (
          <li
            key={idx}
            className={it.task ? "todos-md-task-done" : "todos-md-task-open"}
          >
            <span
              aria-hidden="true"
              className={`todos-md-taskbox${it.task ? " is-done" : ""}`}
            />
            <span className="todos-md-task-text">{parseInline(it.text)}</span>
          </li>
        ),
      );
      out.push(
        ordered ? (
          <ol
            key={key++}
            start={startNo !== 1 ? startNo : undefined}
            className={hasTask ? "todos-md-tasks" : undefined}
          >
            {children}
          </ol>
        ) : (
          <ul key={key++} className={hasTask ? "todos-md-tasks" : undefined}>
            {children}
          </ul>
        ),
      );
      continue;
    }

    // Paragraph: run of plain lines; single newlines become hard breaks, the
    // way notes are written. The current line is always consumed, even when
    // it starts like a block (e.g. a bare "- "), so parsing cannot stall.
    const para: string[] = [lines[i]];
    i += 1;
    while (i < lines.length && lines[i].trim() && !BLOCK_START_RE.test(lines[i])) {
      para.push(lines[i]);
      i += 1;
    }
    out.push(
      <p key={key++}>
        {para.map((l, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {parseInline(l)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return out;
}

// ─── Inline ──────────────────────────────────────────────────────────────────

// Alternation order matters: code first (its content renders verbatim), then
// bold, strike, italic, [text](url) links, and finally bare URLs. Bold allows
// a single `*` inside (**a *b* c**), so nested emphasis recurses correctly.
const INLINE_RE =
  /(`[^`\n]+`)|(\*\*(?:[^*]|\*(?!\*))+\*\*)|(~~[^~\n]+~~)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]*\]\([^)\s]+\))|(https?:\/\/[^\s<>"]+)/g;

function parseInline(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(src)) !== null) {
    if (m.index > last) out.push(src.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1]) {
      out.push(<code key={out.length}>{m[1].slice(1, -1)}</code>);
    } else if (m[2]) {
      out.push(
        <strong key={out.length}>{parseInline(m[2].slice(2, -2))}</strong>,
      );
    } else if (m[3]) {
      out.push(<del key={out.length}>{parseInline(m[3].slice(2, -2))}</del>);
    } else if (m[4]) {
      out.push(<em key={out.length}>{parseInline(m[4].slice(1, -1))}</em>);
    } else if (m[5]) {
      const link = /^\[([^\]\n]*)\]\(([^)\s]+)\)$/.exec(m[5]);
      const kids = link ? parseInline(link[1]) : m[5];
      if (link && /^(https?:\/\/|mailto:)/i.test(link[2])) {
        out.push(
          <a
            key={out.length}
            href={link[2]}
            target="_blank"
            rel="noreferrer noopener"
          >
            {kids}
          </a>,
        );
      } else {
        // Malformed or non-http(s) scheme (javascript: …): render verbatim,
        // never navigable.
        out.push(<span key={out.length}>{kids}</span>);
      }
    } else {
      // Bare URL: autolink, minus trailing punctuation / unmatched ")".
      const [href, tail] = splitUrlTail(m[6] ?? "");
      out.push(
        <a
          key={out.length}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
        >
          {href}
        </a>,
      );
      if (tail) out.push(tail);
    }
  }
  if (last < src.length) out.push(src.slice(last));
  return out;
}

/** Split trailing sentence punctuation (and a ")" with no "(" before it) off
 *  an autolinked URL, so "see https://x.com." doesn't link the period. */
function splitUrlTail(url: string): [string, string] {
  let end = url.length;
  while (end > 0) {
    const ch = url.charAt(end - 1);
    if (".,;:!?".includes(ch)) end -= 1;
    else if (ch === ")" && !url.slice(0, end - 1).includes("(")) end -= 1;
    else break;
  }
  return [url.slice(0, end), url.slice(end)];
}
