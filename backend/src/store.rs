// SQLite storage for the todos plugin: one small table, opened with the
// same pragmas as the memory plugin (WAL + NORMAL sync) and created with
// IF NOT EXISTS like the calendar store. Mutations return the fresh row(s)
// so the frontend can just take the reply's state; the list is small
// enough that reads are direct queries — no in-memory mirror to keep
// coherent (calendar mirrors its events because a scheduler walks them
// every tick; todos have no timer).
//
// Rows form a kanban board: `status` picks the column and `position` the
// slot inside it (lower is higher on screen).

use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

const DB_FILE: &str = "todos.db";

const TODO_FIELDS: &str =
    "id, text, description, done, due, priority, created_at, updated_at, status, position";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Todo {
    pub id: i64,
    pub text: String,
    pub description: Option<String>,
    pub done: bool,
    pub due: Option<String>,
    pub priority: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub status: TodoStatus,
    pub position: i64,
}

/// Board column of a todo. `done` mirrors "is it in the Done column" so
/// callers that predate the board (and the model-facing `done` field) keep
/// working unchanged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TodoStatus {
    Todo,
    InProgress,
    Done,
}

impl TodoStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            TodoStatus::Todo => "todo",
            TodoStatus::InProgress => "in_progress",
            TodoStatus::Done => "done",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "todo" => Some(Self::Todo),
            "in_progress" => Some(Self::InProgress),
            "done" => Some(Self::Done),
            _ => None,
        }
    }
}

/// Filter for `list` ("open" is the default everywhere).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Open,
    Done,
    All,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Status::Open => "open",
            Status::Done => "done",
            Status::All => "all",
        }
    }
}

/// Partial update: fields left as `None` keep their stored value. The
/// double options mark "set this field" vs "set it to nothing":
/// `due: Some(None)` clears the due date, `description: Some(None)` the notes.
#[derive(Debug, Default)]
pub struct TodoPatch {
    pub text: Option<String>,
    pub description: Option<Option<String>>,
    pub due: Option<Option<String>>,
    pub priority: Option<Option<String>>,
    pub done: Option<bool>,
    pub status: Option<TodoStatus>,
}

impl TodoPatch {
    pub fn is_empty(&self) -> bool {
        self.text.is_none()
            && self.description.is_none()
            && self.due.is_none()
            && self.priority.is_none()
            && self.done.is_none()
            && self.status.is_none()
    }
}

