//! Todos feature plugin backend: a SQLite-backed kanban board (To Do / In
//! Progress / Done) the avatar reads and mutates through `todos__todo_*`
//! tools, and the settings-tab UI edits through the same store over `handle`
//! methods. Modeled on the calendar plugin backend (tool defs + JSON-method
//! router + change events).

mod store;

use chrono::Datelike;
use companion_plugin_sdk::{export_plugin, Plugin, PluginCtx, ToolDef};
use serde_json::{json, Value};
use std::sync::Arc;
use store::{Column, Status, Store, Todo, TodoPatch};

// ─── Tool definitions ────────────────────────────────────────────────────────
// Schemas stay inside the subset the chat loop's sanitizeJsonSchema keeps
// (type/description/enum/properties/required/items). Descriptions are written
// for the model in markdown: when to call, what to pass, and the never-say-the-id rule.

fn tool_defs(columns: &[Column]) -> Vec<ToolDef> {
    // The board's columns are user-defined, so the status enums and their
    // wording come from the store at call time rather than a fixed list.
    let keys: Vec<&str> = columns.iter().map(|c| c.key.as_str()).collect();
    let column_list = columns
        .iter()
        .map(|c| format!("{} ({})", c.key, c.label))
        .collect::<Vec<_>>()
        .join(", ");
    let schema = |props: Value, required: &[&str]| {
        json!({
            "type": "object",
            "properties": props,
            "required": required,
        })
    };
    vec![
        ToolDef {
            name: "todo_list".into(),
            description: r#"- List the user's todos as human-readable lines, in board order: columns left to right, each in the order the user arranged. Items outside the first open column are tagged with their column, e.g. [in progress], [on review], [done]. Lines carry due dates, priorities, and an indented description line when the item has notes.
- Use whenever the user asks what's on their list, or before updating or deleting an item.
- When you answer, describe items in words only (e.g. "you still need to buy milk").
- Never read the internal id aloud — it exists only as the `id` argument for `todo_update` or `todo_delete`."#.into(),
            input_schema: schema(
                json!({
                    "status": { "type": "string", "enum": ["open", "done", "all"], "description": "Which items to show: open (default), done, or all" },
                }),
                &[],
            ),
        },
        ToolDef {
            name: "todo_create".into(),
            description: format!(
                r#"- Add an item to the user's todo list.
- Use for requests like "add buy milk to my list" or "I need to call the dentist".
- `text` is REQUIRED and is the item itself.
- `description` optionally holds longer notes (details, links, context).
- `due` optionally accepts YYYY-MM-DD, "today", "tomorrow", or a weekday name (next occurrence).
- `priority` optionally accepts "low", "normal" (default), or "high".
- `status` optionally picks the board column (default: the first open column). Available columns: {column_list}."#
            ),
            input_schema: schema(
                json!({
                    "text": { "type": "string", "description": "The todo item, e.g. 'buy milk'" },
                    "description": { "type": "string", "description": "Optional longer notes for the item" },
                    "due": { "type": "string", "description": "Optional due date: YYYY-MM-DD, 'today', 'tomorrow', or a weekday name" },
                    "priority": { "type": "string", "enum": ["low", "normal", "high"], "description": "Optional priority. Default normal." },
                    "status": { "type": "string", "enum": keys, "description": "Optional board column for the new item" },
                }),
                &["text"],
            ),
        },
        ToolDef {
            name: "todo_update".into(),
            description: format!(
                r#"- Change an existing todo by id: mark it done or not done, edit the text or description, set or clear the due date, change priority, or move it to another column.
- Call `todo_list` first to find the id.
- Pass ONLY the fields to change; omitted fields keep their current value.
- Pass `due` or `description` as an empty string to clear it.
- `status` moves the item to a board column. Available columns: {column_list}."#
            ),
            input_schema: schema(
                json!({
                    "id": { "type": "integer", "description": "Todo id from todo_list" },
                    "text": { "type": "string", "description": "New item text" },
                    "description": { "type": "string", "description": "New longer notes for the item, or empty string to clear them" },
                    "done": { "type": "boolean", "description": "true marks the item completed, false reopens it" },
                    "status": { "type": "string", "enum": keys, "description": "New board column" },
                    "due": { "type": "string", "description": "New due date (YYYY-MM-DD, 'today', 'tomorrow', weekday name), or empty string to clear" },
                    "priority": { "type": "string", "enum": ["low", "normal", "high"], "description": "New priority" },
                }),
                &["id"],
            ),
        },
        ToolDef {
            name: "todo_delete".into(),
            description: r#"- Delete a todo by id.
- Call `todo_list` first to find the id."#.into(),
            input_schema: schema(
                json!({
                    "id": { "type": "integer", "description": "Todo id from todo_list" },
                }),
                &["id"],
            ),
        },
        ToolDef {
            name: "todo_clear_done".into(),
            description: r#"- Delete every completed todo at once.
- Use for requests like "clean up my list".
- Active (open) items are never touched."#.into(),
            input_schema: schema(json!({}), &[]),
        },
    ]
}

