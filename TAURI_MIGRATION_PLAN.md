# Joplin Desktop: Electron → Tauri Migration Plan

Status: Draft for implementation
Base: `laurent22/joplin` `dev` @ `65a63e9` (sparse checkout, 2026-12-20)
Fork / working remote: `butter-fly04/joplin`, branch `docs/tauri-migration-plan`
Constraint: limited bandwidth locally (≤250 MB). All installs/builds run on
GitHub Actions; locally we only edit text files and push small commits.
Do **not** run `yarn install`, `cargo fetch`, or expand the sparse checkout
without re-checking the budget.

> Note on scope vs. the original "Node sidecar first" idea: after inspecting
> the code, the driver interfaces turned out to be tiny (`DatabaseDriver` is
> 5 methods, `FsDriverBase` ~22), and `@joplin/lib` already runs shimmed on
> mobile/CLI/web. So the recommended path is **Rust-backed shim drivers from
> Phase 2, no Node sidecar**. The sidecar remains documented fallback D1.

---

## 1. Goal and success criteria

Port Joplin Desktop from Electron to Tauri 2 (Rust shell + OS WebView:
WebView2 / WKWebView / WebKitGTK) so that:

1. Idle memory drops substantially vs. the Electron baseline measured in
   Phase 0 (target: ≤40% of baseline PSS on each OS; see §9 protocol).
2. UI, editing features, sync/E2EE behavior, profile format, and plugin
   API surface are unchanged for users.
3. An existing Electron-created profile (`database.sqlite`, `resources/`,
   `settings.json` — locations from `packages/lib/determineBaseAppDirs.ts`)
   opens in the Tauri build, and vice versa, with no data loss.

Non-goals:

- No lib rewrite in Rust/Go. `@joplin/lib` stays TypeScript.
- No UI redesign. No native-widget (Qt/GTK/Flutter) rewrite — that path was
  rejected because CodeMirror 6 and TinyMCE/ProseMirror have no native
  equivalents with feature parity, and it would rewrite the whole app.
- No mobile/server changes.

## 2. Current architecture (verified facts the plan builds on)

| Fact | Evidence |
|---|---|
| Electron main creates one `Bridge` object, exposed to the renderer as global `joplinBridge` via `@electron/remote` | `packages/app-desktop/main.ts:89`, `services/bridge.ts:5` |
| Renderer runs with `nodeIntegration: true`, `contextIsolation: false`; plugin windows are the exception (no Node) | `ElectronAppWrapper.ts:269`, `services/plugins/PluginRunner.ts:122` |
| Renderer bundle is esbuild `platform: node`, `target: node20`, with `sqlite3`, `onnxruntime-node`, `electron`, `@electron/remote/*` external | `tools/bundleJs.ts:25`, `:36` |
| All app/lib/Redux code runs **in the renderer**; main process is windows/tray/dialogs/clipboard/keychain/secure-storage | `main-html.ts` (bootstrap), `bridge.ts` (native APIs: dialogs, `clipboardApi`, `safeStorage`, `globalShortcut`, `openExternal` allowlist, `nativeTheme`, screeen/menu) |
| Shim wiring point for the renderer | `main-html.ts:120` → `utils/shimInitHtml.ts` → `packages/lib/shim-init-node.ts` (`electronBridge`, `nodeSqlite`, `sqliteVec`, `onnxRuntime`, `keytar`, `pdfJs`, `restartApp`) |
| DB driver seam is tiny: `open/deleteDatabase/selectOne/selectAll/exec` | `packages/lib/database-driver.ts`, impl `database-driver-node.ts` |
| FS seam is `FsDriverBase` (~22 ops: readFile/writeFile/stat/copy/move/mkdir/remove/readDirStats/md5File/setTimestamp/…) | `packages/lib/fs-driver-base.ts`, impl `fs-driver-node.ts`; wired at `main-html.ts:56` |
| Custom protocols `joplin-content://` (attachments, viewer; fetch/secure/stream/cors) and `joplin-plugin://` (plugin JS), CSP in `index.html` | `utils/customProtocols/{constants,registerCustomProtocols,handleCustomProtocols}.ts` (+ existing tests), `index.html:6` |
| Editors are web tech: CodeMirror 6 editor package, TinyMCE rich text, ProseMirror in `@joplin/editor`, plus plain/whiteboard editors | `packages/editor/{CodeMirror,ProseMirror}`, `gui/NoteEditor/NoteBody/{CodeMirror,TinyMCE,PlainEditor,WhiteboardEditor}` |
| Shortcuts: JS-side `KeymapService` in lib loads `keymap-desktop.json`; Electron `Menu` accelerators in `app.ts`/`gui/MenuBar.tsx`; global hotkey via bridge | `packages/lib/services/KeymapService.ts`, `app.ts:546`, `bridge.ts:218`, `gui/KeymapConfig/utils/useKeymap.ts` |
| Commands registry (28 commands) is UI-side and framework-agnostic | `packages/app-desktop/commands/*.ts` |
| Clipper HTTP server lives in lib (Node http) | `packages/lib/ClipperServer.ts` |
| Native Node deps to replace/defer: `sqlite3`, `sqlite-vec`, `keytar`, `sharp` (via lib), `onnxruntime-node`; `pdfjs-dist` and `tesseract.js` are WASM/JS and carry over | `packages/app-desktop/package.json`, `main-html.ts:94` (pdf worker), `:32` |
| Tests: Jest (lib + app-desktop), Playwright UI tests (`integration-tests/`) | `playwright.config.ts`, package.json scripts |

