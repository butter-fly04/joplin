// `joplin-content://` — serves attachments, the note viewer's local files and
// media to the WebView. Rust port of the content half of
// packages/app-desktop/utils/customProtocols/handleCustomProtocols.ts (same
// hosts, same allow-list model, same media-only restriction). The
// `joplin-plugin://` half arrives with Phase 5.
//
//   joplin-content://note-viewer/<abs path>      allow-listed files/dirs only
//   joplin-content://plugin-webview/<abs path>   allow-listed files/dirs only
//   joplin-content://file-media/<abs path>?access-key=<key>
//                                                any image/video/audio file,
//                                                but only with the media key
//
// The TS side (tauri-bridge.ts `appContent`) registers allowed paths through
// the `content_*` commands below.
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::http::{Request, Response};
use tauri::State;

#[derive(Default)]
struct AccessInner {
    dirs: Vec<PathBuf>,
    // Reference-counted, like the Electron handler: the same file can be
    // allowed by several note viewers at once.
    files: HashMap<PathBuf, u32>,
    media_key: Option<String>,
}

#[derive(Default)]
pub struct ContentAccess(Mutex<AccessInner>);

/// Lexically resolves `.` and `..` (like Node's `path.resolve` for an
/// absolute input). Returns None for relative paths so that nothing is ever
/// resolved against the app's working directory.
pub fn normalize_absolute(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    Some(out)
}

/// `Path::starts_with` compares whole components, so `/foo/bar2` is not
/// "within" `/foo/bar` (the same case resolvePathWithinDir.ts guards).
fn is_within(dir: &Path, path: &Path) -> bool {
    path.starts_with(dir)
}

fn percent_decode(input: &str) -> Option<String> {
    percent_encoding::percent_decode_str(input)
        .decode_utf8()
        .ok()
        .map(|s| s.into_owned())
}

fn query_param<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v)
}

pub fn mime_from_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jpe" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "tif" | "tiff" => "image/tiff",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "pdf" => "application/pdf",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "txt" | "md" => "text/plain",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        _ => "application/octet-stream",
    }
}

fn text_response(status: u16, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("content-type", "text/plain")
        .body(message.as_bytes().to_vec())
        .expect("valid response")
}

/// Parses `Range: bytes=a-b` / `bytes=a-` / `bytes=-n` against a file of
/// `size` bytes. Returns the inclusive (start, end) or None if unsatisfiable.
fn parse_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let spec = header.strip_prefix("bytes=")?;
    // Only a single range is supported (enough for <video>/<audio> seeking).
    let (start, end) = spec.split_once('-')?;
    if size == 0 {
        return None;
    }
    let (start, end) = if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        (size.saturating_sub(suffix), size - 1)
    } else {
        let start: u64 = start.parse().ok()?;
        let end: u64 = if end.is_empty() {
            size - 1
        } else {
            end.parse().ok()?
        };
        (start, end.min(size - 1))
    };
    if start > end || start >= size {
        None
    } else {
        Some((start, end))
    }
}

fn serve_file(path: &Path, range_header: Option<&str>, media_only: bool) -> Response<Vec<u8>> {
    let mime = mime_from_path(path);

    // Same extra check as the Electron handler: the media-only host must
    // never hand out text/html or other non-media content.
    if media_only && !(mime.starts_with("image/") || mime.starts_with("video/") || mime.starts_with("audio/")) {
        return text_response(
            403,
            &format!("Attempted to access non-media file, which is media-only. Content type was {}.", mime),
        );
    }

    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return text_response(404, "not found"),
        Err(e) => return text_response(500, &format!("Could not open file: {}", e)),
    };
    let size = match file.metadata() {
        Ok(m) if m.is_file() => m.len(),
        Ok(_) => return text_response(404, "not found"),
        Err(e) => return text_response(500, &format!("Could not stat file: {}", e)),
    };

    let mut builder = Response::builder()
        .header("content-type", mime)
        .header("accept-ranges", "bytes");
    if media_only {
        builder = builder.header("x-content-type-options", "nosniff");
    }

    let (status, start, len) = match range_header {
        None => (200, 0, size),
        Some(h) => match parse_range(h, size) {
            Some((s, e)) => {
                builder = builder.header("content-range", format!("bytes {}-{}/{}", s, e, size));
                (206, s, e - s + 1)
            }
            None => return text_response(416, "unsupported range"),
        },
    };

    let mut body = Vec::with_capacity(len as usize);
    if start > 0 && file.seek(SeekFrom::Start(start)).is_err() {
        return text_response(500, "seek failed");
    }
    if let Err(e) = file.take(len).read_to_end(&mut body) {
        return text_response(500, &format!("Could not read file: {}", e));
    }

    builder
        .status(status)
        .header("content-length", body.len().to_string())
        .body(body)
        .expect("valid response")
}

