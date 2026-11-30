# companion-plugin-todos

A shared todo list for the Companion app. One SQLite store
(`todos.db` in the plugin's data dir) serves two surfaces:

- **Settings tab** ("Todos", Companion group): add, complete, edit inline,
  delete, filter open/done, clear completed.
- **Avatar tools** (`todos__todo_list`, `todos__todo_create`,
  `todos__todo_update`, `todos__todo_delete`, `todos__todo_clear_done`):
  the chat model reads and mutates the same list.

Changes from either side emit `todos-changed`, so the UI updates live while
the avatar works.

## Layout

```
manifest.json          plugin manifest (abi 3, frontend + backend)
src/                   React frontend (bundled to frontend.js)
backend/               Rust cdylib (rusqlite, WAL) — store + tool defs
```

## Build (dev, from the companion-tauri repo root)

```sh
node app/scripts/build-plugin.mjs plugin-repos/companion-plugin-todos --backend --out plugins/todos
```

Dev builds discover the package through the `app/plugins` symlink into
`plugins/`, so the Todos tab appears after restarting the app.

## Test

```sh
cd backend && cargo test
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