Implication: the port is mostly **re-implementing the `Bridge` + shim
drivers for Tauri**, not rewriting the app. The esbuild `platform: node`
assumption (Node `require` inside the renderer) is the single biggest
change: under Tauri there is no Node in the WebView, so every `require('fs')`/
`require('sqlite3')`/undici path must go through the new drivers/Rust
commands. `shim-init-node.ts` is heavily Node-based (undici fetch + proxy
agents, `timers`, `dgram`, streams) — expect a `shim-init-tauri.ts`.

## 3. Target architecture

```
┌────────────────────────────── Tauri app ──────────────────────────────┐
│ Rust shell (src-tauri)                                                │
│  window(s) · tray · menus · updater · deep-link · single-instance     │
│  commands: fs ops · sqlite (rusqlite) · keyring · clipper server      │
│  protocols: joplin-content:// · joplin-plugin:// (port handlers)      │
├───────────────────────────────────────────────────────────────────────┤
│ WebView (unchanged frontend)                                          │
│  React UI · Redux · @joplin/lib (models/services) · CM6/TinyMCE/PM    │
│  TauriFsDriver / TauriDatabaseDriver / tauriBridge (TS)               │
│    └─ invoke() ──► Rust commands above                               │
└───────────────────────────────────────────────────────────────────────┘
```

- New package `packages/app-tauri/` (sibling of `app-desktop`) so the
  Electron build keeps working during migration; delete Electron only at
  the end (Phase 7). Reuse `gui/`, `commands/`, `services/` by importing
  from `app-desktop` where framework-agnostic, extracting as needed.
- `src-tauri/` inside `packages/app-tauri/` (crate name `joplin-tauri`).
- Frontend build: keep esbuild (see `tools/bundleJs.ts`) but add a
  `platform: 'browser'` variant; `frontendDist` points at its output.
- IPC rule: one batched command per logical operation where possible
  (e.g. `db_exec_batch`, `fs_write_files`) — per-query IPC during sync/
  indexing is the main perf risk (R3).

Decision D1 (gate at end of Phase 2): drivers in Rust (default) vs. Node
sidecar hosting the current drivers verbatim. Revisit only if Phase 2
measurements (§9) show driver IPC is a bottleneck that batching can't fix.