// ─── Arg helpers ─────────────────────────────────────────────────────────────

fn arg_str(args: &Value, key: &str) -> String {
    args.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}

/// Tool ids arrive as JSON numbers, but a model occasionally quotes them
/// ("3"); accept both instead of failing the call.
fn arg_id(args: &Value) -> Option<i64> {
    let v = args.get("id")?;
    v.as_i64().or_else(|| v.as_str()?.trim().parse().ok())
}

fn normalize_priority(raw: &str) -> Result<Option<String>, String> {
    match raw.trim().to_lowercase().as_str() {
        "" | "none" => Ok(None),
        "low" | "normal" | "high" => Ok(Some(raw.trim().to_lowercase())),
        other => Err(format!(
            "unknown priority '{other}' — use 'low', 'normal', or 'high'"
        )),
    }
}

/// Column keys come from the board, so anything else is a typo the model can
/// correct from the error alone.
fn normalize_status(raw: &str, columns: &[Column]) -> Result<String, String> {
    let key = raw.trim();
    if columns.iter().any(|c| c.key == key) {
        return Ok(key.to_string());
    }
    let keys: Vec<&str> = columns.iter().map(|c| c.key.as_str()).collect();
    Err(format!(
        "unknown status '{raw}' — use one of: {}",
        keys.join(", ")
    ))
}

/// Validate a model/user supplied description; empty clears the field.
/// Notes may legitimately run longer than the item text, so the cap is
/// generous — errors stay model-readable either way.
fn normalize_description(raw: &str) -> Result<Option<String>, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Ok(None);
    }
    if s.chars().count() > 2000 {
        return Err("todo description is too long (max 2000 characters)".into());
    }
    Ok(Some(s.to_string()))
}

/// Normalize a model-supplied due date into YYYY-MM-DD, or None when the
/// value clears the field (empty or "none"). Accepts ISO dates, 'today',
/// 'tomorrow', and weekday names (next occurrence; today counts). Errors are
/// model-readable so the model can re-ask instead of storing garbage.
fn normalize_due(raw: &str) -> Result<Option<String>, String> {
    let s = raw.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("none") {
        return Ok(None);
    }
    let today = chrono::Local::now().date_naive();
    let lower = s.to_lowercase();
    let date = match lower.as_str() {
        "today" => Some(today),
        "tomorrow" => today.succ_opt(),
        _ => chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d")
            .ok()
            .or_else(|| weekday_date(&lower, today)),
    };
    match date {
        Some(d) => Ok(Some(d.format("%Y-%m-%d").to_string())),
        None => Err(format!(
            "could not parse due date '{s}' — use YYYY-MM-DD, 'today', 'tomorrow', or a weekday name"
        )),
    }
}

fn weekday_date(s: &str, today: chrono::NaiveDate) -> Option<chrono::NaiveDate> {
    let target = match s {
        "monday" | "mon" => chrono::Weekday::Mon,
        "tuesday" | "tue" | "tues" => chrono::Weekday::Tue,
        "wednesday" | "wed" => chrono::Weekday::Wed,
        "thursday" | "thu" | "thurs" => chrono::Weekday::Thu,
        "friday" | "fri" => chrono::Weekday::Fri,
        "saturday" | "sat" => chrono::Weekday::Sat,
        "sunday" | "sun" => chrono::Weekday::Sun,
        _ => return None,
    };
    // Signed arithmetic: u32 subtraction would underflow when the target
    // weekday is earlier in the week than today (e.g. "friday" on a Sunday).
    let days_ahead =
        (target.num_days_from_monday() as i64 - today.weekday().num_days_from_monday() as i64 + 7)
            % 7;
    Some(today + chrono::Duration::days(days_ahead))
}

