//! Memory/performance tuning applied before WebKit starts.
//!
//! WebKit's helper processes inherit this process's environment, so the
//! switches must be set at the very top of `main()`, before the WebView
//! exists. The values come from the profile's `settings.json` (written by the
//! "Memory & performance" settings section), so changing them needs a restart.

use std::path::PathBuf;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Accel {
    Auto,
    On,
    Off,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Jit {
    Full,
    Balanced,
    Off,
}

#[derive(Debug, PartialEq, Eq)]
pub struct PerfConfig {
    pub accel: Accel,
    pub jit: Jit,
    pub malloc_tuning: bool,
}

impl Default for PerfConfig {
    fn default() -> Self {
        PerfConfig { accel: Accel::Auto, jit: Jit::Balanced, malloc_tuning: true }
    }
}

fn flag_value(args: &[String], name: &str) -> Option<String> {
    let prefix = format!("{}=", name);
    let mut i = 0;
    while i < args.len() {
        if args[i] == name {
            return args.get(i + 1).cloned();
        }
        if let Some(v) = args[i].strip_prefix(&prefix) {
            return Some(v.to_string());
        }
        i += 1;
    }
    None
}

/// Mirrors the default-profile logic in `src/renderer.ts`.
pub fn profile_dir(args: &[String], home: &str) -> PathBuf {
    if let Some(p) = flag_value(args, "--profile") {
        return PathBuf::from(p);
    }
    let dev = flag_value(args, "--env").as_deref() == Some("dev");
    let alt = flag_value(args, "--alt-instance-id");
    let mut name = format!("joplin{}-tauri-desktop", if dev { "dev" } else { "" });
    if let Some(a) = alt {
        name.push('-');
        name.push_str(&a);
    }
    PathBuf::from(home).join(".config").join(name)
}

pub fn parse_config(json: &str) -> PerfConfig {
    let mut cfg = PerfConfig::default();
    let v: serde_json::Value = match serde_json::from_str(json) {
        Ok(v) => v,
        Err(_) => return cfg,
    };
    if let Some(s) = v.get("perf.hardwareAcceleration").and_then(|x| x.as_str()) {
        cfg.accel = match s {
            "on" => Accel::On,
            "off" => Accel::Off,
            _ => Accel::Auto,
        };
    }
    if let Some(s) = v.get("perf.jsJit").and_then(|x| x.as_str()) {
        cfg.jit = match s {
            "full" => Jit::Full,
            "off" => Jit::Off,
            _ => Jit::Balanced,
        };
    }
    if let Some(b) = v.get("perf.mallocTuning").and_then(|x| x.as_bool()) {
        cfg.malloc_tuning = b;
    } else if let Some(n) = v.get("perf.mallocTuning").and_then(|x| x.as_i64()) {
        cfg.malloc_tuning = n != 0;
    }
    cfg
}

/// Environment variables to set, as (name, value) pairs. Pure so it can be tested.
pub fn env_for(cfg: &PerfConfig, linux: bool) -> Vec<(&'static str, &'static str)> {
    let mut out = vec![];
    if linux {
        let accel_off = match cfg.accel {
            Accel::Off => true,
            Accel::On => false,
            Accel::Auto => true,
        };
        if accel_off {
            out.push(("WEBKIT_DISABLE_COMPOSITING_MODE", "1"));
            out.push(("WEBKIT_DISABLE_DMABUF_RENDERER", "1"));
        }
        if cfg.malloc_tuning {
            out.push(("MALLOC_ARENA_MAX", "2"));
            out.push(("MALLOC_TRIM_THRESHOLD_", "131072"));
            out.push(("MALLOC_MMAP_THRESHOLD_", "131072"));
        }
    }
    match cfg.jit {
        Jit::Full => {}
        Jit::Balanced => {
            out.push(("JSC_useDFGJIT", "false"));
            out.push(("JSC_useFTLJIT", "false"));
        }
        Jit::Off => out.push(("JSC_useJIT", "false")),
    }
    out
}

/// Call first thing in `main()`. Never overrides a variable the user already set.
pub fn apply_from_profile(args: &[String]) {
    let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).unwrap_or_default();
    let path = profile_dir(args, &home).join("settings.json");
    let cfg = match std::fs::read_to_string(&path) {
        Ok(s) => parse_config(&s),
        Err(_) => PerfConfig::default(),
    };
    for (k, v) in env_for(&cfg, cfg!(target_os = "linux")) {
        if std::env::var_os(k).is_none() {
            std::env::set_var(k, v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn profile_paths() {
        assert_eq!(profile_dir(&a(&["x"]), "/h"), PathBuf::from("/h/.config/joplin-tauri-desktop"));
        assert_eq!(
            profile_dir(&a(&["x", "--env", "dev", "--alt-instance-id", "2"]), "/h"),
            PathBuf::from("/h/.config/joplindev-tauri-desktop-2")
        );
        assert_eq!(profile_dir(&a(&["x", "--profile=/p"]), "/h"), PathBuf::from("/p"));
    }

    #[test]
    fn config_parsing_and_env() {
        let d = parse_config("{}");
        assert_eq!(d, PerfConfig::default());
        let c = parse_config(r#"{"perf.hardwareAcceleration":"on","perf.jsJit":"off","perf.mallocTuning":0}"#);
        assert_eq!(c.accel, Accel::On);
        assert_eq!(c.jit, Jit::Off);
        assert!(!c.malloc_tuning);
        let env = env_for(&c, true);
        assert_eq!(env, vec![("JSC_useJIT", "false")]);
        let env = env_for(&PerfConfig::default(), true);
        assert!(env.contains(&("WEBKIT_DISABLE_COMPOSITING_MODE", "1")));
        assert!(env.contains(&("JSC_useFTLJIT", "false")));
        assert!(!env_for(&PerfConfig::default(), false).iter().any(|(k, _)| k.starts_with("MALLOC")));
    }

    #[test]
    fn bad_json_gives_defaults() {
        assert_eq!(parse_config("not json"), PerfConfig::default());
    }
}