## 4. Phase 0 — Baseline and spikes (before any port code)

Branch: `spike/phase-0-baseline` · CI: `.github/workflows/tauri-baseline.yml` (new, fork-only initially)

1. Pin base commit; record Electron baseline on CI runners + one local
   manual run: idle PSS (sum of all child processes), cold-start time to
   interactive, installer size. Protocol in §9. Store numbers in this
   file's results table (§11) — every later phase is judged against them.
2. Golden profile fixture: create a profile with stock Electron
   (notebooks, notes in MD + rich text, attachment, tag, E2EE off/on),
   commit a *small* scripted generator (not the profile itself) to
   `packages/app-tauri/test-fixtures/`; GitHub Actions regenerates it.
3. Spike A (webview viability): throwaway Tauri window rendering the
   stock `index.html` bundle unmodified — expect backend calls to fail;
   the question is only "does CM6 + TinyMCE mount and accept typing" on
   WebView2/WKWebView/WebKitGTK. Record failures (IME, spellcheck,
   clipboard paste) in the risk register.
4. Spike B (memory floor): empty Tauri+React hello-world idle PSS per OS.
5. Set up fork CI matrix skeleton (Ubuntu/Windows/macOS): yarn cache,
   cargo cache, `tauri build --debug` smoke. Linux needs WebKitGTK dev
   libs on the runner — note exact apt packages here once proven.

Exit gate: baseline numbers recorded; Spike A/B results written up;
decision D2 (system WebKitGTK vs bundled) drafted with evidence.

## 5. Phase 1 — Bare-bone walking skeleton: window + one note

Branch: `phase-1-skeleton` · Goal: launch → window → type a note → quit →
relaunch → note still there. Nothing else works yet, on purpose.

1. Scaffold `packages/app-tauri/`:
   - `src-tauri/` (Tauri 2): `tauri.conf.json` (one window 1280×800,
     `devUrl` = existing frontend dev output), capabilities file with
     least-privilege permissions (fs scoped to app-data dir only), CSP
     mirroring `index.html` but with Tauri asset origin.
   - `src-tauri/src/main.rs`: window setup, `app_data_dir/notes/`, two
     commands only — `note_save(id, title, body)` and `note_load(id)`,
     implemented with `tauri-plugin-fs` (throwaway persistence, clearly
     marked `// Phase 1 only — replaced by Phase 2 drivers`).
   - Frontend entry `skeleton.tsx` (standalone, **not** `app.ts`):
     title `<input>` + mount `@joplin/editor` CodeMirror editor directly
     with minimal props; debounce-save via the two commands; load on
     start. No Redux, no lib models, no sidebar/settings/sync.

Implementation notes (deviations, recorded 2026-12-20 on
`phase-1-skeleton`): persistence is implemented with scoped Rust
`std::fs` commands (`note_save`/`note_load`/`note_list`, id-validated,
app-data `notes/` only) instead of `tauri-plugin-fs` — fewer blind
config risks, same throwaway status. The editor is CodeMirror 6 from
the standalone `@codemirror/*` packages (pinned to the versions in
`packages/editor/package.json`), not yet `@joplin/editor`, and the
skeleton installs its own npm deps because joining the root Yarn
workspace from CI proved fragile (npm runs the root `husky && gulp build`
postinstall). Proper workspace integration is deferred to Phase 2.
App icons are Joplin's own (`Assets/LinuxIcons/256x256.png` →
`icons/icon.png`, `Assets/ImageSources/Joplin.ico` → `icons/icon.ico`)
since tauri-build requires both even for a debug `cargo build`.
2. Build wiring: `bundleJs` browser variant emitting `build/` static
   assets (html/css/js) that Tauri serves; `yarn workspace @joplin/app-tauri start`
   runs Tauri dev. Fallback if esbuild browser bundle fights Node-isms:
   Vite is acceptable *for the skeleton only* — decide in Spike A, record
   choice; do not silently diverge from the long-term build.