/// Human-readable due date for tool output: annotates relative days so the
/// model can phrase "due Friday" without doing date math.
fn due_display(due: &str) -> String {
    match chrono::NaiveDate::parse_from_str(due, "%Y-%m-%d") {
        Ok(d) => {
            let diff = (d - chrono::Local::now().date_naive()).num_days();
            match diff {
                0 => format!("{due} (today)"),
                1 => format!("{due} (tomorrow)"),
                2..=6 => format!("{due} ({})", d.format("%A")),
                _ => due.to_string(),
            }
        }
        Err(_) => due.to_string(),
    }
}

fn list_status(payload: &Value) -> Result<Status, String> {
    match payload
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("open")
    {
        "open" => Ok(Status::Open),
        "done" => Ok(Status::Done),
        "all" => Ok(Status::All),
        other => Err(format!(
            "unknown status '{other}' — use 'open', 'done', or 'all'"
        )),
    }
}

/// One todo as a model-readable line; the id is tagged tool-use-only like
/// calendar does, so the model never speaks it aloud. A description rides
/// along as an indented sub-line so the id tag stays on the item line.
fn todo_line(t: &Todo, columns: &[Column]) -> String {
    // The first open column is the default and stays untagged, so a plain
    // to-do reads exactly as it always did; everything else carries its
    // column's label.
    let default = columns
        .iter()
        .find(|c| !c.is_done)
        .or_else(|| columns.first());
    let column = columns.iter().find(|c| c.key == t.status);
    let mut line = match column {
        Some(c) if c.is_done => format!("- [done] {}", t.text),
        Some(c) if Some(c.key.as_str()) == default.map(|d| d.key.as_str()) => {
            format!("- {}", t.text)
        }
        Some(c) => format!("- [{}] {}", c.label.to_lowercase(), t.text),
        None => format!("- {}", t.text),
    };
    if let Some(due) = &t.due {
        line.push_str(&format!(" — due {}", due_display(due)));
    }
    if let Some(p) = &t.priority {
        if p != "normal" {
            line.push_str(&format!(", {p} priority"));
        }
    }
    line.push_str(&format!(" [id_for_tool_use_only: {}]", t.id));
    if let Some(d) = t
        .description
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
    {
        line.push_str(&format!("\n    {d}"));
    }
    line
}

// ─── Working state ───────────────────────────────────────────────────────────

struct Todos {
    store: Arc<Store>,
}

/// Cards per page when the caller does not ask for a size, and the ceiling.
const PAGE_DEFAULT: usize = 50;
const PAGE_MAX: usize = 200;

fn page_limit(payload: &Value) -> usize {
    payload
        .get("limit")
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(PAGE_DEFAULT)
        .clamp(1, PAGE_MAX)
}

fn page_offset(payload: &Value) -> usize {
    payload
        .get("offset")
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(0)
}

impl Todos {
    /// Just the column list: what every mutation reply carries. The board
    /// reloads its card pages from `todo.board` afterwards.
    fn columns_reply(&self) -> Result<Value, String> {
        Ok(json!({ "columns": self.store.columns()? }))
    }

    /// First page of every column, plus the columns themselves: everything
    /// the board needs to draw itself without pulling the whole list.
    fn board_reply(&self, limit: usize) -> Result<Value, String> {
        let columns = self.store.columns()?;
        let mut pages = Vec::with_capacity(columns.len());
        for column in &columns {
            let (todos, has_more, total) = self.store.page(&column.key, 0, limit)?;
            pages.push(json!({
                "status": column.key,
                "todos": todos,
                "has_more": has_more,
                "total": total,
            }));
        }
        Ok(json!({ "columns": columns, "pages": pages }))
    }

