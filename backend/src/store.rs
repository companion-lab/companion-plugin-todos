// SQLite storage for the todos plugin: one small table, opened with the
// same pragmas as the memory plugin (WAL + NORMAL sync) and created with
// IF NOT EXISTS like the calendar store. Mutations return the fresh row(s)
// so the frontend can just take the reply's state; the list is small
// enough that reads are direct queries — no in-memory mirror to keep
// coherent (calendar mirrors its events because a scheduler walks them
// every tick; todos have no timer).
//
// Rows form a kanban board: `status` holds a column's stable key and
// `position` the slot inside it (lower is higher on screen). Columns are
// rows of their own (`columns`), so the board can grow new ones like
// "On Review" at runtime without a schema change.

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
    pub status: String,
    pub position: i64,
}

/// A board column. `key` is the stable value a todo's `status` stores;
/// `label` is what the board and the tools show and can change freely.
/// `is_done` marks a finished column, so a card's `done` flag always mirrors
/// the column it sits in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Column {
    pub key: String,
    pub label: String,
    pub position: i64,
    pub is_done: bool,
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
    pub status: Option<String>,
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
    Ok(Todo {
        id: row.get("id")?,
        text: row.get("text")?,
        description: row.get("description")?,
        done: row.get::<_, i64>("done")? != 0,
        due: row.get("due")?,
        priority: row.get("priority")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        status: row.get("status")?,
        position: row.get("position")?,
    })
}

fn row_column(row: &rusqlite::Row<'_>) -> rusqlite::Result<Column> {
    Ok(Column {
        key: row.get("key")?,
        label: row.get("label")?,
        position: row.get("position")?,
        is_done: row.get::<_, i64>("is_done")? != 0,
    })
}