3. Custom protocol stub: register `joplin-content://` in Rust returning
   404 — proves protocol registration works before Phase 3 needs it.
4. Manual test script (docs in PR): type → restart → content intact;
   window resizes; no console errors on typing/IME (test CJK input on
   macOS/Windows if available).

Exit gate: skeleton runs on all 3 OSes in CI (`tauri build` green),
manual persistence test passes, idle PSS recorded vs. §11 budget.
Explicitly out of scope: notebooks list, rich text editor, search,
settings, shortcuts beyond native text editing.

## 6. Phase 2 — Real data layer (lib boots in the WebView)

Branch: `phase-2-data-layer` · This is the largest phase; land in slices.

1. `tauriBridge` (TS, `packages/app-tauri/bridge.ts`): implement the
   subset of the `Bridge` surface actually called during boot + CRUD,
   identified by grepping `bridge()` call sites. Order: `appId/appName/
   rootProfileDir/env/processArgv/buildDir` → dialogs → `clipboardApi` →
   `safeStorage` → `openExternal/openItem/showItemInFolder` (keep the
   protocol allowlist + unknown-extension confirm from `bridge.ts`) →
   `nativeTheme` events → menu/context-menu stubs returning no-ops.
   Each method = one Rust command or plugin call; keep the TS interface
   identical to Electron's `Bridge` so call sites don't change.
2. `TauriDatabaseDriver implements DatabaseDriver` (5 methods) backed by
   Rust `rusqlite` commands: `db_open(path)`, `db_query(sql, params,
   one|all)`, `db_exec(sql, params)`, `db_exec_batch(Vec<...>)` for
   transactions/indexing, `db_delete`. Same `database.sqlite` file and
   schema/migrations as Electron (`packages/lib/models`, `database.ts`
   untouched). FTS5 must be enabled in the rusqlite build.
3. `TauriFsDriver extends FsDriverBase`: Rust commands for the ~22 ops
   (scoped FS plugin + custom commands where sync semantics needed),
   plus a `notify` watcher command for external-edit detection
   (replaces chokidar usage). `md5File` via Rust hashing.
4. `shim-init-tauri.ts`: mirror `shim-init-node.ts` but browser-safe —
   `fetch` = WebView fetch for UI paths; sync-path fetch via Rust
   `reqwest` command if Spike/Phase-6 testing shows WebView fetch gaps
   (streaming uploads, proxy agents). `keytar` → Rust `keyring` crate
   command; `sharp` → defer (image resize becomes no-op/error until
   Phase 3); `onnxRuntime`/`sqliteVec` → `null` (lib already degrades
   gracefully — see `shim.ts` comments); pdf.js worker served over
   `joplin-content://`.
5. Boot: `main-html.ts` equivalent (`renderer.ts`) calling existing
   `app().start()` + `gui/Root` unchanged, minus Electron-only imports.
   Fix esbuild browser bundle errors iteratively (Node builtins leaked
   via lib imports are the expected breakage — route each through shim).
6. Profile compatibility: open the Phase 0 golden profile; backup-copy
   `database.sqlite` before first Tauri open; verify Electron can reopen
   it after Tauri edits (round-trip test in CI).
7. Features unlocked by this phase: notebooks/notes/tags CRUD (existing
   Redux + models), note list, MD editor in-app, search (FTS), settings
   persistence, attachments stored/served (read path).

Exit gate: golden-profile round-trip green in CI; create/edit/delete
notebook+note+tag manually on each OS; jest suites for lib unchanged
and green; save-latency spot check (§9) recorded. Known-broken list
(shortcuts/menus/tray/plugins/rich-text quirks) written into §11.

