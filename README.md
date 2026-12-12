# companion-plugin-todos

A kanban board of todos for the Companion app. One SQLite store
(`todos.db` in the plugin's data dir) serves two surfaces:

- **Settings tab** ("Todos", Companion group): a kanban board with
  user-defined columns (To Do, In Progress and Done out of the box), laid out
  as one row that scrolls sideways instead of wrapping. Each column loads its
  cards a page at a time and fetches more as you scroll it, so opening the
  tab never pulls the whole list. Drag
  cards between columns or to reorder them, click a card to edit it (title,
  notes, due date, priority, column), use the check button on a card to
  finish or reopen it, and add cards from each column's composer. Each
  column's ⋯ menu renames it, marks it as counting for done, moves it, or
  deletes it (its cards move to the first column); "+ Add column" creates
  new ones like **On Review**. Item notes render markdown
  (`src/markdown.tsx` — a tiny safe renderer, React elements only).
- **Avatar tools** (`todos__todo_list`, `todos__todo_create`,
  `todos__todo_update`, `todos__todo_delete`, `todos__todo_clear_done`):
  the chat model reads and mutates the same board (`status` accepts any
  current column key; `todo_list` tags items with their column label).

Changes from either side emit `todos-changed`, so the UI updates live while
the avatar works.

Columns live in their own `columns` table (`key`, `label`, `position`,
`is_done`); a card's column and slot are stored as `status` (the column key,
e.g. `on_review`) and `position`, and its `done` flag mirrors its column's
`is_done`. Renaming a column leaves every card where it is. The board reads
cards through `todo.board` (first page of every column) and `todo.page`
(more of one column), so a large list is never loaded in one go. Databases from
before the board migrate in place on first open: the classic three columns
are seeded, items keep the order the old list sorted by, and `done` keeps
working as the finished/not-finished flag.

## Layout

```
manifest.json          plugin manifest (abi 3, frontend + backend)
src/                   React frontend (bundled to frontend.js)
  TodoBoard.tsx        columns, cards, composer, keyboard moves
  useCardDrag.ts       pointer-based drag & drop
  CardEditor.tsx       the click-to-edit modal
  ColumnEditor.tsx     add/rename/reorder/delete columns
  board.ts             pure board logic (grouping, drop slot, local moves)
backend/               Rust cdylib (rusqlite, WAL) — store + tool defs
```

## Build (dev, from the companion-tauri repo root)

```sh
node app/scripts/build-plugin.mjs plugin-repos/companion-plugin-todos --backend --out plugins/todos
```

Dev builds discover the package through the `app/plugins` symlink into
`plugins/`, so the Todos tab appears after restarting the app. One exception:
a copy imported from a zip into the app's data folder
(`~/Library/Application Support/dev.fl.companion/plugins/todos` for a dev
build) outranks `plugins/`, so once a zip has been imported, rebuilds there
are ignored until that copy is deleted or the new zip is imported as well.

## Test

```sh
cd backend && cargo test                      # store + tool handlers
../../app/node_modules/.bin/vitest run src    # board logic, via the app workspace's vitest
```

## Release

Cut from this repo: bump `manifest.json` (keep `package.json` and
`backend/Cargo.toml` in lockstep), then push a `v<version>` tag — the
`.github/workflows/build.yml` builds one zip per platform (backend plugin) and
attaches them to the GitHub release.

```sh
git tag v0.1.0 && git push origin v0.1.0
```

The manifest declares `versionCheckUrl` / `updateUrl` at the repo's releases
latest, so the Companion app's plugin update check resolves future versions.
