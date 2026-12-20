// Phase 1 walking skeleton (see TAURI_MIGRATION_PLAN.md §5).
// One window + note persistence via std::fs commands, scoped to
// <app_data_dir>/notes/. Replaced by the real lib drivers in Phase 2.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{http::Response, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Note {
    id: String,
    title: String,
    body: String,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteSummary {
    id: String,
    title: String,
    updated_at: i64,
}

fn notes_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("notes");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

// Note ids come from the frontend; never let one escape the notes dir.
fn validate_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if ok {
        Ok(())
    } else {
        Err(format!("invalid note id: {id:?}"))
    }
}

fn note_path(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    validate_id(id)?;
    Ok(notes_dir(app)?.join(format!("{id}.json")))
}

#[tauri::command]
fn note_save(app: tauri::AppHandle, note: Note) -> Result<(), String> {
    let path = note_path(&app, &note.id)?;
    let json = serde_json::to_string_pretty(&note).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

#[tauri::command]
fn note_load(app: tauri::AppHandle, id: String) -> Result<Note, String> {
    let path = note_path(&app, &id)?;
    let json = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&json).map_err(|e| e.to_string())
}

#[tauri::command]
fn note_list(app: tauri::AppHandle) -> Result<Vec<NoteSummary>, String> {
    let dir = notes_dir(&app)?;
    let mut notes = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(json) = std::fs::read_to_string(&path) {
            if let Ok(note) = serde_json::from_str::<Note>(&json) {
                notes.push(NoteSummary {
                    id: note.id,
                    title: note.title,
                    updated_at: note.updated_at,
                });
            }
        }
    }
    notes.sort_by_key(|n| std::cmp::Reverse(n.updated_at));
    Ok(notes)
}

fn main() {
    tauri::Builder::default()
        // Phase 1 stub: proves custom-protocol registration works.
        // Real attachment/plugin serving lands in Phases 3 and 5.
        .register_uri_scheme_protocol("joplin-content", |_ctx, _request| {
            Response::builder()
                .status(404)
                .header("content-type", "text/plain")
                .body(b"joplin-content:// not implemented yet (Phase 1 stub)".to_vec())
                .expect("valid 404 response")
        })
        .invoke_handler(tauri::generate_handler![note_save, note_load, note_list])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