Implementation status — slice A (2026-12-20, branch
`phase-2-data-layer`): Rust `db_*`/`fs_*` commands with unit tests;
`TauriDatabaseDriver`/`TauriFsDriver` in `@joplin/lib` (invoke-injected,
Jest-tested) behind the existing interfaces; driver-selection seam via
`shim.databaseDriver_` (Electron/Node path unchanged); `shim-init-tauri`
(browser-safe subset of `shim-init-node`); `services/bridge.ts` Tauri
detection (Electron path unchanged); full `TauriBridge` (dialogs are
alert/confirm placeholders, global shortcuts/multi-window/clipper are
warned no-op stubs for Phase 4); `electron`/`@electron/remote`/Node
builtin stubs for the browser bundle; `renderer.ts` entry mirroring
`main-html.ts` bootstrap and reusing the Electron profile directory
(`~/.config/joplin-desktop`). CI gates: `cargo test`, lib Jest +
`yarn tsc`, browser bundle compile, release app builds (3 OSes).

Known-broken / deferred after slice A (to burn down in 2b/Phases 3-6):
file dialogs (attach/import/export pickers), Clipper server (http stub),
tar/zip archive ops (throw), PDF preview + OCR/pdf tools, `sharp` image
pipeline (attach-resize), sqlite-vec/ONNX embeddings (absent by design),
context menus + spellcheck menus, multi-window/alt-instance, tray,
global hotkeys, custom-protocol file serving (`joplin-content://` still
404 stub — attachments read path blocked), Windows path separators in
the `path` stub, sync-target fetch parity (browser fetch + agents),
`appendFileSync` best-effort queue (ENEX importer ordering).

## 7. Phase 3 — Editors and rendering parity

Branch: `phase-3-editors`

1. CodeMirror 6 markdown editor: full settings wiring (spellcheck,
   lint, vim keymap via `@replit/codemirror-vim`, link/footnote
   decorations), external editor (`startExternalEditing` command →
   open file + watch), Ace/legacy `PlainEditor` decision (port or drop
   with release note).
2. Rich text: TinyMCE (`gui/NoteEditor/NoteBody/TinyMCE`) and/or
   ProseMirror (`@joplin/editor/ProseMirror`) — **one** of them is the
   shipping path; do Spike A follow-up to pick, record as D4. Includes:
   iframe `isSecureOrigin` handling for `joplin-content://` (cf. the
   Sentry `IPCMode.Classic` workaround comment in `bridge.ts`), image
   paste/drop → resource creation, tables, HTML↔MD conversion via
   existing `@joplin/turndown`/renderer.
3. Preview/rendering: `@joplin/renderer` (markdown-it, KaTeX, Mermaid)
   in viewer; PDF viewer with pdf.js worker over custom protocol;
   whiteboard editor — port or explicitly defer with feature flag.
4. Attachments protocol: port `handleCustomProtocols.ts` handlers to
   Rust (`joplin-content://` file serving with the same path-traversal
   protections; `joplin-plugin://` in Phase 5), reusing the existing
   TS handler tests as Rust/TS contract tests.
5. Image pipeline: replace `sharp` with Rust `image` crate commands
   (resize-on-attach, thumbnails) or keep deferred-error behavior —
   decide by parity test list, not by preference.
6. Spellcheck: per-OS reality — WebView2 (native), WKWebView (native),
   WebKitGTK (limited). Implement via existing `SpellCheckerService`
   context-menu items where available; document gaps per OS.

Exit gate: editor parity checklist (§10) signed off per OS; attachment
handle tests pass against Rust handler; opening a note with image/
PDF/table/math renders identically to Electron (screenshot diffs in PR).

## 8. Phase 4 — Desktop shell extras (shortcuts first)

Branch: `phase-4-shell` (sub-branches per item; order is the priority)

1. **Keyboard shortcuts & menus.** `KeymapService` (lib) is JS-side and
   loads `keymap-desktop.json` unchanged — verify. Replace Electron
   `Menu.buildFromTemplate` accelerators (`app.ts:245`, `gui/MenuBar.tsx`)
   with Tauri menus whose items dispatch the same named commands
   (`packages/app-desktop/commands/*`); editor-internal keymaps
   (CM6/PM) untouched. Handle Cmd↔Ctrl platform mapping using existing
   `normalizeAccelerator`/`KeymapService_keysRegExp` logic. Global
   hotkey (`bridge.ts updateGlobalHotkey`) → `tauri-plugin-global-shortcut`
   (note Linux/Wayland portal limitations, R5).
