// SQLite commands backing TauriDatabaseDriver (Phase 2).
// Speaks the tiny DatabaseDriver surface from packages/lib/database-driver.ts:
// open / close / selectOne / selectAll / exec, with positional params only.
// Rows are returned as JSON objects; BLOB columns are base64 strings
// (documented Phase 2 limitation — Joplin stores attachments as files,
// so BLOB columns are rare outside the not-yet-enabled embeddings tables).
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use rusqlite::{types::ValueRef, Connection, Row};
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use std::sync::Mutex;

pub struct DbState(pub Mutex<Option<Connection>>);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbStatement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<JsonValue>,
}

fn to_sqlite(value: &JsonValue) -> rusqlite::types::Value {
    match value {
        JsonValue::Null => rusqlite::types::Value::Null,
        JsonValue::Bool(b) => rusqlite::types::Value::Integer(i64::from(*b)),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                rusqlite::types::Value::Integer(i)
            } else if let Some(u) = n.as_u64() {
                rusqlite::types::Value::Integer(u as i64)
            } else {
                rusqlite::types::Value::Real(n.as_f64().unwrap_or(0.0))
            }
        }
        JsonValue::String(s) => rusqlite::types::Value::Text(s.clone()),
        // Arrays arrive only if a caller passes raw bytes; treat as blob.
        JsonValue::Array(a) => {
            let bytes: Vec<u8> = a
                .iter()
                .filter_map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok()))
                .collect();
            rusqlite::types::Value::Blob(bytes)
        }
        JsonValue::Object(_) => rusqlite::types::Value::Null,
    }
}

fn err_string(e: rusqlite::Error) -> String {
    match &e {
        rusqlite::Error::SqliteFailure(ffi, _) => {
            format!("{:?}: {}", ffi.code, e)
        }
        _ => e.to_string(),
    }
}

fn row_to_json(row: &Row, columns: &[String]) -> rusqlite::Result<JsonValue> {
    let mut obj = serde_json::Map::with_capacity(columns.len());
    for (i, col) in columns.iter().enumerate() {
        let value = match row.get_ref(i)? {
            ValueRef::Null => JsonValue::Null,
            ValueRef::Integer(n) => json!(n),
            ValueRef::Real(r) => json!(r),
            ValueRef::Text(t) => JsonValue::String(String::from_utf8_lossy(t).into_owned()),
            ValueRef::Blob(b) => JsonValue::String(BASE64.encode(b)),
        };
        obj.insert(col.clone(), value);
    }
    Ok(JsonValue::Object(obj))
}

fn with_conn<T>(
    state: &DbState,
    f: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_mut().ok_or("database not open")?;
    f(conn)
}

fn select_all_conn(
    conn: &Connection,
    sql: &str,
    params: &[JsonValue],
) -> Result<Vec<JsonValue>, String> {
    let sqlite_params: Vec<rusqlite::types::Value> = params.iter().map(to_sqlite).collect();
    let mut stmt = conn.prepare(sql).map_err(err_string)?;
    let columns: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt
        .query(rusqlite::params_from_iter(sqlite_params.iter()))
        .map_err(err_string)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(err_string)? {
        out.push(row_to_json(row, &columns).map_err(err_string)?);
    }
    Ok(out)
}

fn exec_conn(conn: &Connection, sql: &str, params: &[JsonValue]) -> Result<(), String> {
    let sqlite_params: Vec<rusqlite::types::Value> = params.iter().map(to_sqlite).collect();
    conn.execute(sql, rusqlite::params_from_iter(sqlite_params.iter()))
        .map_err(err_string)?;
    Ok(())
}

#[tauri::command]
pub fn db_open(state: tauri::State<DbState>, name: String) -> Result<(), String> {
    let conn = Connection::open(&name).map_err(err_string)?;
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    *guard = Some(conn);
    Ok(())
}

#[tauri::command]
pub fn db_close(state: tauri::State<DbState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    guard.take();
    Ok(())
}

#[tauri::command]
pub fn db_select_one(
    state: tauri::State<DbState>,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<Option<JsonValue>, String> {
    with_conn(&state, |conn| {
        Ok(select_all_conn(conn, &sql, &params)?.into_iter().next())
    })
}

#[tauri::command]
pub fn db_select_all(
    state: tauri::State<DbState>,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<Vec<JsonValue>, String> {
    with_conn(&state, |conn| select_all_conn(conn, &sql, &params))
}

#[tauri::command]
pub fn db_exec(
    state: tauri::State<DbState>,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<(), String> {
    with_conn(&state, |conn| exec_conn(conn, &sql, &params))
}

#[tauri::command]
pub fn db_exec_batch(
    state: tauri::State<DbState>,
    statements: Vec<DbStatement>,
) -> Result<(), String> {
    with_conn(&state, |conn| {
        let tx = conn.transaction().map_err(err_string)?;
        for statement in &statements {
            let sqlite_params: Vec<rusqlite::types::Value> =
                statement.params.iter().map(to_sqlite).collect();
            tx.execute(
                &statement.sql,
                rusqlite::params_from_iter(sqlite_params.iter()),
            )
            .map_err(err_string)?;
        }
        tx.commit().map_err(err_string)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        exec_conn(&conn, "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT, pinned INTEGER)", &[]).unwrap();
        exec_conn(&conn, "INSERT INTO notes VALUES (?, ?, ?)", &[json!("n1"), json!("First"), json!(1)]).unwrap();
        exec_conn(&conn, "INSERT INTO notes VALUES (?, ?, ?)", &[json!("n2"), json!("Second"), json!(0)]).unwrap();
        conn
    }

    #[test]
    fn select_all_and_one_return_row_objects() {
        let conn = mem_db();
        let rows = select_all_conn(&conn, "SELECT id, title FROM notes ORDER BY id", &[]).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["title"], json!("First"));
        let one = select_all_conn(&conn, "SELECT title FROM notes WHERE id = ?", &[json!("n2")]).unwrap();
        assert_eq!(one[0]["title"], json!("Second"));
        let none = select_all_conn(&conn, "SELECT title FROM notes WHERE id = ?", &[json!("missing")]).unwrap();
        assert!(none.is_empty());
    }

    #[test]
    fn exec_binds_positional_params() {
        let conn = mem_db();
        exec_conn(&conn, "UPDATE notes SET title = ? WHERE id = ?", &[json!("Renamed"), json!("n1")]).unwrap();
        let rows = select_all_conn(&conn, "SELECT title FROM notes WHERE id = 'n1'", &[]).unwrap();
        assert_eq!(rows[0]["title"], json!("Renamed"));
    }

    #[test]
    fn batch_is_transactional() {
        let mut conn = mem_db();
        let tx = conn.transaction().unwrap();
        tx.execute("INSERT INTO notes VALUES ('n3', 'Third', 0)", []).unwrap();
        assert!(tx.execute("INSERT INTO nope VALUES (1)", []).is_err());
        drop(tx); // rolls back
        let rows = select_all_conn(&conn, "SELECT id FROM notes WHERE id = 'n3'", &[]).unwrap();
        assert!(rows.is_empty());
    }
}