/// Every column, left to right.
fn columns_on(conn: &Connection) -> Result<Vec<Column>, String> {
    let mut stmt = conn
        .prepare("SELECT key, label, position, is_done FROM columns ORDER BY position ASC, key ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_column)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// One column by key, with a readable error when it is gone.
fn fetch_column(conn: &Connection, key: &str) -> Result<Column, String> {
    conn.query_row(
        "SELECT key, label, position, is_done FROM columns WHERE key = ?1",
        params![key],
        row_column,
    )
    .map_err(|_| format!("no column '{key}'"))
}

/// The first column matching `done` (any column when `None`), falling back
/// to the first column so a board that lost its done column still works.
fn first_column(conn: &Connection, done: Option<bool>) -> Result<Column, String> {
    let columns = columns_on(conn)?;
    columns
        .iter()
        .find(|c| done.map_or(true, |d| c.is_done == d))
        .or_else(|| columns.first())
        .cloned()
        .ok_or_else(|| "the board has no columns".to_string())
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
    for column in columns_on(conn)? {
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
            .query_map(params![column.key], |r| r.get(0))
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
fn column_ids(conn: &Connection, status: &str) -> Result<Vec<i64>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM todos WHERE status = ?1 ORDER BY position ASC, id ASC")
        .map_err(|e| e.to_string())?;
    let ids: Vec<i64> = stmt
        .query_map(params![status], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(ids)
}

/// Slot an item gets when it joins the bottom of a column.
fn next_position(conn: &Connection, status: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT COALESCE(MAX(position) + 1, 0) FROM todos WHERE status = ?1",
        params![status],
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
                 (SELECT position FROM columns WHERE columns.key = todos.status) ASC,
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
            CREATE INDEX IF NOT EXISTS todos_done_idx ON todos(done);
            CREATE TABLE IF NOT EXISTS columns (
                key      TEXT PRIMARY KEY,
                label    TEXT NOT NULL,
                position INTEGER NOT NULL,
                is_done  INTEGER NOT NULL DEFAULT 0
            );",
        )
        .map_err(|e| format!("creating schema: {e}"))?;
        // A fresh board starts with the classic three columns. Existing
        // boards keep whatever `status` values they already store.
        let column_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM columns", [], |r| r.get(0))
            .map_err(|e| format!("counting columns: {e}"))?;
        if column_count == 0 {
            conn.execute_batch(
                "INSERT INTO columns (key, label, position, is_done) VALUES
                    ('todo', 'To Do', 0, 0),
                    ('in_progress', 'In Progress', 1, 0),
                    ('done', 'Done', 2, 1);",
            )
            .map_err(|e| format!("seeding columns: {e}"))?;
        }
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
        // The column is authoritative for `done` now: a card is finished
        // exactly when it sits in a done-flagged column. Rebuild the flag
        // from it, and rescue rows whose column was removed by hand.
        conn.execute_batch(
            "UPDATE todos
                 SET status = (SELECT key FROM columns ORDER BY position ASC, key ASC LIMIT 1)
                 WHERE status NOT IN (SELECT key FROM columns);
             UPDATE todos
                 SET done = COALESCE(
                     (SELECT is_done FROM columns WHERE columns.key = todos.status), 0);",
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
        status: &str,
    ) -> Result<Todo, String> {
        let now = now_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let column = fetch_column(&conn, status)?;
        let position = next_position(&conn, status)?;
        conn.execute(
            "INSERT INTO todos (text, description, done, due, priority, created_at, updated_at, status, position)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8)",
            params![
                text,
                description,
                column.is_done,
                due,
                priority,
                now,
                status,
                position
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(Todo {
            id: conn.last_insert_rowid(),
            text: text.to_string(),
            description,
            done: column.is_done,
            due,
            priority,
            created_at: now.clone(),
            updated_at: now,
            status: status.to_string(),
            position,
        })
    }

    /// Apply a partial patch. Errors when the id does not exist, so a stale
    /// id from the model surfaces as a readable "call todo_list first".
    pub fn update(&self, id: i64, patch: &TodoPatch) -> Result<Todo, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let existing = fetch_todo(&tx, id)?;
        let existing_column = fetch_column(&tx, &existing.status)?;
        let text = patch.text.clone().unwrap_or_else(|| existing.text.clone());
        let description = patch
            .description
            .clone()
            .unwrap_or_else(|| existing.description.clone());
        let status = match (&patch.status, patch.done) {
            (Some(status), _) => status.clone(),
            (None, Some(true)) => first_column(&tx, Some(true))?.key,
            // Reopening returns a finished item to the first open column; a
            // not-done item that was never finished stays where it is.
            (None, Some(false)) if existing_column.is_done => first_column(&tx, Some(false))?.key,
            _ => existing.status.clone(),
        };
        let column = fetch_column(&tx, &status)?;
        let done = column.is_done;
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
            next_position(&tx, &status)?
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
                updated.status,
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
    pub fn move_to(&self, id: i64, status: &str, index: usize) -> Result<Vec<Todo>, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let column = fetch_column(&tx, status)?;
        let from = fetch_todo(&tx, id)?.status;
        let mut source = column_ids(&tx, &from)?;
        source.retain(|other| *other != id);
        let mut target = if status == from.as_str() {
            source.clone()
        } else {
            column_ids(&tx, status)?
        };
        let slot = index.min(target.len());
        target.insert(slot, id);
        tx.execute(
            "UPDATE todos SET status = ?1, done = ?2, updated_at = ?3 WHERE id = ?4",
            params![status, column.is_done, now_rfc3339(), id],
        )
        .map_err(|e| e.to_string())?;
        if status != from.as_str() {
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

    /// Every column, left to right.
    pub fn columns(&self) -> Result<Vec<Column>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        columns_on(&conn)
    }

    /// One column's cards, a page at a time: rows from `offset` in slot
    /// order, whether more follow, and the column's total. The board loads
    /// columns in pages instead of pulling the whole list on show.
    pub fn page(
        &self,
        status: &str,
        offset: usize,
        limit: usize,
    ) -> Result<(Vec<Todo>, bool, i64), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        fetch_column(&conn, status)?;
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM todos WHERE status = ?1",
                params![status],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {TODO_FIELDS} FROM todos WHERE status = ?1
                 ORDER BY position ASC, id ASC
                 LIMIT ?2 OFFSET ?3"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![status, limit as i64, offset as i64], row_todo)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let has_more = ((offset + rows.len()) as i64) < total;
        Ok((rows, has_more, total))
    }

    /// Add a column at the right edge. Its key is a slug of the label, so
    /// "On Review" becomes `on_review` (the stable name tools and cards use).
    pub fn add_column(&self, label: &str) -> Result<Column, String> {
        let label = normalized_label(label)?;
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let key = unique_key(&tx, &label)?;
        let position = columns_on(&tx)?
            .iter()
            .map(|c| c.position)
            .max()
            .map_or(0, |p| p + 1);
        tx.execute(
            "INSERT INTO columns (key, label, position, is_done) VALUES (?1, ?2, ?3, 0)",
            params![key, label, position],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Column {
            key,
            label,
            position,
            is_done: false,
        })
    }

    /// Change a column's display name; the key (and every card) stays put.
    pub fn rename_column(&self, key: &str, label: &str) -> Result<Column, String> {
        let label = normalized_label(label)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        fetch_column(&conn, key)?;
        conn.execute(
            "UPDATE columns SET label = ?1 WHERE key = ?2",
            params![label, key],
        )
        .map_err(|e| e.to_string())?;
        fetch_column(&conn, key)
    }

    /// Mark a column as counting for "done". Cards already in it follow.
    /// The last done column cannot be un-flagged: reopening needs a target.
    pub fn set_column_done(&self, key: &str, is_done: bool) -> Result<Column, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let column = fetch_column(&tx, key)?;
        if !is_done
            && column.is_done
            && columns_on(&tx)?.iter().filter(|c| c.is_done).count() <= 1
        {
            return Err("the board needs at least one done column".into());
        }
        tx.execute(
            "UPDATE columns SET is_done = ?1 WHERE key = ?2",
            params![is_done, key],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE todos SET done = ?1 WHERE status = ?2",
            params![is_done, key],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        fetch_column(&conn, key)
    }

    /// Move a column to `index` (counted without the column itself).
    pub fn move_column(&self, key: &str, index: usize) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut keys: Vec<String> = columns_on(&tx)?.into_iter().map(|c| c.key).collect();
        let at = keys
            .iter()
            .position(|k| k == key)
            .ok_or_else(|| format!("no column '{key}'"))?;
        keys.remove(at);
        let slot = index.min(keys.len());
        keys.insert(slot, key.to_string());
        for (slot, k) in keys.iter().enumerate() {
            tx.execute(
                "UPDATE columns SET position = ?1 WHERE key = ?2",
                params![slot as i64, k],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// Delete a column, moving its cards to the first remaining column.
    pub fn delete_column(&self, key: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let columns = columns_on(&tx)?;
        let column = columns
            .iter()
            .find(|c| c.key == key)
            .ok_or_else(|| format!("no column '{key}'"))?
            .clone();
        if columns.len() <= 1 {
            return Err("the board needs at least one column".into());
        }
        if column.is_done && columns.iter().filter(|c| c.is_done).count() <= 1 {
            return Err("mark another column as done first".into());
        }
        let target = columns
            .iter()
            .find(|c| c.key != key)
            .expect("more than one column")
            .clone();
        let mut position = next_position(&tx, &target.key)?;
        for id in column_ids(&tx, key)? {
            tx.execute(
                "UPDATE todos SET status = ?1, done = ?2, position = ?3 WHERE id = ?4",
                params![target.key, target.is_done, position, id],
            )
            .map_err(|e| e.to_string())?;
            position += 1;
        }
        tx.execute("DELETE FROM columns WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        // Close the gap the deleted column left in the order.
        for (slot, c) in columns_on(&tx)?.iter().enumerate() {
            tx.execute(
                "UPDATE columns SET position = ?1 WHERE key = ?2",
                params![slot as i64, c.key],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }
}

fn normalized_label(raw: &str) -> Result<String, String> {
    let label = raw.trim();
    if label.is_empty() {
        return Err("column name cannot be empty".into());
    }
    if label.chars().count() > 40 {
        return Err("column name is too long (max 40 characters)".into());
    }
    Ok(label.to_string())
}

/// "On Review" -> "on_review"; punctuation collapses into single
/// underscores. Non-ASCII labels fall back to a plain "column" base.
fn slugify(label: &str) -> String {
    let mut out = String::new();
    let mut after_sep = true;
    for c in label.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            after_sep = false;
        } else if !after_sep {
            out.push('_');
            after_sep = true;
        }
    }
    while out.ends_with('_') {
        out.pop();
    }
    if out.is_empty() {
        "column".to_string()
    } else {
        out
    }
}

/// A slug no column uses yet (`on_review`, `on_review_2`, ...).
fn unique_key(conn: &Connection, label: &str) -> Result<String, String> {
    let base = slugify(label);
    let mut candidate = base.clone();
    let mut n = 2;
    loop {
        let taken: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM columns WHERE key = ?1",
                params![candidate],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if taken == 0 {
            return Ok(candidate);
        }
        candidate = format!("{base}_{n}");
        n += 1;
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
    fn column(store: &Store, status: &str) -> Vec<String> {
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
                "todo",
            )
            .unwrap();
        store
            .insert("call dentist", None, None, None, "todo")
            .unwrap();

        let all = store.list(Status::All).unwrap();
        assert_eq!(all.len(), 2);
        let milk = all.iter().find(|t| t.text == "buy milk").unwrap();
        assert_eq!(milk.due.as_deref(), Some("2026-12-04"));
        assert_eq!(milk.priority.as_deref(), Some("high"));
        assert!(!milk.done);
        assert_eq!(milk.status, "todo");
        assert!(!milk.created_at.is_empty());
        assert_eq!(milk.created_at, milk.updated_at);

        assert_eq!(store.list(Status::Open).unwrap().len(), 2);
        assert!(store.list(Status::Done).unwrap().is_empty());
    }

    #[test]
    fn new_items_join_the_bottom_of_their_column() {
        let (_dir, store) = temp_store("insert-bottom");
        store.insert("a", None, None, None, "todo").unwrap();
        store.insert("b", None, None, None, "todo").unwrap();
        let started = store
            .insert("c", None, None, None, "in_progress")
            .unwrap();
        let finished = store
            .insert("d", None, None, None, "done")
            .unwrap();

        assert_eq!(column(&store, "todo"), vec!["a", "b"]);
        assert_eq!(column(&store, "in_progress"), vec!["c"]);
        assert_eq!(column(&store, "done"), vec!["d"]);
        assert!(!started.done);
        assert!(finished.done);

        // A deleted top card leaves a gap that must not swallow the next one.
        store.delete(id_of(&store, "a")).unwrap();
        store.insert("e", None, None, None, "todo").unwrap();
        assert_eq!(column(&store, "todo"), vec!["b", "e"]);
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
                "todo",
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
        assert_eq!(updated.status, "done");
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
        assert_eq!(cleared.status, "done");

        assert_eq!(store.list(Status::Done).unwrap().len(), 1);
    }

    #[test]
    fn update_moves_between_columns_and_keeps_done_in_step() {
        let (_dir, store) = temp_store("update-columns");
        for text in ["a", "b", "c"] {
            store.insert(text, None, None, None, "todo").unwrap();
        }
        let a = id_of(&store, "a");

        let started = store
            .update(a, &TodoPatch {
                status: Some("in_progress".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(started.status, "in_progress");
        assert!(!started.done);
        assert_eq!(column(&store, "todo"), vec!["b", "c"]);

        // `status` lands the item at the bottom of its new column.
        store
            .update(id_of(&store, "b"), &TodoPatch {
                status: Some("in_progress".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(column(&store, "in_progress"), vec!["a", "b"]);

        // `done` still works and means the Done column.
        let finished = store
            .update(a, &TodoPatch {
                done: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(finished.status, "done");
        assert!(finished.done);
        assert_eq!(column(&store, "in_progress"), vec!["b"]);

        // Reopening returns it to the to-do column, not to in-progress.
        let reopened = store
            .update(a, &TodoPatch {
                done: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(reopened.status, "todo");
        assert!(!reopened.done);
        assert_eq!(column(&store, "todo"), vec!["c", "a"]);

        // Reopening something that was never done leaves it alone.
        let kept = store
            .update(id_of(&store, "b"), &TodoPatch {
                done: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(kept.status, "in_progress");
    }

    #[test]
    fn move_to_reorders_within_a_column() {
        let (_dir, store) = temp_store("move-within");
        for text in ["a", "b", "c", "d"] {
            store.insert(text, None, None, None, "todo").unwrap();
        }
        let (a, d) = (id_of(&store, "a"), id_of(&store, "d"));

        store.move_to(a, "todo", 3).unwrap();
        assert_eq!(column(&store, "todo"), vec!["b", "c", "d", "a"]);

        store.move_to(d, "todo", 0).unwrap();
        assert_eq!(column(&store, "todo"), vec!["d", "b", "c", "a"]);

        // The index counts the other cards, so "1" is the second slot.
        store.move_to(a, "todo", 1).unwrap();
        assert_eq!(column(&store, "todo"), vec!["d", "a", "b", "c"]);

        // Out-of-range slots clamp instead of failing.
        store.move_to(a, "todo", 99).unwrap();
        assert_eq!(column(&store, "todo"), vec!["d", "b", "c", "a"]);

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
            store.insert(text, None, None, None, "todo").unwrap();
        }
        store.insert("x", None, None, None, "in_progress").unwrap();
        store.insert("y", None, None, None, "in_progress").unwrap();
        let (a, b) = (id_of(&store, "a"), id_of(&store, "b"));

        // Into the middle of the other column.
        let list = store.move_to(a, "in_progress", 1).unwrap();
        assert_eq!(column(&store, "todo"), vec!["b", "c"]);
        assert_eq!(column(&store, "in_progress"), vec!["x", "a", "y"]);
        let moved = list.iter().find(|t| t.id == a).unwrap();
        assert!(!moved.done);
        assert_eq!(moved.position, 1);

        // Into Done: the item counts as finished again.
        store.move_to(b, "done", 0).unwrap();
        assert_eq!(column(&store, "done"), vec!["b"]);
        assert!(store.list(Status::Done).unwrap()[0].done);
        assert_eq!(store.list(Status::Open).unwrap().len(), 4);

        // Back out of Done.
        store.move_to(b, "todo", 0).unwrap();
        assert_eq!(column(&store, "todo"), vec!["b", "c"]);
        assert!(store.list(Status::Done).unwrap().is_empty());
    }

    #[test]
    fn move_to_missing_id_errors_with_todo_list_hint() {
        let (_dir, store) = temp_store("move-missing");
        let err = store.move_to(4242, "todo", 0).unwrap_err();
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
        let a = store.insert("a", None, None, None, "todo").unwrap();
        let b = store.insert("b", None, None, None, "todo").unwrap();
        let c = store.insert("c", None, None, None, "todo").unwrap();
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
        store.insert("third", None, None, None, "todo").unwrap();
        store.insert("started", None, None, None, "in_progress").unwrap();
        store.insert("first", None, None, None, "todo").unwrap();
        store.insert("finished", None, None, None, "done").unwrap();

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
                "todo",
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
        assert_eq!(all[0].status, "todo");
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
            column(&store, "todo"),
            vec!["earliest due", "later due", "no due"]
        );
        assert_eq!(column(&store, "done"), vec!["was finished"]);

        // Reopening runs on the migrated schema like on a fresh one.
        store
            .update(id_of(&store, "was finished"), &TodoPatch {
                done: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            column(&store, "todo"),
            vec!["earliest due", "later due", "no due", "was finished"]
        );
    }

    #[test]
    fn opening_rebuilds_the_done_flag_from_the_column() {
        let (_dir, store) = temp_store("realign");
        let a = store.insert("a", None, None, None, "todo").unwrap();
        let b = store.insert("b", None, None, None, "todo").unwrap();

        // Simulate a store touched by hand (or a pre-board build): the
        // column and the done flag disagree.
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
        // The column is authoritative: a finished flag on a to-do card is
        // cleared, and a done-column card counts as finished.
        assert_eq!(column(&store, "done"), vec!["b"]);
        assert_eq!(column(&store, "todo"), vec!["a"]);
        let all = store.list(Status::All).unwrap();
        assert!(all.iter().find(|t| t.id == b.id).unwrap().done);
        assert!(!all.iter().find(|t| t.id == a.id).unwrap().done);
    }

    #[test]
    fn a_fresh_store_seeds_the_classic_columns() {
        let (_dir, store) = temp_store("seed-columns");
        let columns = store.columns().unwrap();
        let summary: Vec<(&str, &str, i64, bool)> = columns
            .iter()
            .map(|c| (c.key.as_str(), c.label.as_str(), c.position, c.is_done))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("todo", "To Do", 0, false),
                ("in_progress", "In Progress", 1, false),
                ("done", "Done", 2, true),
            ]
        );
    }

    #[test]
    fn add_column_slugs_labels_and_keeps_keys_unique() {
        let (_dir, store) = temp_store("add-column");
        let review = store.add_column("On Review").unwrap();
        assert_eq!(review.key, "on_review");
        assert_eq!(review.label, "On Review");
        assert!(!review.is_done);
        assert_eq!(review.position, 3);

        // Same label again gets a distinct key rather than clobbering.
        let again = store.add_column("  On Review  ").unwrap();
        assert_eq!(again.key, "on_review_2");
        assert_eq!(again.label, "On Review");

        assert!(store.add_column("   ").is_err());
        assert_eq!(store.columns().unwrap().len(), 5);
    }

    #[test]
    fn cards_live_in_custom_columns() {
        let (_dir, store) = temp_store("custom-column");
        store.add_column("On Review").unwrap();
        let card = store.insert("ship it", None, None, None, "on_review").unwrap();
        assert_eq!(card.status, "on_review");
        assert!(!card.done);
        assert_eq!(column(&store, "on_review"), vec!["ship it"]);

        // Unknown columns are refused instead of stranding the card.
        assert!(store.insert("lost", None, None, None, "nope").is_err());
        assert!(store.move_to(card.id, "nope", 0).is_err());
    }

    #[test]
    fn page_walks_a_column_in_slots_without_loading_it_all() {
        let (_dir, store) = temp_store("page");
        for text in ["a", "b", "c", "d", "e"] {
            store.insert(text, None, None, None, "todo").unwrap();
        }
        let texts = |rows: Vec<Todo>| -> Vec<String> { rows.into_iter().map(|t| t.text).collect() };

        let (first, more, total) = store.page("todo", 0, 2).unwrap();
        assert_eq!(texts(first), vec!["a", "b"]);
        assert!(more);
        assert_eq!(total, 5);

        let (second, more, _) = store.page("todo", 2, 2).unwrap();
        assert_eq!(texts(second), vec!["c", "d"]);
        assert!(more);

        let (last, more, _) = store.page("todo", 4, 2).unwrap();
        assert_eq!(texts(last), vec!["e"]);
        assert!(!more);

        // Past the end is an empty page, not an error.
        let (empty, more, _) = store.page("todo", 99, 2).unwrap();
        assert!(empty.is_empty());
        assert!(!more);

        assert!(store.page("missing", 0, 2).is_err());
    }

    #[test]
    fn rename_column_keeps_the_key_and_its_cards() {
        let (_dir, store) = temp_store("rename-column");
        store.add_column("On Review").unwrap();
        store.insert("ship it", None, None, None, "on_review").unwrap();

        let renamed = store.rename_column("on_review", "Reviewing").unwrap();
        assert_eq!(renamed.key, "on_review");
        assert_eq!(renamed.label, "Reviewing");
        assert_eq!(column(&store, "on_review"), vec!["ship it"]);
        assert!(store.rename_column("on_review", " ").is_err());
        assert!(store.rename_column("missing", "x").is_err());
    }

    #[test]
    fn move_column_reorders_the_board() {
        let (_dir, store) = temp_store("move-column");
        store.add_column("On Review").unwrap();

        store.move_column("on_review", 0).unwrap();
        let keys: Vec<String> = store.columns().unwrap().into_iter().map(|c| c.key).collect();
        assert_eq!(keys, vec!["on_review", "todo", "in_progress", "done"]);

        // Out-of-range slots clamp to the right edge.
        store.move_column("on_review", 99).unwrap();
        let keys: Vec<String> = store.columns().unwrap().into_iter().map(|c| c.key).collect();
        assert_eq!(keys, vec!["todo", "in_progress", "done", "on_review"]);
        assert!(store.move_column("missing", 0).is_err());
    }

    #[test]
    fn set_column_done_flags_the_column_and_its_cards() {
        let (_dir, store) = temp_store("column-done");
        store.add_column("Shipped").unwrap();
        let card = store.insert("ship it", None, None, None, "shipped").unwrap();
        assert!(!card.done);

        let column = store.set_column_done("shipped", true).unwrap();
        assert!(column.is_done);
        assert!(store.list(Status::All).unwrap()[0].done);
        assert_eq!(store.list(Status::Done).unwrap().len(), 1);

        // The last done column cannot be un-flagged: reopening needs a target.
        store.set_column_done("done", false).unwrap();
        let err = store.set_column_done("shipped", false).unwrap_err();
        assert!(err.contains("at least one done column"), "{err}");
    }

    #[test]
    fn delete_column_moves_its_cards_to_the_first_column() {
        let (_dir, store) = temp_store("delete-column");
        store.add_column("On Review").unwrap();
        store.insert("keep", None, None, None, "todo").unwrap();
        store.insert("move me", None, None, None, "on_review").unwrap();

        store.delete_column("on_review").unwrap();
        assert_eq!(column(&store, "todo"), vec!["keep", "move me"]);
        assert!(store.columns().unwrap().iter().all(|c| c.key != "on_review"));
        // Positions stay contiguous after the merge.
        let slots: Vec<i64> = store
            .list(Status::All)
            .unwrap()
            .into_iter()
            .filter(|t| t.status == "todo")
            .map(|t| t.position)
            .collect();
        assert_eq!(slots, vec![0, 1]);

        assert!(store.delete_column("missing").is_err());
    }

    #[test]
    fn the_board_keeps_at_least_one_column_and_one_done_column() {
        let (_dir, store) = temp_store("column-invariants");
        let err = store.delete_column("done").unwrap_err();
        assert!(err.contains("mark another column as done first"), "{err}");

        store.delete_column("in_progress").unwrap();
        store.delete_column("todo").unwrap();
        let err = store.delete_column("done").unwrap_err();
        assert!(err.contains("at least one column"), "{err}");
    }
}