/// Virtual directory for the app's own static files (see
/// src/stubs/getAssetPath.ts). Served from the embedded frontend assets, so it
/// needs no allow-listing and can only ever return files shipped in the app.
pub const APP_ASSET_PREFIX: &str = "/__joplin_app__/";

/// Looks up an embedded asset by its path relative to the frontend root and
/// returns (bytes, mime type).
pub type AssetLookup<'a> = &'a dyn Fn(&str) -> Option<(Vec<u8>, String)>;

fn serve_app_asset(relative: &str, lookup: AssetLookup) -> Response<Vec<u8>> {
    if relative.split('/').any(|part| part == ".." || part == ".") {
        return text_response(400, "Invalid asset path");
    }
    match lookup(relative) {
        Some((bytes, mime)) => Response::builder()
            .status(200)
            .header("content-type", mime)
            .header("content-length", bytes.len().to_string())
            .body(bytes)
            .expect("valid response"),
        None => text_response(404, "not found"),
    }
}

pub fn handle_request(access: &ContentAccess, request: &Request<Vec<u8>>, assets: AssetLookup) -> Response<Vec<u8>> {
    let uri = request.uri();
    let host = uri.host().unwrap_or("");

    let Some(decoded) = percent_decode(uri.path()) else {
        return text_response(400, "Invalid URL (bad percent-encoding)");
    };
    // Callers build `joplin-content://note-viewer/${absPath}`, so absolute
    // paths arrive with a doubled slash (`note-viewer//home/...`), as in
    // Electron; the file URL parsing there tolerates it, so do the same.
    #[cfg(not(windows))]
    let decoded = format!("/{}", decoded.trim_start_matches('/'));

    if matches!(host, "note-viewer" | "plugin-webview") {
        if let Some(relative) = decoded.strip_prefix(APP_ASSET_PREFIX) {
            return serve_app_asset(relative, assets);
        }
    }

    // On Windows the path part looks like `/C:/Users/...`.
    #[cfg(windows)]
    let decoded = decoded.trim_start_matches('/').to_string();

    let Some(path) = normalize_absolute(Path::new(&decoded)) else {
        return text_response(400, "Invalid URL (not absolute)");
    };

    let inner = access.0.lock().unwrap();
    let (can_read, media_only) = match host {
        "note-viewer" | "plugin-webview" => (
            inner.files.contains_key(&path) || inner.dirs.iter().any(|d| is_within(d, &path)),
            false,
        ),
        "file-media" => {
            let Some(key) = inner.media_key.as_deref() else {
                return text_response(403, "Media access denied. This must be enabled with .setMediaAccessEnabled");
            };
            let supplied = uri.query().and_then(|q| query_param(q, "access-key"));
            if supplied != Some(key) {
                return text_response(
                    403,
                    "Invalid or missing media access key. An allow-listed ?access-key= parameter must be provided.",
                );
            }
            (true, true)
        }
        _ => return text_response(400, &format!("Invalid request URL ({})", uri)),
    };
    drop(inner);

    if !can_read {
        return text_response(403, &format!("Read access not granted for URL ({})", uri));
    }

    let range = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok());
    serve_file(&path, range, media_only)
}

fn resolve_for_access(path: &str) -> Result<PathBuf, String> {
    normalize_absolute(Path::new(path)).ok_or_else(|| format!("Path must be absolute: {}", path))
}

#[tauri::command]
pub fn content_allow_dir(access: State<ContentAccess>, path: String) -> Result<(), String> {
    let path = resolve_for_access(&path)?;
    access.0.lock().unwrap().dirs.push(path);
    Ok(())
}

#[tauri::command]
pub fn content_allow_file(access: State<ContentAccess>, path: String) -> Result<(), String> {
    let path = resolve_for_access(&path)?;
    *access.0.lock().unwrap().files.entry(path).or_insert(0) += 1;
    Ok(())
}