    /// Frontend methods (`ctx.backend.call`) plus the `"tool"` arm for chat
    /// tool calls. Mutations emit `todos-changed` so every window's UI
    /// refreshes (the host namespaces it to `plugin:todos:todos-changed`).
    fn route(&self, ctx: &PluginCtx, method: &str, payload: Value) -> Result<Value, String> {
        match method {
            "todo.list" => Ok(json!({
                "todos": self.store.list(list_status(&payload)?)?,
                "columns": self.store.columns()?,
            })),
            // The board loads a page per column, and asks for more as a
            // column scrolls, so showing it never pulls the whole list.
            "todo.board" => self.board_reply(page_limit(&payload)),
            "todo.page" => {
                let status = normalize_status(
                    payload
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                    &self.store.columns()?,
                )?;
                let (todos, has_more, total) =
                    self.store
                        .page(&status, page_offset(&payload), page_limit(&payload))?;
                Ok(json!({
                    "columns": self.store.columns()?,
                    "status": status,
                    "todos": todos,
                    "has_more": has_more,
                    "total": total,
                }))
            }
            "todo.create" => {
                self.op_create(&payload)?;
                ctx.emit("todos-changed", &Value::Null);
                self.columns_reply()
            }
            "todo.update" => {
                self.op_update(&payload)?;
                ctx.emit("todos-changed", &Value::Null);
                self.columns_reply()
            }
            "todo.move" => {
                let id = arg_id(&payload).ok_or("id is required")?;
                let status = normalize_status(
                    payload
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                    &self.store.columns()?,
                )?;
                // Without an index the item goes to the bottom of the column.
                let index = payload
                    .get("index")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok())
                    .unwrap_or(usize::MAX);
                self.store.move_to(id, &status, index)?;
                ctx.emit("todos-changed", &Value::Null);
                self.columns_reply()
            }
            "todo.delete" => {
                let id = arg_id(&payload).ok_or("id is required")?;
                if !self.store.delete(id)? {
                    return Err(format!("no todo with id {id} — call todo_list first"));
                }
                ctx.emit("todos-changed", &Value::Null);
                self.columns_reply()
            }
            "todo.clear_done" => {
                let cleared = self.store.clear_done()?;
                ctx.emit("todos-changed", &Value::Null);
                let mut reply = self.columns_reply()?;
                reply["cleared"] = json!(cleared);
                Ok(reply)
            }
            "column.create" => {
                self.store.add_column(&arg_str(&payload, "label"))?;
                ctx.emit("todos-changed", &Value::Null);
                self.columns_reply()
            }
            "column.update" => {
                let key = arg_str(&payload, "key");
                if key.is_empty() {
                    return Err("key is required".into());
                }
                let mut changed = false;
                if let Some(label) = payload.get("label").and_then(Value::as_str) {
                    self.store.rename_column(&key, label)?;
                    changed = true;
                }
                if let Some(is_done) = payload.get("is_done").and_then(Value::as_bool) {
                    self.store.set_column_done(&key, is_done)?;
                    changed = true;
                }
                if !changed {
                    return Err("nothing to update — pass label or is_done".into());
                }
                ctx.emit("todos-changed", &Value::Null);
                self.columns_reply()
            }
            "column.move" => {
                let key = arg_str(&payload, "key");
                let index = payload
                    .get("index")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok())
                    .unwrap_or(usize::MAX);
                self.store.move_column(&key, index)?;
                ctx.emit("todos-changed", &Value::Null);
                self.columns_reply()
            }
            "column.delete" => {
                self.store.delete_column(&arg_str(&payload, "key"))?;
                ctx.emit("todos-changed", &Value::Null);
                self.columns_reply()
            }
            "tool" => {
                let name = payload
                    .get("name")
                    .and_then(Value::as_str)
                    .ok_or("tool name missing")?;
                let args = payload.get("args").cloned().unwrap_or(Value::Null);
                self.handle_tool(ctx, name, args)
            }
            other => Err(format!("unknown method: {other}")),
        }
    }

    fn op_create(&self, payload: &Value) -> Result<Todo, String> {
        let text = arg_str(payload, "text");
        if text.is_empty() {
            return Err("text is required — the words of the todo item".into());
        }
        if text.chars().count() > 500 {
            return Err("todo text is too long (max 500 characters)".into());
        }
        let due = normalize_due(&arg_str(payload, "due"))?;
        let priority = normalize_priority(&arg_str(payload, "priority"))?;
        let description = normalize_description(&arg_str(payload, "description"))?;
        let columns = self.store.columns()?;
        let status = match payload.get("status") {
            Some(v) => normalize_status(v.as_str().unwrap_or_default(), &columns)?,
            None => columns
                .iter()
                .find(|c| !c.is_done)
                .or_else(|| columns.first())
                .map(|c| c.key.clone())
                .ok_or("the board has no columns")?,
        };
        self.store
            .insert(&text, description, due, priority, &status)
    }

    fn op_update(&self, payload: &Value) -> Result<Todo, String> {
        let id = arg_id(payload).ok_or("id is required. Call todo_list first.")?;
        let mut patch = TodoPatch::default();
        if let Some(v) = payload.get("text") {
            let text = v.as_str().map(str::trim).unwrap_or_default().to_string();
            if text.is_empty() {
                return Err("todo text cannot be empty (delete the item instead)".into());
            }
            patch.text = Some(text);
        }
        if let Some(v) = payload.get("due") {
            // JSON null means "clear the due date", same as an empty string.
            patch.due = Some(normalize_due(v.as_str().unwrap_or_default())?);
        }
        if let Some(v) = payload.get("description") {
            // JSON null means "clear the description", same as an empty string.
            patch.description = Some(normalize_description(v.as_str().unwrap_or_default())?);
        }
        if let Some(v) = payload.get("priority") {
            patch.priority = Some(normalize_priority(v.as_str().unwrap_or_default())?);
        }
        if let Some(v) = payload.get("done") {
            patch.done = Some(v.as_bool().ok_or("done must be true or false")?);
        }
        if let Some(v) = payload.get("status") {
            patch.status = Some(normalize_status(
                v.as_str().unwrap_or_default(),
                &self.store.columns()?,
            )?);
        }
        if patch.is_empty() {
            return Err(
                "nothing to update — pass text, description, due, priority, done, or status".into(),
            );
        }
        self.store.update(id, &patch)
    }

    // -- tool handlers (string replies become the model's tool result) -----

    fn tool_list(&self, args: &Value) -> Result<String, String> {
        let status = list_status(args)?;
        let todos = self.store.list(status)?;
        if todos.is_empty() {
            return Ok(match status {
                Status::Done => "No completed todos.".into(),
                Status::Open => "The todo list is empty — nothing open.".into(),
                Status::All => "The todo list is empty.".into(),
            });
        }
        let open = todos.iter().filter(|t| !t.done).count();
        let columns = self.store.columns()?;
        let lines: Vec<String> = todos.iter().map(|t| todo_line(t, &columns)).collect();
        Ok(format!(
            "{} todo(s), {} open:\n{}",
            todos.len(),
            open,
            lines.join("\n")
        ))
    }

    fn tool_create(&self, args: &Value) -> Result<String, String> {
        let todo = self.op_create(args)?;
        let mut msg = format!("Added todo \"{}\"", todo.text);
        if let Some(due) = &todo.due {
            msg.push_str(&format!(" — due {}", due_display(due)));
        }
        if let Some(p) = &todo.priority {
            if p != "normal" {
                msg.push_str(&format!(", {p} priority"));
            }
        }
        let columns = self.store.columns()?;
        let default = columns
            .iter()
            .find(|c| !c.is_done)
            .or_else(|| columns.first());
        match columns.iter().find(|c| c.key == todo.status) {
            Some(c) if c.is_done => msg.push_str(" — done"),
            Some(c) if Some(c.key.as_str()) != default.map(|d| d.key.as_str()) => {
                msg.push_str(&format!(" — {}", c.label.to_lowercase()))
            }
            _ => {}
        }
        msg.push('.');
        Ok(msg)
    }

    fn tool_update(&self, args: &Value) -> Result<String, String> {
        let todo = self.op_update(args)?;
        let columns = self.store.columns()?;
        Ok(format!("Updated: {}", todo_line(&todo, &columns)))
    }

    fn tool_delete(&self, args: &Value) -> Result<String, String> {
        let id = arg_id(args).ok_or("id is required. Call todo_list first.")?;
        if !self.store.delete(id)? {
            return Err(format!("no todo with id {id} — call todo_list first"));
        }
        Ok("Deleted that todo.".into())
    }

    fn tool_clear_done(&self, _args: &Value) -> Result<String, String> {
        let cleared = self.store.clear_done()?;
        if cleared == 0 {
            return Ok("No completed todos to clear.".into());
        }
        let open = self.store.list(Status::Open)?.len();
        Ok(format!(
            "Deleted {cleared} completed todo(s). {open} open item(s) remain."
        ))
    }

    fn handle_tool(&self, ctx: &PluginCtx, name: &str, args: Value) -> Result<Value, String> {
        let mutating = matches!(
            name,
            "todo_create" | "todo_update" | "todo_delete" | "todo_clear_done"
        );
        let result = match name {
            "todo_list" => self.tool_list(&args),
            "todo_create" => self.tool_create(&args),
            "todo_update" => self.tool_update(&args),
            "todo_delete" => self.tool_delete(&args),
            "todo_clear_done" => self.tool_clear_done(&args),
            other => return Err(format!("unknown tool: {other}")),
        }?;
        ctx.info(&format!("tool {name}"));
        // Mutating tools change the stored list: poke the settings panel so
        // tool-created items show up without a manual tab reload.
        if mutating {
            ctx.emit("todos-changed", &Value::Null);
        }
        Ok(Value::String(result))
    }
}