2. **Context menus.** Replace `electron-context-menu` service with a
   JS context-menu component (editor + note list + spellcheck items
   from `SpellCheckerService`), matching `useContextMenu` placements.
3. **Windows.** Window-state persistence (`tauri-plugin-window-state`),
   zoom shortcuts, secondary windows (plugin/note windows —
   `ElectronAppWrapper` window registry), show/hide-on-close semantics
   (tray mode: close hides instead of quitting, cf.
   `ElectronAppWrapper.ts:439`).
4. **Single instance & cross-instance IPC.** `tauri-plugin-single-instance`:
   second launch focuses/raises first instance and forwards args —
   replaces ElectronAppWrapper's IPC server (alt-instance launch,
   restart-via-main-instance flows in `bridge.ts restart()`).
5. **Tray & notifications.** `tauri-plugin-notification` + tray icon
   (`createTray` port), tooltip, click-to-toggle.
6. **Dialogs/clipboard/misc bridge completion.** Remaining `Bridge`
   methods: save/open dialogs (plugin-dialog), message boxes,
   `showItemInFolder`, `openExternal` allowlist, global-shortcut
   registration errors surfaced to UI as before.
7. **Deep links.** `joplin://` scheme + x-callback-url (`main.ts:76`,
   `lib/callbackUrlUtils`) via `tauri-plugin-deep-link`; initial-callback
   URL from argv handled identically.
8. **Web Clipper server.** Port `ClipperServer` (Node http in lib) to a
   Rust `axum`/`tiny_http` command set behind the same lib interface, or
   — decision D5 — keep a minimal Node sidecar *only* for this +
   embeddings if porting proves costly. Default port range/UX unchanged;
   clipper extension compat tested end-to-end in CI where possible.
9. **Updates & crash reporting.** `tauri-plugin-updater` (signed
   endpoints) replacing `electron-updater` (`checkForUpdates.ts`);
   Sentry: `@sentry/electron` → `@sentry/browser` + Rust panic hook;
   minidump upload explicitly dropped (note in release notes).

Exit gate: §10 shell checklist passes per OS, incl. custom keymap file,
global hotkey toggle, tray hide/show, deep-link open, clipper capture.

## 9. Phases 5–8 — Compatibility, hardening, packaging, squeeze

Phase 5 — Plugins & themes (`phase-5-plugins`): themes are CSS variables
(`--joplin-*`) → unchanged. Audit plugin host (`services/plugins/`,
`PluginRunner` webview prefs): serve plugin assets via
`joplin-plugin://`, re-run default plugins, smoke-test top community
plugins; plugins using Electron/Node APIs get a documented breakage
note (D3 compat policy). Plugin settings/dialogs/webview messages
(`useWebviewToPluginMessages`) re-pointed at Tauri IPC.

Phase 6 — Sync/E2EE/AI hardening (`phase-6-sync`): regression-run lib
sync test suites + `tools/syncFuzzer` against filesystem/WebDAV/S3/
OneDrive/Dropbox/Nextcloud/Joplin Cloud fixtures; E2EE password via
keyring command; conflict/revision behavior must be byte-identical
(lib untouched is the guarantee — prove it with tests, not by eye).
Embeddings: `ort` crate + Rust sqlite-vec vs. defer — decide by
parity-vs-effort; model download/load must stay lazy/off by default.

Phase 7 — Packaging & distribution parity (`phase-7-packaging`):
map `electron-builder` config in `packages/app-desktop/package.json`
to Tauri bundler targets:

