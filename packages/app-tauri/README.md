# @joplin/app-tauri (work in progress)

Tauri 2 port of Joplin Desktop. Canonical plan:
[`../../TAURI_MIGRATION_PLAN.md`](../../TAURI_MIGRATION_PLAN.md).

Status: **Phase 1 walking skeleton** — one window, note list, CodeMirror 6
markdown editor, notes persisted as JSON files under the OS app-data dir
via Rust commands (`note_save`/`note_load`/`note_list` in
`src-tauri/src/main.rs`). No `@joplin/lib`, sync, settings, or plugins yet.

## Build / run

The skeleton intentionally does **not** use the root Yarn workspace yet;
it installs its own small dependency set (CodeMirror + Tauri API +
esbuild) so it can build standalone — including in CI on the fork,
where all heavy installs happen.

```sh
cd packages/app-tauri
npm install
npm run build:frontend   # esbuild -> dist/
cargo build --release --manifest-path src-tauri/Cargo.toml
./src-tauri/target/release/joplin-tauri-skeleton
```

> **Troubleshooting — "Could not connect to localhost: Connection refused"?**
> You ran a **debug** `cargo build`/`cargo run` binary. Debug builds try
> to load a dev server instead of the embedded frontend. Use a release
> build as above (what CI uploads). No `devUrl` is configured yet; a
> proper `tauri dev` setup (dev server via `beforeDevCommand`) arrives
> with Phase 2 workspace integration.

On Linux you need Tauri's system deps first (e.g. Debian/Ubuntu:
`libwebkit2gtk-4.1-dev libgtk-3-dev libappindicator3-dev librsvg2-dev patchelf`).
CI (`.github/workflows/tauri-skeleton.yml`) builds the same thing on
Ubuntu/Windows/macOS and uploads the binaries as artifacts.

## Profile directory

By default the Tauri build uses its own profile, `~/.config/joplin-tauri-desktop`,
and never touches the Electron profile. This lib migrates the database to its
schema version on open, and an older Electron release then refuses that profile
("Unknown profile version"). To try a real profile, **back it up first** and pass
it explicitly: `joplin-tauri-skeleton --profile ~/.config/joplin-desktop`.

## Shell features (Phase 4)

- **Tray:** with "Show tray icon" on, the window's close button hides to the tray; Quit (Ctrl+Q or the tray menu) exits. Needs `libayatana-appindicator3` on Linux.
- **Notifications:** reminders use native desktop notifications (`tauri-plugin-notification`).
- **`joplin://` links:** handled at launch, via a second launch (default profile only) and, on macOS, via the OS. The scheme is registered by the installer/bundle, never at runtime, so a dev build does not take over an installed Joplin.
- **Single instance:** only for the default profile; `--profile` / `--env` launches are independent.

## Memory & performance (Phase 8)

Settings > "Memory & performance" (stored in the profile's `settings.json`, applied at the next start; read by `src-tauri/src/perf.rs` before WebKit launches):

- `perf.hardwareAcceleration` (`auto`/`on`/`off`): on Linux `auto` disables WebKit GPU compositing (about -200 MB).
- `perf.jsJit` (`full`/`balanced`/`off`): limits JavaScriptCore's optimising JIT tiers (-20 / -45 MB).
- `perf.mallocTuning` (bool): glibc allocator tuning on Linux (about -30 MB).

The renderer bundle is minified (33 -> 12 MB) and non-English locales and welcome-note assets load lazily.
`JOPLIN_TAURI_ANALYZE=1 npm run build:renderer && node scripts/bundle-report.mjs` prints bundle sizes by package;
`JOPLIN_TAURI_DEV=1` gives an unminified build with source maps.