// ─── Plugin impl ─────────────────────────────────────────────────────────────

/// Concrete plugin type handed to `export_plugin!`.
pub struct TodosPlugin {
    inner: Option<Todos>,
    ctx: Option<PluginCtx>,
}

impl TodosPlugin {
    fn new() -> Self {
        TodosPlugin {
            inner: None,
            ctx: None,
        }
    }
}

impl Default for TodosPlugin {
    fn default() -> Self {
        Self::new()
    }
}

impl Plugin for TodosPlugin {
    fn init(&mut self, ctx: PluginCtx) -> Result<(), String> {
        let data_dir = ctx.data_dir().ok_or("host did not provide a data dir")?;
        let store = Arc::new(Store::open(&data_dir)?);
        ctx.info("todos ready");
        self.ctx = Some(ctx);
        self.inner = Some(Todos { store });
        Ok(())
    }

    fn handle(&mut self, method: &str, payload: Value) -> Result<Value, String> {
        let (todos, ctx) = match (self.inner.as_ref(), self.ctx.as_ref()) {
            (Some(t), Some(k)) => (t, k),
            _ => return Err("todos plugin failed to initialise".into()),
        };
        todos.route(ctx, method, payload)
    }

    fn tools(&mut self) -> Vec<ToolDef> {
        let columns = self
            .inner
            .as_ref()
            .and_then(|todos| todos.store.columns().ok())
            .unwrap_or_default();
        tool_defs(&columns)
    }
}

