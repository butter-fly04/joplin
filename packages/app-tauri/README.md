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
npx tauri build --no-bundle   # release binary with embedded frontend
./src-tauri/target/release/joplin-tauri-skeleton
```

> **Troubleshooting — "Could not connect to localhost: Connection refused"?**
> You ran a **debug** `cargo build`/`cargo run` binary. Debug builds load
> `devUrl` (`http://localhost:1420`) instead of the embedded frontend, and
> no dev server is running. Use a release build as above (what CI uploads),
> or serve `dist/` on port 1420 for debug runs. A proper `tauri dev`
> setup (Vite dev server via `beforeDevCommand`) arrives with Phase 2
> workspace integration.

On Linux you need Tauri's system deps first (e.g. Debian/Ubuntu:
`libwebkit2gtk-4.1-dev libgtk-3-dev libappindicator3-dev librsvg2-dev patchelf`).
CI (`.github/workflows/tauri-skeleton.yml`) builds the same thing on
Ubuntu/Windows/macOS and uploads the binaries as artifacts.