| Electron | Tauri |
|---|---|
| NSIS + portable (Win x64) | NSIS/MSI (+portable zip if required) |
| dmg/pkg/zip x64, notarize script | dmg + signing/notarize via Tauri/CI secrets |
| AppImage + deb (Linux) | AppImage + deb (+rpm) |

Replace `sign.js`/`notarizeMacApp.js`; Linux `.desktop` entry + MIME/
scheme handler parity; verify auto-update channel migration for
existing installs (one-way door — needs explicit release plan).

Phase 8 — Memory squeeze (`phase-8-squeeze`, optional/follow-up):
land only measurements-driven items: lazyimport TinyMCE/PDF/ONNX,
virtualized lists already present — verify no regression, drop any
remaining fallback sidecar (D1/D5), enforce §11 budgets in CI
(memory smoke job fails build on >budget regression).

## 10. Testing strategy & parity checklists

- Jest: lib and app-desktop suites must pass unmodified (except
  Electron-mocking tests, which get Tauri equivalents) — run in CI.
- Driver contract tests: `TauriDatabaseDriver`/`TauriFsDriver` against
  the same fixtures as `database-driver-node` tests; protocol handler
  tests ported from `handleCustomProtocols*.test.ts`.
- UI/integration: adapt Playwright `integration-tests/` from Electron
  launch to Tauri binary launch (WebDriver/tauri-driver where feasible;
  otherwise subprocess + CDP where WebView exposes it). Keep test names
  stable so regressions are comparable across shells.
- Golden-profile round-trip (Phase 2 item 6) runs every phase.
- Per-phase manual matrix: OS × {MD editor, rich editor, PDF attach,
  search, sync-to-filesystem, restart persistence} + screenshot diffs
  for rendering parity.
- Parity checklist template (copy per phase into the PR):
  `feature | Electron behavior | Tauri behavior | OS | evidence (test/screenshot)`.

## 11. Benchmark protocol, budgets, results

Measure PSS summing the whole process tree (not RSS — avoids shared-page
double counting): Linux `smem`/cgroup peak, macOS `footprint`, Windows
Performance Monitor working-set-private per tree. Idle = launched,
one small profile, no sync, after 30 s settle. Record cold-start to
first-input-ready.

| Metric | Electron baseline (Phase 0) | Budget | Phase 1 | Phase 2 | Final |
|---|---|---|---|---|---|
| Idle PSS — Windows | _TBD_ | ≤40% | | | |
| Idle PSS — macOS | _TBD_ | ≤40% | | | |
| Idle PSS — Linux | _TBD_ | ≤40% | | | |
| Cold start (s) | _TBD_ | ≤ baseline | | | |
| Installer size (MB) | _TBD_ | ≤50% | | | |

Known-broken / deferred list: _maintained per phase in PRs; Phase 2
must seed it (shortcuts/menus/tray/rich-text quirks as applicable)._

## 12. CI on GitHub (fork) — how work flows under the bandwidth cap

- All heavy work (yarn install, cargo build/test, bundling, signing
  dry-runs) happens in GitHub Actions on `butter-fly04/joplin`:
  matrix Ubuntu/Windows/macOS, dependency caching keyed on lockfiles.
- Local machine: text edits + `git push` only (sparse checkout stays
  as-is; expanding it or installing deps locally requires re-approving
  against the 250 MB budget). Small artifacts (screenshots, logs) via
  Actions uploads, fetched selectively.
- Branch flow: `phase-N-*` branches → PR into fork `dev` → merge after
  CI green + parity checklist attached. Upstream PRs only when a phase
  is solid (single-purpose, well-tested) — coordinate early with one
  upstream-facing RFC issue linking this plan to avoid wasted work.
- Tracking: one GitHub issue per phase on the fork, checklist-synced
  with §5–9 exit gates; this file is the canonical plan linked from each.