export_plugin!(TodosPlugin::new());

#[cfg(test)]
mod tests {
    use super::*;

    /// Temp data dir with Drop cleanup, so lib-level tests can exercise
    /// op_create / op_update against a real store.
    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new(tag: &str) -> TempDir {
            let dir = std::env::temp_dir().join(format!(
                "todos-plugin-lib-{tag}-{}",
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

    fn test_todos(tag: &str) -> (TempDir, Todos) {
        let dir = TempDir::new(tag);
        let todos = Todos {
            store: Arc::new(Store::open(&dir.0).unwrap()),
        };
        (dir, todos)
    }

    #[test]
    fn normalize_due_accepts_iso_and_relative_forms() {
        assert_eq!(
            normalize_due("2026-12-25").unwrap(),
            Some("2026-12-25".into())
        );
        assert_eq!(normalize_due("").unwrap(), None);
        assert_eq!(normalize_due("none").unwrap(), None);
        let today = chrono::Local::now().date_naive();
        assert_eq!(
            normalize_due("today").unwrap(),
            Some(today.format("%Y-%m-%d").to_string())
        );
        assert_eq!(
            normalize_due("TOMORROW").unwrap(),
            Some(today.succ_opt().unwrap().format("%Y-%m-%d").to_string())
        );
    }

    #[test]
    fn normalize_due_resolves_weekday_names_to_the_next_occurrence() {
        let today = chrono::Local::now().date_naive();
        let friday = normalize_due("friday").unwrap().unwrap();
        let parsed = chrono::NaiveDate::parse_from_str(&friday, "%Y-%m-%d").unwrap();
        assert_eq!(parsed.weekday(), chrono::Weekday::Fri);
        let ahead = (parsed - today).num_days();
        assert!((0..=6).contains(&ahead), "friday resolved to {friday}");
    }

    #[test]
    fn normalize_due_rejects_garbage_with_a_model_readable_error() {
        let err = normalize_due("sometime next spring").unwrap_err();
        assert!(err.contains("could not parse due date"), "{err}");
    }

    #[test]
    fn normalize_priority_validates_the_enum() {
        assert_eq!(normalize_priority("high").unwrap(), Some("high".into()));
        assert_eq!(normalize_priority("HIGH").unwrap(), Some("high".into()));
        assert_eq!(normalize_priority("").unwrap(), None);
        assert_eq!(normalize_priority("none").unwrap(), None);
        assert!(normalize_priority("urgent").is_err());
    }

    #[test]
    fn normalize_status_validates_the_columns() {
        let (_dir, todos) = test_todos("lib-status");
        let columns = todos.store.columns().unwrap();
        assert_eq!(normalize_status("todo", &columns).unwrap(), "todo");
        assert_eq!(
            normalize_status(" in_progress ", &columns).unwrap(),
            "in_progress"
        );
        assert_eq!(normalize_status("done", &columns).unwrap(), "done");
        let err = normalize_status("doing", &columns).unwrap_err();
        assert!(err.contains("use one of: todo, in_progress, done"), "{err}");
    }

    #[test]
    fn arg_id_accepts_numbers_and_numeric_strings() {
        assert_eq!(arg_id(&json!({ "id": 7 })), Some(7));
        assert_eq!(arg_id(&json!({ "id": " 7 " })), Some(7));
        assert_eq!(arg_id(&json!({ "id": "milk" })), None);
        assert_eq!(arg_id(&json!({})), None);
    }

    #[test]
    fn list_status_defaults_to_open_and_validates() {
        assert_eq!(list_status(&json!({})).unwrap(), Status::Open);
        assert_eq!(
            list_status(&json!({ "status": "all" })).unwrap(),
            Status::All
        );
        assert!(list_status(&json!({ "status": "recent" })).is_err());
    }

    #[test]
    fn descriptions_round_trip_through_create_and_update() {
        let (_dir, todos) = test_todos("lib-desc");
        let todo = todos
            .op_create(&json!({ "text": "renew passport", "description": "bring two photos" }))
            .unwrap();
        assert_eq!(todo.description.as_deref(), Some("bring two photos"));

        // Omitting the field leaves it alone; empty string (or JSON null)
        // clears it without touching anything else.
        let kept = todos
            .op_update(&json!({ "id": todo.id, "text": "renew passport soon" }))
            .unwrap();
        assert_eq!(kept.description.as_deref(), Some("bring two photos"));
        let cleared = todos
            .op_update(&json!({ "id": todo.id, "description": "" }))
            .unwrap();
        assert_eq!(cleared.description, None);
        assert_eq!(cleared.text, "renew passport soon");
        let cleared = todos
            .op_update(&json!({ "id": todo.id, "description": "again", "priority": "high" }))
            .unwrap();
        assert_eq!(cleared.description.as_deref(), Some("again"));
        let via_null = todos
            .op_update(&json!({ "id": todo.id, "description": serde_json::Value::Null }))
            .unwrap();
        assert_eq!(via_null.description, None);
        assert_eq!(via_null.priority.as_deref(), Some("high"));
    }

    #[test]
    fn description_rejects_oversized_notes_with_a_readable_error() {
        let (_dir, todos) = test_todos("lib-desc-long");
        let err = todos
            .op_create(&json!({ "text": "x", "description": "a".repeat(2001) }))
            .unwrap_err();
        assert!(err.contains("max 2000 characters"), "{err}");
    }

    #[test]
    fn create_and_update_move_items_between_columns() {
        let (_dir, todos) = test_todos("lib-columns");
        let todo = todos
            .op_create(&json!({ "text": "write the report", "status": "in_progress" }))
            .unwrap();
        assert_eq!(todo.status, "in_progress");
        assert!(!todo.done);
        assert_eq!(
            todos
                .tool_create(&json!({ "text": "x", "status": "in_progress" }))
                .unwrap(),
            "Added todo \"x\" — in progress."
        );

        // `status` and `done` are two views of the same column.
        let finished = todos
            .op_update(&json!({ "id": todo.id, "status": "done" }))
            .unwrap();
        assert_eq!(finished.status, "done");
        assert!(finished.done);
        let reopened = todos
            .op_update(&json!({ "id": todo.id, "done": false }))
            .unwrap();
        assert_eq!(reopened.status, "todo");
        assert_eq!(reopened.text, "write the report");

        let err = todos
            .op_update(&json!({ "id": todo.id, "status": "finished" }))
            .unwrap_err();
        assert!(err.contains("unknown status 'finished'"), "{err}");
        let err = todos.op_update(&json!({ "id": todo.id })).unwrap_err();
        assert!(err.contains("nothing to update"), "{err}");
    }

    #[test]
    fn tool_list_tags_items_with_their_column() {
        let (_dir, todos) = test_todos("lib-list-columns");
        todos.op_create(&json!({ "text": "buy milk" })).unwrap();
        todos
            .op_create(&json!({ "text": "write the report", "status": "in_progress" }))
            .unwrap();
        let done = todos
            .op_create(&json!({ "text": "call dentist", "status": "done" }))
            .unwrap();

        let listed = todos.tool_list(&json!({ "status": "all" })).unwrap();
        let lines: Vec<&str> = listed.lines().collect();
        assert_eq!(lines[0], "3 todo(s), 2 open:");
        assert!(lines[1].starts_with("- buy milk"), "{listed}");
        assert!(
            lines[2].starts_with("- [in progress] write the report"),
            "{listed}"
        );
        assert!(
            lines[3].starts_with(&format!(
                "- [done] call dentist [id_for_tool_use_only: {}]",
                done.id
            )),
            "{listed}"
        );
    }

    #[test]
    fn todo_line_indents_the_description_under_the_item() {
        let (_dir, todos) = test_todos("lib-line");
        let columns = todos.store.columns().unwrap();
        let t = Todo {
            id: 3,
            text: "buy milk".into(),
            description: Some("full-fat, two cartons".into()),
            done: false,
            due: Some("2026-12-04".into()),
            priority: None,
            created_at: String::new(),
            updated_at: String::new(),
            status: "todo".into(),
            position: 0,
        };
        let line = todo_line(&t, &columns);
        // The id tag stays on the item line; the notes sit indented below.
        let first = line.lines().next().unwrap();
        assert!(first.contains("buy milk"), "{line}");
        assert!(first.contains("[id_for_tool_use_only: 3]"), "{line}");
        assert!(line.contains("\n    full-fat, two cartons"), "{line}");
    }

    #[test]
    fn custom_columns_reach_the_tools_and_the_list() {
        let (_dir, todos) = test_todos("lib-custom-column");
        todos.store.add_column("On Review").unwrap();

        // Tool schemas are rebuilt from the store, so the new column is
        // offered to the model.
        let defs = tool_defs(&todos.store.columns().unwrap());
        let update = defs.iter().find(|d| d.name == "todo_update").unwrap();
        let status = &update.input_schema["properties"]["status"]["enum"];
        assert!(
            status.as_array().unwrap().iter().any(|v| v == "on_review"),
            "{status}"
        );

        let todo = todos
            .op_create(&json!({ "text": "ship it", "status": "on_review" }))
            .unwrap();
        assert_eq!(todo.status, "on_review");
        assert!(!todo.done);
        assert_eq!(
            todos
                .tool_create(&json!({ "text": "x", "status": "on_review" }))
                .unwrap(),
            "Added todo \"x\" — on review."
        );

        let listed = todos.tool_list(&json!({ "status": "all" })).unwrap();
        assert!(listed.contains("[on review] ship it"), "{listed}");
    }
}
