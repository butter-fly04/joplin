// Phase 1 skeleton + Phase 2 data-layer commands.
// See TAURI_MIGRATION_PLAN.md. Phase 1 note_* commands remain for the
// standalone skeleton frontend; the full app (Phase 2 renderer) uses
// db_* / fs_* commands below.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod content_protocol;
mod db;
mod fs_ops;
mod perf;
mod shell;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppPaths {
    home_dir: String,
    app_data_dir: String,
    exe_path: String,
    argv: Vec<String>,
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

/// Paths/args the JS bridge needs synchronously at boot. The frontend
/// fetches this once (before importing app code) and caches the values,
/// mirroring how Electron exposes them via the remote bridge.
#[tauri::command]
fn app_paths(app: tauri::AppHandle) -> Result<AppPaths, String> {
    let home_dir = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_default();
    Ok(AppPaths {
        home_dir,
        app_data_dir: app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .into_owned(),
        exe_path: std::env::current_exe()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        argv: std::env::args().collect(),
    })
}

#[tauri::command]
fn open_external(url_or_path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url_or_path);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", "", &url_or_path]);
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url_or_path);
        c
    };
    cmd.spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn app_restart() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::Command::new(exe)
        .args(&args)
        .spawn()
        .map_err(|e| e.to_string())?;
    std::process::exit(0);
}

fn main() {
    // Before anything spawns WebKit helper processes.
    perf::apply_from_profile(&std::env::args().collect::<Vec<_>>());
    let mut builder = tauri::Builder::default();
    // Must be the first plugin. A second launch focuses the running window and
    // forwards its argv (deep links, Phase 4 item 7) to the renderer.
    let args: Vec<String> = std::env::args().collect();
    if shell::wants_single_instance(&args) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            shell::show_main_window(app);
            let _ = app.emit("second-instance", argv);
        }));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            // macOS delivers joplin:// URLs as events rather than argv. The
            // scheme is registered by the installer/bundle, not at runtime, so
            // a development build never steals the handler from an installed Joplin.
            use tauri_plugin_deep_link::DeepLinkExt;
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                let urls: Vec<String> = event.urls().iter().map(|u| u.to_string()).collect();
                let _ = handle.emit("open-url", urls);
            });
            Ok(())
        })
        .manage(shell::HotkeyState::default())
        .manage(shell::TrayState::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let tray = window.state::<shell::TrayState>();
                if window.label() == "main" && tray.close_to_tray.load(std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .manage(db::DbState(Mutex::new(None)))
        .manage(content_protocol::ContentAccess::default())
        // Headless CI has no visible WebView console; log page loads to
        // stdout so the smoke test can see whether the bundle loaded.
        .on_page_load(|_webview, payload| {
            eprintln!(
                "[tauri] page-load {:?} {}",
                payload.event(),
                payload.url()
            );
        })
        // Attachments / note viewer files / media. `joplin-plugin://` is
        // still to come (Phase 5).
        .register_uri_scheme_protocol("joplin-content", |ctx, request| {
            let access = ctx.app_handle().state::<content_protocol::ContentAccess>();
            let assets = ctx.app_handle().asset_resolver();
            content_protocol::handle_request(&access, &request, &|path: &str| {
                assets.get(path.to_string()).map(|a| (a.bytes, a.mime_type))
            })
        })
        .invoke_handler(tauri::generate_handler![
            note_save,
            note_load,
            note_list,
            app_paths,
            open_external,
            app_restart,
            shell::global_hotkey_set,
            shell::global_hotkey_clear,
            shell::tray_set,
            shell::tray_destroy,
            shell::app_exit,
            shell::notify_show,
            content_protocol::content_allow_dir,
            content_protocol::content_allow_file,
            content_protocol::content_remove_file,
            content_protocol::content_set_media_key,
            db::db_open,
            db::db_close,
            db::db_select_one,
            db::db_select_all,
            db::db_exec,
            db::db_exec_batch,
            fs_ops::fs_stat,
            fs_ops::fs_read_text,
            fs_ops::fs_read_base64,
            fs_ops::fs_write_text,
            fs_ops::fs_write_base64,
            fs_ops::fs_append_text,
            fs_ops::fs_append_base64,
            fs_ops::fs_copy,
            fs_ops::fs_mkdir_all,
            fs_ops::fs_unlink,
            fs_ops::fs_move,
            fs_ops::fs_exists,
            fs_ops::fs_remove_recursive,
            fs_ops::fs_read_dir,
            fs_ops::fs_set_timestamp,
            fs_ops::fs_md5,
            fs_ops::fs_read_chunk,
            fs_ops::fs_chmod,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
