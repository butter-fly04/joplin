// Desktop shell helpers (Phase 4): main-window focus/toggle and the global
// hotkey. Window-state persistence and single-instance come from plugins
// registered in main.rs.

use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[derive(Default)]
pub struct HotkeyState(pub Mutex<Option<Shortcut>>);

/// Joplin allows several instances only for different profiles, and tests and
/// CI pass an explicit `--profile`. The single-instance plugin is keyed on the
/// app identifier, not the profile, so it is only used for the default profile.
pub fn wants_single_instance(args: &[String]) -> bool {
    !args
        .iter()
        .any(|a| a == "--profile" || a.starts_with("--profile=") || a == "--env" || a.starts_with("--env="))
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = win.hide();
        } else {
            show_main_window(app);
        }
    }
}

fn clear(app: &AppHandle, state: &HotkeyState) {
    let mut current = state.0.lock().unwrap();
    if let Some(shortcut) = current.take() {
        if let Err(e) = app.global_shortcut().unregister(shortcut) {
            eprintln!("[tauri] failed to unregister global hotkey: {e}");
        }
    }
}

/// Registers `accelerator` (Electron syntax, e.g. "CommandOrControl+Alt+J") as the
/// show/hide hotkey, replacing the previous one. An empty string only clears.
#[tauri::command]
pub fn global_hotkey_set(
    app: AppHandle,
    state: State<'_, HotkeyState>,
    accelerator: String,
) -> Result<bool, String> {
    clear(&app, &state);
    if accelerator.trim().is_empty() {
        return Ok(true);
    }
    let shortcut: Shortcut = accelerator
        .parse()
        .map_err(|e| format!("Invalid accelerator \"{accelerator}\": {e}"))?;
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_main_window(app);
            }
        })
        .map_err(|e| e.to_string())?;
    *state.0.lock().unwrap() = Some(shortcut);
    Ok(true)
}

#[tauri::command]
pub fn global_hotkey_clear(app: AppHandle, state: State<'_, HotkeyState>) {
    clear(&app, &state);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn single_instance_only_for_default_profile() {
        assert!(wants_single_instance(&args(&["app"])));
        assert!(!wants_single_instance(&args(&["app", "--profile", "/tmp/p"])));
        assert!(!wants_single_instance(&args(&["app", "--profile=/tmp/p"])));
        assert!(!wants_single_instance(&args(&["app", "--env", "dev"])));
    }

    #[test]
    fn accelerators_parse() {
        assert!("CommandOrControl+Alt+J".parse::<Shortcut>().is_ok());
        assert!("Ctrl+Shift+F12".parse::<Shortcut>().is_ok());
        assert!("not a key".parse::<Shortcut>().is_err());
    }
}
