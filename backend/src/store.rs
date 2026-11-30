// SQLite storage for the todos plugin: one small table, opened with the
// same pragmas as the memory plugin (WAL + NORMAL sync) and created with
// IF NOT EXISTS like the calendar store. Mutations return the fresh row(s)
// so the frontend can just take the reply's state; the list is small
// enough that reads are direct queries — no in-memory mirror to keep
// coherent (calendar mirrors its events because a scheduler walks them
// every tick; todos have no timer).

use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

const DB_FILE: &str = "todos.db";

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
}

impl TodoPatch {
    pub fn is_empty(&self) -> bool {
        self.text.is_none()
            && self.description.is_none()
            && self.due.is_none()
            && self.priority.is_none()
            && self.done.is_none()
    }
}

pub struct Store {
    conn: Mutex<Connection>,
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn row_todo(row: &rusqlite::Row<'_>) -> rusqlite::Result<Todo> {
    Ok(Todo {
        id: row.get("id")?,
        text: row.get("text")?,
        description: row.get("description")?,
        done: row.get::<_, i64>("done")? != 0,
        due: row.get("due")?,
        priority: row.get("priority")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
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
                updated_at  TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS todos_done_idx ON todos(done);",
        )
        .map_err(|e| format!("creating schema: {e}"))?;
        // Databases created before descriptions existed lack the column; add
        // it in place instead of failing to open the store.
        let has_description: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('todos') WHERE name = 'description'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n > 0)
            .map_err(|e| format!("inspecting todos schema: {e}"))?;
        if !has_description {
            conn.execute_batch("ALTER TABLE todos ADD COLUMN description TEXT;")
                .map_err(|e| format!("migrating todos schema: {e}"))?;
        }
        Ok(Store {
            conn: Mutex::new(conn),
        })
    }

    pub fn list(&self, status: Status) -> Result<Vec<Todo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare_cached(
                // Open items first; among them the most urgent wins: due
                // dates ascending, then high > normal > low, then oldest id.
                // Done items sink to the bottom in reverse completion order.
                "SELECT id, text, description, done, due, priority, created_at, updated_at FROM todos
                 WHERE (?1 = 'all' OR (?1 = 'open' AND done = 0) OR (?1 = 'done' AND done = 1))
                 ORDER BY done ASC,
                          CASE WHEN due IS NULL THEN 1 ELSE 0 END ASC,
                          due ASC,
                          CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END ASC,
                          id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![status.as_str()], row_todo)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn insert(
        &self,
        text: &str,
        description: Option<String>,
        due: Option<String>,
        priority: Option<String>,
    ) -> Result<Todo, String> {
        let now = now_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO todos (text, description, done, due, priority, created_at, updated_at)
             VALUES (?1, ?2, 0, ?3, ?4, ?5, ?5)",
            params![text, description, due, priority, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(Todo {
            id: conn.last_insert_rowid(),
            text: text.to_string(),
            description,
            done: false,
            due,
            priority,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    /// Apply a partial patch. Errors when the id does not exist, so a stale
    /// id from the model surfaces as a readable "call todo_list first".
    pub fn update(&self, id: i64, patch: &TodoPatch) -> Result<Todo, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let existing = tx
            .query_row(
                "SELECT id, text, description, done, due, priority, created_at, updated_at FROM todos WHERE id = ?1",
                params![id],
                row_todo,
            )
            .map_err(|_| format!("no todo with id {id} — call todo_list first"))?;
        let text = patch.text.clone().unwrap_or_else(|| existing.text.clone());
        let description = patch
            .description
            .clone()
            .unwrap_or_else(|| existing.description.clone());
        let done = patch.done.unwrap_or(existing.done);
        let due = patch.due.clone().unwrap_or_else(|| existing.due.clone());
        let priority = patch
            .priority
            .clone()
            .unwrap_or_else(|| existing.priority.clone());
        let updated = Todo {
            id: existing.id,
            created_at: existing.created_at,
            updated_at: now_rfc3339(),
            text,
            description,
            done,
            due,
            priority,
        };
        tx.execute(
            "UPDATE todos SET text = ?1, description = ?2, done = ?3, due = ?4, priority = ?5, updated_at = ?6
             WHERE id = ?7",
            params![
                updated.text,
                updated.description,
                updated.done as i64,
                updated.due,
                updated.priority,
                updated.updated_at,
                id
            ],
        )
        .map_err(|e| e.to_string())?;
        // Dropping the transaction without commit would roll the UPDATE back.
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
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

    #[test]
    fn insert_and_list_round_trip_preserves_fields() {
        let (_dir, store) = temp_store("round-trip");
        store
            .insert(
                "buy milk",
                None,
                Some("2026-12-04".into()),
                Some("high".into()),
            )
            .unwrap();
        store.insert("call dentist", None, None, None).unwrap();

        let all = store.list(Status::All).unwrap();
        assert_eq!(all.len(), 2);
        let milk = all.iter().find(|t| t.text == "buy milk").unwrap();
        assert_eq!(milk.due.as_deref(), Some("2026-12-04"));
        assert_eq!(milk.priority.as_deref(), Some("high"));
        assert!(!milk.done);
        assert!(!milk.created_at.is_empty());
        assert_eq!(milk.created_at, milk.updated_at);

        assert_eq!(store.list(Status::Open).unwrap().len(), 2);
        assert!(store.list(Status::Done).unwrap().is_empty());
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
        assert_eq!(updated.text, "ship release");
        assert_eq!(updated.due.as_deref(), Some("2026-12-01"));
        assert_eq!(updated.priority.as_deref(), Some("normal"));
        assert!(updated.updated_at >= updated.created_at);

        // Clear the due date; priority/text still survive.
        let cleared = store
            .update(todo.id, &TodoPatch {
                due: Some(None),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(cleared.due, None);
        assert_eq!(cleared.priority.as_deref(), Some("normal"));

        assert_eq!(store.list(Status::Done).unwrap().len(), 1);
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
        let a = store.insert("a", None, None, None).unwrap();
        let b = store.insert("b", None, None, None).unwrap();
        let c = store.insert("c", None, None, None).unwrap();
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
    fn list_orders_by_due_then_priority_with_done_last() {
        let (_dir, store) = temp_store("ordering");
        store.insert("normal later due", None, Some("2026-01-02".into()), None).unwrap();
        store.insert("low earliest due", None, Some("2026-01-01".into()), Some("low".into())).unwrap();
        store.insert("high no due", None, None, Some("high".into())).unwrap();
        let done = store.insert("done item", None, None, None).unwrap();
        store
            .update(done.id, &TodoPatch { done: Some(true), ..Default::default() })
            .unwrap();

        let texts: Vec<String> = store
            .list(Status::All)
            .unwrap()
            .into_iter()
            .map(|t| t.text)
            .collect();
        assert_eq!(
            texts,
            vec![
                "low earliest due".to_string(),  // due date first
                "normal later due".to_string(),
                "high no due".to_string(),       // no due sinks below dated ones
                "done item".to_string(),         // done always last
            ]
        );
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
}
