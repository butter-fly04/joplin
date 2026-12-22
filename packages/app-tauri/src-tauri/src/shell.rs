// Desktop shell helpers (Phase 4): main-window focus/toggle and the global
// hotkey. Window-state persistence and single-instance come from plugins
// registered in main.rs.

use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Tray icon plus the "close hides to tray" flag the window-close handler reads.
#[derive(Default)]
pub struct TrayState {
    tray: Mutex<Option<TrayIcon>>,
    pub close_to_tray: AtomicBool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayItem {
    label: String,
    #[serde(default)]
    separator: bool,
}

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

/// Creates (or replaces) the tray icon. Menu clicks come back to the renderer as a
/// `tray-menu-click` event carrying the item's index in `items`, so the click
/// handlers stay in JS next to the code that built the menu.
#[tauri::command]
pub fn tray_set(
    app: AppHandle,
    state: State<'_, TrayState>,
    items: Vec<TrayItem>,
    tooltip: String,
    dev: bool,
) -> Result<(), String> {
    let menu = Menu::new(&app).map_err(|e| e.to_string())?;
    for (index, item) in items.iter().enumerate() {
        if item.separator {
            let sep = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
            menu.append(&sep).map_err(|e| e.to_string())?;
        } else {
            let entry = MenuItem::with_id(&app, format!("tray-{index}"), &item.label, true, None::<&str>)
                .map_err(|e| e.to_string())?;
            menu.append(&entry).map_err(|e| e.to_string())?;
        }
    }

    let bytes: &[u8] = if dev {
        include_bytes!("../icons/tray-dev.png")
    } else {
        include_bytes!("../icons/tray.png")
    };
    let icon = Image::from_bytes(bytes).map_err(|e| e.to_string())?;

    let mut guard = state.tray.lock().unwrap();
    guard.take(); // dropping the old handle removes the old icon
    let tray = TrayIconBuilder::new()
        .icon(icon)
        .tooltip(tooltip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            if let Some(index) = event.id().as_ref().strip_prefix("tray-") {
                if let Ok(index) = index.parse::<usize>() {
                    let _ = app.emit("tray-menu-click", index);
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        })
        .build(&app)
        .map_err(|e| e.to_string())?;
    *guard = Some(tray);
    state.close_to_tray.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub fn tray_destroy(state: State<'_, TrayState>) {
    state.tray.lock().unwrap().take();
    state.close_to_tray.store(false, Ordering::SeqCst);
}

/// Real quit (the window close button only hides while the tray is shown).
#[tauri::command]
pub fn app_exit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn notify_show(app: AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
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