## 13. Risk register

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | WebKitGTK immaturity (IME, spellcheck, print, clipboard) | Linux editor/display bugs | Spike A evidence; per-OS checklist sign-off; document gaps; consider bundled WebKitGTK |
| R2 | TinyMCE/ProseMirror iframe secure-origin + paste behaviors differ per WebView | Rich-text regressions | Phase 3 spike pick (D4); protocol privileges parity (`registerCustomProtocols.ts`) |
| R3 | Per-query IPC overhead for sqlite/fs during sync & indexing | Slow sync/search | Batched commands, transactions; §9 latency spot-checks; D1 fallback gate |
| R4 | Native replacements (sqlite-vec, onnx, sharp) lag | AI/image features missing | Shim already tolerates null; defer with feature flags; Phase 6 decision |
| R5 | Linux/Wayland global shortcuts & tray differences | Shell parity gaps | Portal APIs where needed; document per-desktop behavior |
| R6 | Plugin ecosystem breakage (Electron/Node-dependent plugins) | User-visible loss | Phase 5 audit before release; D3 policy communicated in release notes |
| R7 | Signing/notarization/update-channel migration mistakes | Users can't update / app blocked by OS | Phase 7 dry-runs in CI; staged rollout plan; keep Electron channel until proven |
| R8 | Profile corruption during transition | Data loss (worst outcome) | Backup-before-open (Phase 2.6); round-trip CI test; lib untouched |
| R9 | Bandwidth cap stalls local iteration | Slow feedback | CI-first workflow (§12); no local installs |

## 14. Decisions log

- **D1 — Driver location:** Rust commands (default) vs Node sidecar
  fallback. Gate: end of Phase 2 measurements. _State: default Rust,
  fallback documented._
- **D2 — Linux WebKitGTK:** system library vs bundled. Gate: Phase 0
  Spike A + distro coverage check. _State: open._
- **D3 — Plugin compat policy:** hard break for Electron-dependent
  plugins vs shim layer. Gate: Phase 5 audit counts. _State: open._
- **D4 — Rich-text editor:** TinyMCE port vs ProseMirror completion.
  Gate: Phase 3 spike. _State: open._
- **D5 — Clipper server home:** Rust port vs residual sidecar.
  Gate: Phase 4.8 costing. _State: open._

## Appendix A — Electron API surface to replace (inventory)

From `main.ts`, `bridge.ts`, `ElectronAppWrapper.ts`, `app.ts`,
`checkForUpdates.ts`: `app` (name, protocol client, relaunch, quit-flow),
`BrowserWindow` (+window-state, zoom, secondary windows),
`@electron/remote` (→ Tauri IPC), `Menu/MenuItem`, `dialog`
(open/save/message), `shell` (openExternal/openPath/showItemInFolder),
`clipboard`, `globalShortcut`, `nativeTheme`, `safeStorage`, `nativeImage`,
`screen`, `Tray`, `session`/protocol registration (`joplin-content`,
`joplin-plugin`), `electron-updater`, `@sentry/electron`,
`electron-context-menu`, `electron-window-state`, single-instance IPC
server, Node `http` clipper server.

## Appendix B — Phase → branch → exit-gate summary

| Phase | Branch | Exit gate (short) |
|---|---|---|
| 0 Baseline/spikes | `spike/phase-0-baseline` | Baseline table filled; spikes written up |
| 1 Skeleton | `phase-1-skeleton` | Window + one persistent note, 3 OSes in CI |
| 2 Data layer | `phase-2-data-layer` | Golden profile round-trip; CRUD+search work |
| 3 Editors | `phase-3-editors` | Editor parity checklist per OS |
| 4 Shell extras | `phase-4-shell` | Shortcuts/menus/tray/deep-link/clipper pass |
| 5 Plugins | `phase-5-plugins` | Default + top plugins smoke-tested |
| 6 Sync/E2EE/AI | `phase-6-sync` | Sync suites + fuzzer green |
| 7 Packaging | `phase-7-packaging` | Signed artifacts + update path proven |
| 8 Squeeze | `phase-8-squeeze` | §11 budgets met in CI |