pub struct Store {
    conn: Mutex<Connection>,
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn row_todo(row: &rusqlite::Row<'_>) -> rusqlite::Result<Todo> {
    let done: bool = row.get::<_, i64>("done")? != 0;
    let status: String = row.get("status")?;
    Ok(Todo {
        id: row.get("id")?,
        text: row.get("text")?,
        description: row.get("description")?,
        done,
        due: row.get("due")?,
        priority: row.get("priority")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        status: TodoStatus::parse(&status)
            .unwrap_or(if done { TodoStatus::Done } else { TodoStatus::Todo }),
        position: row.get("position")?,
    })
}

fn has_column(conn: &Connection, name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('todos') WHERE name = ?1",
        params![name],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .map_err(|e| format!("inspecting todos schema: {e}"))
}

/// Seed a column's slots with the sort the list had before the board (due
/// date, then priority, then age), so existing items keep their place.
fn seed_positions(conn: &Connection) -> Result<(), String> {
    for status in [TodoStatus::Todo, TodoStatus::InProgress, TodoStatus::Done] {
        let mut stmt = conn
            .prepare(
                "SELECT id FROM todos WHERE status = ?1
                 ORDER BY CASE WHEN due IS NULL THEN 1 ELSE 0 END ASC,
                          due ASC,
                          CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END ASC,
                          id ASC",
            )
            .map_err(|e| format!("seeding todo order: {e}"))?;
        let ids: Vec<i64> = stmt
            .query_map(params![status.as_str()], |r| r.get(0))
            .map_err(|e| format!("seeding todo order: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("seeding todo order: {e}"))?;
        write_order(conn, &ids)?;
    }
    Ok(())
}

/// Rewrite one column's slots from an ordered id list (0 = top). Items the
/// list leaves out keep their slot.
fn write_order(conn: &Connection, ids: &[i64]) -> Result<(), String> {
    let mut stmt = conn
        .prepare("UPDATE todos SET position = ?1 WHERE id = ?2")
        .map_err(|e| e.to_string())?;
    for (slot, id) in ids.iter().enumerate() {
        stmt.execute(params![slot as i64, id])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Ids of one column's items, top to bottom.
fn column_ids(conn: &Connection, status: TodoStatus) -> Result<Vec<i64>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM todos WHERE status = ?1 ORDER BY position ASC, id ASC")
        .map_err(|e| e.to_string())?;
    let ids: Vec<i64> = stmt
        .query_map(params![status.as_str()], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(ids)
}

/// Slot an item gets when it joins the bottom of a column.
fn next_position(conn: &Connection, status: TodoStatus) -> Result<i64, String> {
    conn.query_row(
        "SELECT COALESCE(MAX(position) + 1, 0) FROM todos WHERE status = ?1",
        params![status.as_str()],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Load one row by id with the "call todo_list first" hint when it is gone.
fn fetch_todo(conn: &Connection, id: i64) -> Result<Todo, String> {
    conn.query_row(
        &format!("SELECT {TODO_FIELDS} FROM todos WHERE id = ?1"),
        params![id],
        row_todo,
    )
    .map_err(|_| format!("no todo with id {id} — call todo_list first"))
}

/// Read the list on a connection the caller already holds (the store's
/// mutex is not re-entrant, so `Store::list` cannot run mid-write).
fn list_on(conn: &Connection, status: Status) -> Result<Vec<Todo>, String> {
    let mut stmt = conn
        .prepare_cached(&format!(
            // Board order: columns left to right, then the slot inside the
            // column the user arranged by hand.
            "SELECT {TODO_FIELDS} FROM todos
             WHERE (?1 = 'all' OR (?1 = 'open' AND done = 0) OR (?1 = 'done' AND done = 1))
             ORDER BY
                 CASE status WHEN 'todo' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END ASC,
                 position ASC,
                 id ASC",
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![status.as_str()], row_todo)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

impl Store {
    pub fn open(data_dir: &Path) -> Result<Store, String> {
        std::fs::create_dir_all(data_dir).map_err(|e| format!("creating data dir: {e}"))?;
        let conn = Connection::open_with_flags(
            data_dir.join(DB_FILE),
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )
        .map_err(|e| format!("opening {DB_FILE}: {e}"))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(|e| e.to_string())?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS todos (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                text        TEXT NOT NULL,
                description TEXT,
                done        INTEGER NOT NULL DEFAULT 0,
                due         TEXT,
                priority    TEXT,
                created_at  TEXT NOT NULL,
                updated_at  TEXT NOT NULL,
                status      TEXT NOT NULL DEFAULT 'todo',
                position    INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS todos_done_idx ON todos(done);",
        )
        .map_err(|e| format!("creating schema: {e}"))?;
        // Databases created before descriptions existed lack the column; add
        // it in place instead of failing to open the store.
        if !has_column(&conn, "description")? {
            conn.execute_batch("ALTER TABLE todos ADD COLUMN description TEXT;")
                .map_err(|e| format!("migrating todos schema: {e}"))?;
        }
        // Databases created before the board: every row gets a column (done
        // items were completed, the rest were simply open) and a slot.
        if !has_column(&conn, "status")? {
            conn.execute_batch(
                "ALTER TABLE todos ADD COLUMN status TEXT NOT NULL DEFAULT 'todo';
                 UPDATE todos SET status = 'done' WHERE done = 1;",
            )
            .map_err(|e| format!("migrating todos schema: {e}"))?;
        }
        if !has_column(&conn, "position")? {
            conn.execute_batch(
                "ALTER TABLE todos ADD COLUMN position INTEGER NOT NULL DEFAULT 0;",
            )
            .map_err(|e| format!("migrating todos schema: {e}"))?;
            seed_positions(&conn)?;
        }
        // `done` stays authoritative for finished items (it is what the
        // todo tools and older plugin builds write), so line the column back
        // up with it — a store touched by a pre-board build in between can
        // otherwise disagree with itself.
        conn.execute_batch(
            "UPDATE todos SET status = 'done' WHERE done = 1 AND status != 'done';
             UPDATE todos SET status = 'todo' WHERE done = 0 AND status = 'done';",
        )
        .map_err(|e| format!("reconciling todo columns: {e}"))?;
        Ok(Store {
            conn: Mutex::new(conn),
        })
    }

    pub fn list(&self, status: Status) -> Result<Vec<Todo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        list_on(&conn, status)
    }

    /// Add an item to the bottom of a column.
    pub fn insert(
        &self,
        text: &str,
        description: Option<String>,
        due: Option<String>,
        priority: Option<String>,
        status: TodoStatus,
    ) -> Result<Todo, String> {
        let now = now_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let position = next_position(&conn, status)?;
        conn.execute(
            "INSERT INTO todos (text, description, done, due, priority, created_at, updated_at, status, position)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8)",
            params![
                text,
                description,
                status == TodoStatus::Done,
                due,
                priority,
                now,
                status.as_str(),
                position
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(Todo {
            id: conn.last_insert_rowid(),
            text: text.to_string(),
            description,
            done: status == TodoStatus::Done,
            due,
            priority,
            created_at: now.clone(),
            updated_at: now,
            status,
            position,
        })
    }

    /// Apply a partial patch. Errors when the id does not exist, so a stale
    /// id from the model surfaces as a readable "call todo_list first".
    pub fn update(&self, id: i64, patch: &TodoPatch) -> Result<Todo, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let existing = fetch_todo(&tx, id)?;
        let text = patch.text.clone().unwrap_or_else(|| existing.text.clone());
        let description = patch
            .description
            .clone()
            .unwrap_or_else(|| existing.description.clone());
        let status = match (patch.status, patch.done) {
            (Some(status), _) => status,
            (None, Some(true)) => TodoStatus::Done,
            // Reopening returns a finished item to the to-do column; a
            // not-done item that was never finished stays where it is.
            (None, Some(false)) if existing.status == TodoStatus::Done => TodoStatus::Todo,
            _ => existing.status,
        };
        let done = status == TodoStatus::Done;
        let due = patch.due.clone().unwrap_or_else(|| existing.due.clone());
        let priority = patch
            .priority
            .clone()
            .unwrap_or_else(|| existing.priority.clone());
        // Changing columns lands the item at the bottom of the new one; only
        // a move (`move_to`) picks the slot.
        let position = if status == existing.status {
            existing.position
        } else {
            next_position(&tx, status)?
        };
        let updated = Todo {
            id: existing.id,
            created_at: existing.created_at,
            updated_at: now_rfc3339(),
            text,
            description,
            done,
            due,
            priority,
            status,
            position,
        };
        tx.execute(
            "UPDATE todos SET text = ?1, description = ?2, done = ?3, due = ?4, priority = ?5, updated_at = ?6, status = ?7, position = ?8
             WHERE id = ?9",
            params![
                updated.text,
                updated.description,
                updated.done as i64,
                updated.due,
                updated.priority,
                updated.updated_at,
                updated.status.as_str(),
                updated.position,
                id
            ],
        )
        .map_err(|e| e.to_string())?;
        // Dropping the transaction without commit would roll the UPDATE back.
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    /// Put an item in a slot of a column — the board's drag & drop. `index`
    /// is the destination slot counted without the item itself; past the end
    /// appends. Returns the fresh list.
    pub fn move_to(&self, id: i64, status: TodoStatus, index: usize) -> Result<Vec<Todo>, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let from = fetch_todo(&tx, id)?.status;
        let mut source = column_ids(&tx, from)?;
        source.retain(|other| *other != id);
        let mut target = if status == from {
            source.clone()
        } else {
            column_ids(&tx, status)?
        };
        let slot = index.min(target.len());
        target.insert(slot, id);
        tx.execute(
            "UPDATE todos SET status = ?1, done = ?2, updated_at = ?3 WHERE id = ?4",
            params![
                status.as_str(),
                status == TodoStatus::Done,
                now_rfc3339(),
                id
            ],
        )
        .map_err(|e| e.to_string())?;
        if status != from {
            write_order(&tx, &source)?;
        }
        write_order(&tx, &target)?;
        tx.commit().map_err(|e| e.to_string())?;
        list_on(&conn, Status::All)
    }

    /// Returns whether a row was actually deleted.
    pub fn delete(&self, id: i64) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute("DELETE FROM todos WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    pub fn clear_done(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute("DELETE FROM todos WHERE done = 1", params![])
            .map_err(|e| e.to_string())?;
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new(tag: &str) -> TempDir {
            let dir = std::env::temp_dir().join(format!(
                "todos-plugin-test-{tag}-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp_store(tag: &str) -> (TempDir, Store) {
        let dir = TempDir::new(tag);
        let store = Store::open(&dir.0).unwrap();
        (dir, store)
    }

    /// Texts of one column, top to bottom.
    fn column(store: &Store, status: TodoStatus) -> Vec<String> {
        store
            .list(Status::All)
            .unwrap()
            .into_iter()
            .filter(|t| t.status == status)
            .map(|t| t.text)
            .collect()
    }

    fn id_of(store: &Store, text: &str) -> i64 {
        store
            .list(Status::All)
            .unwrap()
            .into_iter()
            .find(|t| t.text == text)
            .unwrap()
            .id
    }

    #[test]
    fn insert_and_list_round_trip_preserves_fields() {
        let (_dir, store) = temp_store("round-trip");
        store
            .insert(
                "buy milk",
                None,
                Some("2026-12-04".into()),
                Some("high".into()),
                TodoStatus::Todo,
            )
            .unwrap();
        store
            .insert("call dentist", None, None, None, TodoStatus::Todo)
            .unwrap();

        let all = store.list(Status::All).unwrap();
        assert_eq!(all.len(), 2);
        let milk = all.iter().find(|t| t.text == "buy milk").unwrap();
        assert_eq!(milk.due.as_deref(), Some("2026-12-04"));
        assert_eq!(milk.priority.as_deref(), Some("high"));
        assert!(!milk.done);
        assert_eq!(milk.status, TodoStatus::Todo);
        assert!(!milk.created_at.is_empty());
        assert_eq!(milk.created_at, milk.updated_at);

        assert_eq!(store.list(Status::Open).unwrap().len(), 2);
        assert!(store.list(Status::Done).unwrap().is_empty());
    }

    #[test]
    fn new_items_join_the_bottom_of_their_column() {
        let (_dir, store) = temp_store("insert-bottom");
        store.insert("a", None, None, None, TodoStatus::Todo).unwrap();
        store.insert("b", None, None, None, TodoStatus::Todo).unwrap();
        let started = store
            .insert("c", None, None, None, TodoStatus::InProgress)
            .unwrap();
        let finished = store
            .insert("d", None, None, None, TodoStatus::Done)
            .unwrap();

        assert_eq!(column(&store, TodoStatus::Todo), vec!["a", "b"]);
        assert_eq!(column(&store, TodoStatus::InProgress), vec!["c"]);
        assert_eq!(column(&store, TodoStatus::Done), vec!["d"]);
        assert!(!started.done);
        assert!(finished.done);

        // A deleted top card leaves a gap that must not swallow the next one.
        store.delete(id_of(&store, "a")).unwrap();
        store.insert("e", None, None, None, TodoStatus::Todo).unwrap();
        assert_eq!(column(&store, TodoStatus::Todo), vec!["b", "e"]);
    }

    #[test]
    fn update_applies_only_patched_fields_and_can_clear_optionals() {
        let (_dir, store) = temp_store("update-partial");
        let todo = store
            .insert(
                "ship release",
                None,
                Some("2026-12-01".into()),
                Some("normal".into()),
                TodoStatus::Todo,
            )
            .unwrap();

        // Only `done`: text/due/priority survive.
        let updated = store
            .update(todo.id, &TodoPatch {
                done: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert!(updated.done);
        assert_eq!(updated.status, TodoStatus::Done);
        assert_eq!(updated.text, "ship release");
        assert_eq!(updated.due.as_deref(), Some("2026-12-01"));
        assert_eq!(updated.priority.as_deref(), Some("normal"));
        assert!(updated.updated_at >= updated.created_at);

        // Clear the due date; priority/text still survive, and so does the column.
        let cleared = store
            .update(todo.id, &TodoPatch {
                due: Some(None),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(cleared.due, None);
        assert_eq!(cleared.priority.as_deref(), Some("normal"));
        assert_eq!(cleared.status, TodoStatus::Done);

        assert_eq!(store.list(Status::Done).unwrap().len(), 1);
    }

    #[test]
    fn update_moves_between_columns_and_keeps_done_in_step() {
        let (_dir, store) = temp_store("update-columns");
        for text in ["a", "b", "c"] {
            store.insert(text, None, None, None, TodoStatus::Todo).unwrap();
        }
        let a = id_of(&store, "a");

        let started = store
            .update(a, &TodoPatch {
                status: Some(TodoStatus::InProgress),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(started.status, TodoStatus::InProgress);
        assert!(!started.done);
        assert_eq!(column(&store, TodoStatus::Todo), vec!["b", "c"]);

        // `status` lands the item at the bottom of its new column.
        store
            .update(id_of(&store, "b"), &TodoPatch {
                status: Some(TodoStatus::InProgress),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(column(&store, TodoStatus::InProgress), vec!["a", "b"]);

        // `done` still works and means the Done column.
        let finished = store
            .update(a, &TodoPatch {
                done: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(finished.status, TodoStatus::Done);
        assert!(finished.done);
        assert_eq!(column(&store, TodoStatus::InProgress), vec!["b"]);

        // Reopening returns it to the to-do column, not to in-progress.
        let reopened = store
            .update(a, &TodoPatch {
                done: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(reopened.status, TodoStatus::Todo);
        assert!(!reopened.done);
        assert_eq!(column(&store, TodoStatus::Todo), vec!["c", "a"]);

        // Reopening something that was never done leaves it alone.
        let kept = store
            .update(id_of(&store, "b"), &TodoPatch {
                done: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(kept.status, TodoStatus::InProgress);
    }

    #[test]
    fn move_to_reorders_within_a_column() {
        let (_dir, store) = temp_store("move-within");
        for text in ["a", "b", "c", "d"] {
            store.insert(text, None, None, None, TodoStatus::Todo).unwrap();
        }
        let (a, d) = (id_of(&store, "a"), id_of(&store, "d"));

        store.move_to(a, TodoStatus::Todo, 3).unwrap();
        assert_eq!(column(&store, TodoStatus::Todo), vec!["b", "c", "d", "a"]);

        store.move_to(d, TodoStatus::Todo, 0).unwrap();
        assert_eq!(column(&store, TodoStatus::Todo), vec!["d", "b", "c", "a"]);

        // The index counts the other cards, so "1" is the second slot.
        store.move_to(a, TodoStatus::Todo, 1).unwrap();
        assert_eq!(column(&store, TodoStatus::Todo), vec!["d", "a", "b", "c"]);

        // Out-of-range slots clamp instead of failing.
        store.move_to(a, TodoStatus::Todo, 99).unwrap();
        assert_eq!(column(&store, TodoStatus::Todo), vec!["d", "b", "c", "a"]);

        // Slots stay contiguous, so the next move starts from a clean board.
        let slots: Vec<i64> = store
            .list(Status::All)
            .unwrap()
            .into_iter()
            .map(|t| t.position)
            .collect();
        assert_eq!(slots, vec![0, 1, 2, 3]);
    }

    #[test]
    fn move_across_columns_renumbers_both_sides() {
        let (_dir, store) = temp_store("move-across");
        for text in ["a", "b", "c"] {
            store.insert(text, None, None, None, TodoStatus::Todo).unwrap();
        }
        store.insert("x", None, None, None, TodoStatus::InProgress).unwrap();
        store.insert("y", None, None, None, TodoStatus::InProgress).unwrap();
        let (a, b) = (id_of(&store, "a"), id_of(&store, "b"));

        // Into the middle of the other column.
        let list = store.move_to(a, TodoStatus::InProgress, 1).unwrap();
        assert_eq!(column(&store, TodoStatus::Todo), vec!["b", "c"]);
        assert_eq!(column(&store, TodoStatus::InProgress), vec!["x", "a", "y"]);
        let moved = list.iter().find(|t| t.id == a).unwrap();
        assert!(!moved.done);
        assert_eq!(moved.position, 1);

        // Into Done: the item counts as finished again.
        store.move_to(b, TodoStatus::Done, 0).unwrap();
        assert_eq!(column(&store, TodoStatus::Done), vec!["b"]);
        assert!(store.list(Status::Done).unwrap()[0].done);
        assert_eq!(store.list(Status::Open).unwrap().len(), 4);

        // Back out of Done.
        store.move_to(b, TodoStatus::Todo, 0).unwrap();
        assert_eq!(column(&store, TodoStatus::Todo), vec!["b", "c"]);
        assert!(store.list(Status::Done).unwrap().is_empty());
    }

    #[test]
    fn move_to_missing_id_errors_with_todo_list_hint() {
        let (_dir, store) = temp_store("move-missing");
        let err = store.move_to(4242, TodoStatus::Todo, 0).unwrap_err();
        assert!(err.contains("no todo with id 4242"), "{err}");
        assert!(err.contains("todo_list"), "{err}");
    }

    #[test]
    fn update_missing_id_errors_with_todo_list_hint() {
        let (_dir, store) = temp_store("update-missing");
        let err = store
            .update(4242, &TodoPatch {
                text: Some("nope".into()),
                ..Default::default()
            })
            .unwrap_err();
        assert!(err.contains("no todo with id 4242"), "{err}");
        assert!(err.contains("todo_list"), "{err}");
    }

    #[test]
    fn delete_and_clear_done_report_real_counts() {
        let (_dir, store) = temp_store("delete-clear");
        let a = store.insert("a", None, None, None, TodoStatus::Todo).unwrap();
        let b = store.insert("b", None, None, None, TodoStatus::Todo).unwrap();
        let c = store.insert("c", None, None, None, TodoStatus::Todo).unwrap();
        for id in [a.id, b.id] {
            store.update(id, &TodoPatch { done: Some(true), ..Default::default() }).unwrap();
        }

        assert_eq!(store.clear_done().unwrap(), 2);
        assert_eq!(store.list(Status::Open).unwrap().len(), 1);
        assert_eq!(store.clear_done().unwrap(), 0);

        assert!(store.delete(c.id).unwrap());
        assert!(!store.delete(c.id).unwrap(), "second delete is a no-op");
        assert!(store.list(Status::All).unwrap().is_empty());
    }

    #[test]
    fn list_reads_column_by_column_in_slot_order() {
        let (_dir, store) = temp_store("ordering");
        store.insert("third", None, None, None, TodoStatus::Todo).unwrap();
        store.insert("started", None, None, None, TodoStatus::InProgress).unwrap();
        store.insert("first", None, None, None, TodoStatus::Todo).unwrap();
        store.insert("finished", None, None, None, TodoStatus::Done).unwrap();

        let texts: Vec<String> = store
            .list(Status::All)
            .unwrap()
            .into_iter()
            .map(|t| t.text)
            .collect();
        assert_eq!(texts, vec!["third", "first", "started", "finished"]);
    }

    #[test]
    fn description_round_trips_and_clears() {
        let (_dir, store) = temp_store("description");
        let todo = store
            .insert(
                "renew passport",
                Some("bring two photos; office closes at 16:00".into()),
                Some("2027-01-15".into()),
                None,
                TodoStatus::Todo,
            )
            .unwrap();
        let listed = store.list(Status::Open).unwrap();
        assert_eq!(
            listed[0].description.as_deref(),
            Some("bring two photos; office closes at 16:00")
        );

        // Some(None) clears just the description; other fields survive.
        let cleared = store
            .update(todo.id, &TodoPatch {
                description: Some(None),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(cleared.description, None);
        assert_eq!(cleared.due.as_deref(), Some("2027-01-15"));
        assert_eq!(cleared.text, "renew passport");
    }

    #[test]
    fn opening_a_pre_description_database_migrates_it() {
        let dir = TempDir::new("migrate");
        // Simulate the original schema (no description column) with a row.
        {
            let conn = Connection::open(dir.0.join(DB_FILE)).unwrap();
            conn.execute_batch(
                "CREATE TABLE todos (
                    id         INTEGER PRIMARY KEY AUTOINCREMENT,
                    text       TEXT NOT NULL,
                    done       INTEGER NOT NULL DEFAULT 0,
                    due        TEXT,
                    priority   TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                INSERT INTO todos (text, done, created_at, updated_at)
                VALUES ('legacy row', 0, '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');",
            )
            .unwrap();
        }

        let store = Store::open(&dir.0).unwrap();
        let all = store.list(Status::All).unwrap();
        assert_eq!(all.len(), 1, "legacy row survives the migration");
        assert_eq!(all[0].description, None);
        assert_eq!(all[0].status, TodoStatus::Todo);
        assert_eq!(all[0].position, 0);

        // The migrated store keeps working: set a description on the legacy row.
        store
            .update(all[0].id, &TodoPatch {
                description: Some(Some("new notes".into())),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            store.list(Status::All).unwrap()[0].description.as_deref(),
            Some("new notes")
        );
    }

    #[test]
    fn opening_a_pre_board_database_keeps_the_old_order() {
        let dir = TempDir::new("migrate-board");
        {
            let conn = Connection::open(dir.0.join(DB_FILE)).unwrap();
            conn.execute_batch(
                "CREATE TABLE todos (
                    id         INTEGER PRIMARY KEY AUTOINCREMENT,
                    text       TEXT NOT NULL,
                    done       INTEGER NOT NULL DEFAULT 0,
                    due        TEXT,
                    priority   TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                INSERT INTO todos (text, done, due, priority, created_at, updated_at) VALUES
                    ('no due',        0, NULL,         NULL,    '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00'),
                    ('later due',     0, '2026-01-02', NULL,    '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00'),
                    ('earliest due',  0, '2026-01-01', 'low',   '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00'),
                    ('was finished',  1, NULL,         NULL,    '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');",
            )
            .unwrap();
        }

        let store = Store::open(&dir.0).unwrap();
        // Open items keep the due-date/priority order the list used to sort
        // by, and completed ones land in Done.
        assert_eq!(
            column(&store, TodoStatus::Todo),
            vec!["earliest due", "later due", "no due"]
        );
        assert_eq!(column(&store, TodoStatus::Done), vec!["was finished"]);

        // Reopening runs on the migrated schema like on a fresh one.
        store
            .update(id_of(&store, "was finished"), &TodoPatch {
                done: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            column(&store, TodoStatus::Todo),
            vec!["earliest due", "later due", "no due", "was finished"]
        );
    }

    #[test]
    fn opening_realigns_the_column_with_the_done_flag() {
        let (_dir, store) = temp_store("realign");
        let a = store.insert("a", None, None, None, TodoStatus::Todo).unwrap();
        let b = store.insert("b", None, None, None, TodoStatus::Todo).unwrap();

        // Simulate a pre-board build touching the store in between: it only
        // knows `done`, so the column goes stale.
        {
            let conn = store.conn.lock().unwrap();
            conn.execute("UPDATE todos SET done = 1 WHERE id = ?1", params![a.id])
                .unwrap();
            conn.execute(
                "UPDATE todos SET done = 0, status = 'done' WHERE id = ?1",
                params![b.id],
            )
            .unwrap();
        }
        drop(store);

        let store = Store::open(&_dir.0).unwrap();
        assert_eq!(column(&store, TodoStatus::Done), vec!["a"]);
        assert_eq!(column(&store, TodoStatus::Todo), vec!["b"]);
    }
}
