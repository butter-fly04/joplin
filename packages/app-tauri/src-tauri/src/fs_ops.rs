// Filesystem commands backing TauriFsDriver (Phase 2).
// Mirrors FsDriverNode semantics (packages/lib/fs-driver-node.ts):
// stat returns null for ENOENT (handled in TS), unlink tolerates ENOENT,
// move/copy overwrite, mkdir is recursive, remove is rm -rf.
// tar/zip archive ops are intentionally not here yet (Phase 6).
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use md5::{Digest, Md5};
use serde::Serialize;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatJson {
    pub size: u64,
    pub mtime_ms: i64,
    pub birthtime_ms: i64,
    pub is_directory: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryJson {
    pub name: String,
    pub size: u64,
    pub mtime_ms: i64,
    pub birthtime_ms: i64,
    pub is_directory: bool,
}

fn to_ms(t: std::time::SystemTime) -> i64 {
    match t.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(e) => -(e.duration().as_millis() as i64),
    }
}

fn stat_json(path: &Path) -> Result<Option<StatJson>, String> {
    match std::fs::metadata(path) {
        Ok(m) => Ok(Some(StatJson {
            size: m.len(),
            mtime_ms: m.modified().map(to_ms).unwrap_or(0),
            birthtime_ms: m.created().map(to_ms).unwrap_or(0),
            is_directory: m.is_dir(),
        })),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn copy_recursive(source: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if source.is_dir() {
        std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
        for entry in std::fs::read_dir(source).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            copy_recursive(&entry.path(), &dest.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(source, dest).map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn remove_recursive(path: &Path) -> Result<(), String> {
    if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else if path.exists() {
        std::fs::remove_file(path)
    } else {
        return Ok(()); // rm -rf semantics: missing is fine
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_stat(path: String) -> Result<Option<StatJson>, String> {
    stat_json(Path::new(&path))
}

#[tauri::command]
pub fn fs_read_text(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|e| format!("invalid utf8 in {path}: {e}"))
}

#[tauri::command]
pub fn fs_read_base64(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(BASE64.encode(bytes))
}

#[tauri::command]
pub fn fs_write_text(path: String, content: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_write_base64(path: String, content_base64: String) -> Result<(), String> {
    let bytes = BASE64
        .decode(content_base64.as_bytes())
        .map_err(|e| e.to_string())?;
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_append_text(path: String, content: String) -> Result<(), String> {
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    file.write_all(content.as_bytes())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_append_base64(path: String, content_base64: String) -> Result<(), String> {
    let bytes = BASE64
        .decode(content_base64.as_bytes())
        .map_err(|e| e.to_string())?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_copy(source: String, dest: String) -> Result<(), String> {
    copy_recursive(Path::new(&source), Path::new(&dest))
}

#[tauri::command]
pub fn fs_mkdir_all(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    if !Path::new(&path).is_dir() {
        return Err(format!("Could not create directory: {path}"));
    }
    Ok(())
}

#[tauri::command]
pub fn fs_unlink(path: String) -> Result<(), String> {
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn fs_move(source: String, dest: String) -> Result<(), String> {
    let dest_path = PathBuf::from(&dest);
    if dest_path.exists() {
        remove_recursive(&dest_path)?;
    }
    match std::fs::rename(&source, &dest) {
        Ok(()) => Ok(()),
        Err(_) => {
            copy_recursive(Path::new(&source), &dest_path)?;
            remove_recursive(Path::new(&source))
        }
    }
}

#[tauri::command]
pub fn fs_exists(path: String) -> Result<bool, String> {
    Ok(Path::new(&path).exists())
}

#[tauri::command]
pub fn fs_remove_recursive(path: String) -> Result<(), String> {
    remove_recursive(Path::new(&path))
}

#[tauri::command]
pub fn fs_read_dir(path: String) -> Result<Vec<DirEntryJson>, String> {
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let meta = entry.metadata().map_err(|e| e.to_string())?;
        entries.push(DirEntryJson {
            name,
            size: meta.len(),
            mtime_ms: meta.modified().map(to_ms).unwrap_or(0),
            birthtime_ms: meta.created().map(to_ms).unwrap_or(0),
            is_directory: meta.is_dir(),
        });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

#[tauri::command]
pub fn fs_set_timestamp(path: String, mtime_ms: i64) -> Result<(), String> {
    let modified = std::time::UNIX_EPOCH + std::time::Duration::from_millis(mtime_ms.max(0) as u64);
    let times = std::fs::FileTimes::new().set_modified(modified);
    // `std::fs::set_times` is still unstable; `File::set_times` is stable
    // (1.75+). Windows needs write access to set times; on Unix a directory
    // can't be opened for writing, so fall back to a read-only handle.
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .or_else(|_| std::fs::File::open(&path))
        .map_err(|e| e.to_string())?;
    file.set_times(times).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_md5(path: String) -> Result<String, String> {
    let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let mut hasher = Md5::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

#[tauri::command]
pub fn fs_read_chunk(path: String, offset: u64, length: usize) -> Result<String, String> {
    let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length];
    let mut read_total = 0;
    while read_total < length {
        let n = file
            .read(&mut buf[read_total..])
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        read_total += n;
    }
    buf.truncate(read_total);
    Ok(BASE64.encode(buf))
}

#[tauri::command]
pub fn fs_chmod(path: String, mode: u32) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode))
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    {
        let _ = (path, mode); // chmod is a no-op off Unix, like fs-extra on Windows
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temp_dir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("joplin-tauri-fs-test-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn write_read_and_md5_roundtrip() {
        let dir = temp_dir();
        let file = dir.join("hello.txt");
        let p = file.to_string_lossy().into_owned();
        fs_write_text(p.clone(), "hello".to_string()).unwrap();
        assert_eq!(fs_read_text(p.clone()).unwrap(), "hello");
        assert_eq!(fs_md5(p.clone()).unwrap(), "5d41402abc4b2a76b9719d911017c592");
        let stat = fs_stat(p.clone()).unwrap().unwrap();
        assert_eq!(stat.size, 5);
        assert!(!stat.is_directory);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn base64_and_chunk_offsets() {
        let dir = temp_dir();
        let file = dir.join("data.bin");
        let p = file.to_string_lossy().into_owned();
        fs_write_base64(p.clone(), BASE64.encode(b"0123456789")).unwrap();
        assert_eq!(fs_read_base64(p.clone()).unwrap(), BASE64.encode(b"0123456789"));
        let first = fs_read_chunk(p.clone(), 0, 4).unwrap();
        assert_eq!(BASE64.decode(first).unwrap(), b"0123");
        let rest = fs_read_chunk(p.clone(), 4, 100).unwrap();
        assert_eq!(BASE64.decode(rest).unwrap(), b"456789");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_overwrites_and_remove_recursive_works() {
        let dir = temp_dir();
        let a = dir.join("a.md");
        let b = dir.join("b.md");
        std::fs::write(&a, "A").unwrap();
        std::fs::write(&b, "B").unwrap();
        fs_move(a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned()).unwrap();
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "A");
        assert!(!a.exists());
        fs_write_text(dir.join("sub/x.txt").to_string_lossy().into_owned(), "x".to_string()).unwrap();
        fs_remove_recursive(dir.to_string_lossy().into_owned()).unwrap();
        assert!(!dir.exists());
    }

    #[test]
    fn read_dir_lists_entries() {
        let dir = temp_dir();
        std::fs::write(dir.join("one.txt"), "1").unwrap();
        std::fs::create_dir(dir.join("sub")).unwrap();
        let entries = fs_read_dir(dir.to_string_lossy().into_owned()).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().any(|e| e.name == "sub" && e.is_directory));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