#[tauri::command]
pub fn content_remove_file(access: State<ContentAccess>, path: String) -> Result<(), String> {
    let path = resolve_for_access(&path)?;
    let mut inner = access.0.lock().unwrap();
    match inner.files.get(&path).copied() {
        Some(n) if n > 1 => {
            inner.files.insert(path, n - 1);
        }
        Some(_) => {
            inner.files.remove(&path);
        }
        None => {}
    }
    Ok(())
}

/// The key is generated in the renderer (getMediaAccessKey() is synchronous
/// there); None disables `file-media` access.
#[tauri::command]
pub fn content_set_media_key(access: State<ContentAccess>, key: Option<String>) {
    access.0.lock().unwrap().media_key = key;
}

// Test URLs embed absolute POSIX paths; Windows path/URL mapping gets its own
// tests when that platform is wired up.
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;

    fn no_assets(_: &str) -> Option<(Vec<u8>, String)> {
        None
    }

    fn request(uri: &str) -> Request<Vec<u8>> {
        Request::builder().uri(uri).body(Vec::new()).unwrap()
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("joplin-content-test-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn normalize_resolves_dots_and_rejects_relative() {
        assert_eq!(normalize_absolute(Path::new("/a/b/../c/./d")), Some(PathBuf::from("/a/c/d")));
        assert_eq!(normalize_absolute(Path::new("/../../etc")), Some(PathBuf::from("/etc")));
        assert_eq!(normalize_absolute(Path::new("a/b")), None);
    }

    #[test]
    fn within_is_component_wise() {
        assert!(is_within(Path::new("/foo/bar"), Path::new("/foo/bar/x.png")));
        assert!(is_within(Path::new("/foo/bar"), Path::new("/foo/bar")));
        assert!(!is_within(Path::new("/foo/bar"), Path::new("/foo/bar2/x.png")));
    }

    #[test]
    fn range_parsing() {
        assert_eq!(parse_range("bytes=0-9", 100), Some((0, 9)));
        assert_eq!(parse_range("bytes=90-", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=50-500", 100), Some((50, 99)));
        assert_eq!(parse_range("bytes=100-", 100), None);
        assert_eq!(parse_range("bytes=9-3", 100), None);
        assert_eq!(parse_range("items=0-1", 100), None);
    }

    #[test]
    fn note_viewer_requires_allow_listing() {
        let dir = temp_dir("allow");
        let file = dir.join("a b.png");
        fs::write(&file, b"PNGDATA").unwrap();
        let encoded = format!("joplin-content://note-viewer{}/a%20b.png", dir.display());

        let access = ContentAccess::default();
        assert_eq!(handle_request(&access, &request(&encoded), &no_assets).status(), 403);

        access.0.lock().unwrap().dirs.push(dir.clone());
        let ok = handle_request(&access, &request(&encoded), &no_assets);
        assert_eq!(ok.status(), 200);
        assert_eq!(ok.body(), b"PNGDATA");
        assert_eq!(ok.headers().get("content-type").unwrap(), "image/png");
    }

    #[test]
    fn single_file_allow_list_is_reference_counted() {
        let dir = temp_dir("refcount");
        let file = dir.join("doc.txt");
        fs::write(&file, b"hi").unwrap();
        let uri = format!("joplin-content://note-viewer{}", file.display());

        let access = ContentAccess::default();
        *access.0.lock().unwrap().files.entry(file.clone()).or_insert(0) += 2;
        assert_eq!(handle_request(&access, &request(&uri), &no_assets).status(), 200);
        // Same logic as content_remove_file, applied twice.
        for _ in 0..2 {
            let mut inner = access.0.lock().unwrap();
            let n = inner.files[&file];
            if n > 1 { inner.files.insert(file.clone(), n - 1); } else { inner.files.remove(&file); }
        }
        assert_eq!(handle_request(&access, &request(&uri), &no_assets).status(), 403);
    }

    #[test]
    fn traversal_cannot_escape_allowed_directory() {
        let base = temp_dir("traversal");
        let allowed = base.join("allowed");
        fs::create_dir_all(&allowed).unwrap();
        fs::write(base.join("secret.txt"), b"secret").unwrap();
        let access = ContentAccess::default();
        access.0.lock().unwrap().dirs.push(allowed.clone());

        let uri = format!("joplin-content://note-viewer{}/../secret.txt", allowed.display());
        assert_eq!(handle_request(&access, &request(&uri), &no_assets).status(), 403);
        let uri = format!("joplin-content://note-viewer{}/%2e%2e/secret.txt", allowed.display());
        assert_eq!(handle_request(&access, &request(&uri), &no_assets).status(), 403);
        // A sibling directory sharing the prefix is not "within".
        let sibling = base.join("allowed2");
        fs::create_dir_all(&sibling).unwrap();
        fs::write(sibling.join("x.png"), b"x").unwrap();
        let uri = format!("joplin-content://note-viewer{}/x.png", sibling.display());
        assert_eq!(handle_request(&access, &request(&uri), &no_assets).status(), 403);
    }

    #[test]
    fn file_media_needs_key_and_media_type() {
        let dir = temp_dir("media");
        fs::write(dir.join("a.png"), b"img").unwrap();
        fs::write(dir.join("a.html"), b"<script>").unwrap();
        let img = format!("joplin-content://file-media{}/a.png", dir.display());
        let html = format!("joplin-content://file-media{}/a.html", dir.display());

        let access = ContentAccess::default();
        assert_eq!(handle_request(&access, &request(&format!("{}?access-key=k", img)), &no_assets).status(), 403);

        access.0.lock().unwrap().media_key = Some("k".into());
        assert_eq!(handle_request(&access, &request(&img), &no_assets).status(), 403);
        assert_eq!(handle_request(&access, &request(&format!("{}?access-key=bad", img)), &no_assets).status(), 403);
        let ok = handle_request(&access, &request(&format!("{}?access-key=k", img)), &no_assets);
        assert_eq!(ok.status(), 200);
        assert_eq!(ok.headers().get("x-content-type-options").unwrap(), "nosniff");
        // Correct key, but not a media file.
        assert_eq!(handle_request(&access, &request(&format!("{}?access-key=k", html)), &no_assets).status(), 403);
    }

    #[test]
    fn range_requests_return_partial_content() {
        let dir = temp_dir("range");
        fs::write(dir.join("v.mp4"), b"0123456789").unwrap();
        let access = ContentAccess::default();
        access.0.lock().unwrap().dirs.push(dir.clone());
        let req = Request::builder()
            .uri(format!("joplin-content://note-viewer{}/v.mp4", dir.display()))
            .header("range", "bytes=2-5")
            .body(Vec::new())
            .unwrap();
        let res = handle_request(&access, &req, &no_assets);
        assert_eq!(res.status(), 206);
        assert_eq!(res.body(), b"2345");
        assert_eq!(res.headers().get("content-range").unwrap(), "bytes 2-5/10");
    }

    #[test]
    fn app_assets_are_served_from_the_embedded_lookup_without_allow_listing() {
        let access = ContentAccess::default();
        let lookup = |path: &str| (path == "gui/note-viewer/index.html").then(|| (b"<html>".to_vec(), "text/html".to_string()));
        let ok = handle_request(&access, &request("joplin-content://note-viewer/__joplin_app__/gui/note-viewer/index.html"), &lookup);
        assert_eq!(ok.status(), 200);
        assert_eq!(ok.body(), b"<html>");
        assert_eq!(ok.headers().get("content-type").unwrap(), "text/html");
        assert_eq!(handle_request(&access, &request("joplin-content://note-viewer/__joplin_app__/nope.js"), &lookup).status(), 404);
        assert_eq!(handle_request(&access, &request("joplin-content://note-viewer/__joplin_app__/../etc/passwd"), &lookup).status(), 400);
        assert_eq!(handle_request(&access, &request("joplin-content://note-viewer/__joplin_app__/a/%2e%2e/b"), &lookup).status(), 400);
        // The `${prefix}/${absolutePath}` URL form yields a doubled slash.
        let doubled = handle_request(&access, &request("joplin-content://note-viewer//__joplin_app__/gui/note-viewer/index.html"), &lookup);
        assert_eq!(doubled.status(), 200);
        // Not reachable through the media host.
        assert_eq!(handle_request(&access, &request("joplin-content://file-media/__joplin_app__/gui/note-viewer/index.html"), &lookup).status(), 403);
    }

    #[test]
    fn missing_file_and_unknown_host() {
        let dir = temp_dir("missing");
        let access = ContentAccess::default();
        access.0.lock().unwrap().dirs.push(dir.clone());
        let uri = format!("joplin-content://note-viewer{}/nope.png", dir.display());
        assert_eq!(handle_request(&access, &request(&uri), &no_assets).status(), 404);
        assert_eq!(handle_request(&access, &request("joplin-content://elsewhere/etc/passwd"), &no_assets).status(), 400);
    }
}
