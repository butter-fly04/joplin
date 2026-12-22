// Bundles the full Joplin desktop renderer for the Tauri WebView
// (Phase 2). Unlike tools/bundleJs.ts (platform: node for Electron),
// this targets the browser and aliases electron/@electron/remote and
// Node builtins to the Phase 2 stubs in src/stubs/.
//
// Prerequisites (CI does this): root `yarn install` + `yarn tsc` so
// @joplin/lib etc. exist as compiled JS, plus
// `npm install --prefix packages/app-tauri` for esbuild/@tauri-apps/api.
import * as esbuild from 'esbuild';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(rootDir, '../..');
const appDesktopDir = join(repoRoot, 'packages/app-desktop');
const distDir = join(rootDir, 'dist');
const stubsDir = join(rootDir, 'src/stubs');

mkdirSync(distDir, { recursive: true });

const nodeBuiltins = new Set([
	'assert', 'async_hooks', 'child_process', 'constants', 'crypto', 'dgram', 'dns',
	'events', 'fs', 'fs-extra', 'http', 'https', 'net', 'os', 'path', 'perf_hooks',
	'querystring', 'readline', 'stream', 'string_decoder', 'timers', 'tls', 'tty',
	'url', 'util', 'vm', 'worker_threads', 'zlib',
]);

const resolveExisting = (...candidates) => candidates.find((c) => c && existsSync(c));

const pkgFile = (pkg, file = 'index.js') => resolveExisting(
	join(appDesktopDir, 'node_modules', pkg, file),
	join(repoRoot, 'node_modules', pkg, file),
	join(rootDir, 'node_modules', pkg, file),
);

// Always resolve @joplin/* to the workspace packages. Yarn links them inside
// each package's own node_modules, so from app-tauri a bare '@joplin/utils'
// can instead find an unrelated hoisted npm copy (e.g. v2.x) at the repo root.
// That bundled two copies of modules such as Logger, so app.ts saw an
// uninitialised Logger.globalLogger ("logFilePath is not a function").
const workspaceAliases = {};
const packagesDir = join(repoRoot, 'packages');
for (const dir of readdirSync(packagesDir)) {
	const manifest = join(packagesDir, dir, 'package.json');
	if (!existsSync(manifest)) continue;
	const { name } = JSON.parse(readFileSync(manifest, 'utf8'));
	if (name && name.startsWith('@joplin/')) workspaceAliases[name] = join(packagesDir, dir);
}

// Memory: lib/locales/index.js requires every language (~5.6 MB of JSON that
// becomes live JS objects at startup) and welcomeAssets.js embeds ~0.6 MB of
// base64. Joplin only ever needs one locale, and the welcome notes only on first
// run, so both are served as static files and loaded synchronously on first use.
const lazyJsonLoader = `
function __lazyJson(path) {
	var xhr = new XMLHttpRequest();
	xhr.open('GET', path, false);
	xhr.send();
	if (xhr.status !== 0 && xhr.status !== 200) throw new Error('Cannot load ' + path + ': HTTP ' + xhr.status);
	return JSON.parse(xhr.responseText);
}
`;

const lazyAssetsPlugin = {
	name: 'joplin-tauri-lazy-assets',
	setup(build) {
		build.onLoad({ filter: /packages[\\/]lib[\\/]locales[\\/]index\.js$/ }, (args) => {
			let code = readFileSync(args.path, 'utf8');
			code = code.replace(/locales\['(\w+)'\] = require\('\.\/(\w+)\.json'\);/g, (line, name, file) => {
				if (name === 'en_GB') return line; // default/fallback language stays eager
				return `__defineLazyLocale('${name}', './locales/${file}.json');`;
			});
			code = `${lazyJsonLoader}
function __defineLazyLocale(name, path) {
	Object.defineProperty(locales, name, {
		enumerable: true,
		configurable: true,
		get: function() {
			var value = __lazyJson(path);
			Object.defineProperty(locales, name, { value: value, enumerable: true, configurable: true, writable: true });
			return value;
		},
		set: function(value) {
			Object.defineProperty(locales, name, { value: value, enumerable: true, configurable: true, writable: true });
		},
	});
}
${code}`;
			return { contents: code, loader: 'js', resolveDir: dirname(args.path) };
		});

		build.onLoad({ filter: /packages[\\/]lib[\\/]welcomeAssets\.js$/ }, () => ({
			loader: 'js',
			contents: `${lazyJsonLoader}
var __assets = null;
function __load() { if (!__assets) __assets = __lazyJson('./welcomeAssets.json'); return __assets; }
module.exports = new Proxy({}, {
	get: function(_t, key) { return __load()[key]; },
	has: function(_t, key) { return key in __load(); },
	ownKeys: function() { return Reflect.ownKeys(__load()); },
	getOwnPropertyDescriptor: function(_t, key) { var v = __load(); return key in v ? { enumerable: true, configurable: true, value: v[key] } : undefined; },
});
`,
		}));
	},
};

const aliasPlugin = {
	name: 'joplin-tauri-phase2-aliases',
	setup(build) {
		build.onResolve({ filter: /.*/ }, (args) => {
			const raw = args.path;
			const p = raw.replace(/^node:/, '');
			const base = p.split('/')[0];

			if (p === 'electron') return { path: join(stubsDir, 'electron.ts') };
			if (p === '@electron/remote') return { path: join(stubsDir, 'remote.ts') };
			if (p === '@electron/remote/main') return { path: join(stubsDir, 'remote-main.ts') };
			if (p === 'electron-updater') return { path: join(stubsDir, 'electron-updater.ts') };
			if (p.endsWith('services/electron-context-menu')) return { path: join(stubsDir, 'context-menu.ts') };
			// chokidar loads readdirp, which calls util.promisify(fs.readdir)
			// at module scope — cannot evaluate in a WebView. No-op stub.
			if (p.endsWith('utils/getAssetPath')) return { path: join(stubsDir, 'getAssetPath.ts') };
			if (p === 'chokidar') return { path: join(stubsDir, 'chokidar.ts') };
			// fs/fs-extra are backed by the Rust fs_* commands (async only).
			if (p === 'fs' || p === 'fs/promises' || p === 'fs-extra') {
				return { path: join(stubsDir, 'fs.ts') };
			}
			if (p === 'node-notifier') return { path: join(stubsDir, 'node-notifier.ts') };
			if (p === 'execa') return { path: join(stubsDir, 'execa.ts') };
			if (p === 'undici') return { path: join(stubsDir, 'undici.ts') };
			if (p === 'path') return { path: join(stubsDir, 'path.ts') };
			if (p === 'events') return { path: join(stubsDir, 'events.ts') };
			// Buffer/util have usable browser polyfill packages.
			if (raw === 'node:buffer') {
				const found = pkgFile('buffer');
				if (found) return { path: found };
			}
			if (raw === 'node:util') {
				const found = pkgFile('util');
				if (found) return { path: found };
			}
			if (p === 'http2' || p === 'diagnostics_channel' || p === 'sqlite') {
				return { path: join(stubsDir, 'node.ts') };
			}
			if (nodeBuiltins.has(base)) {
				return { path: join(stubsDir, 'node.ts') };
			}
			// Catch-all for remaining node:* builtins (node:console, ...).
			if (raw.startsWith('node:')) {
				return { path: join(stubsDir, 'node.ts') };
			}
			if (['sqlite3', 'onnxruntime-node', 'sharp', 'canvas', '@huggingface/transformers'].includes(p)) {
				return { path: join(stubsDir, 'empty.ts') };
			}
			if (p === 'react') {
				const found = pkgFile('react');
				if (found) return { path: found };
			}
			if (p === 'react-dom') {
				const found = pkgFile('react-dom');
				if (found) return { path: found };
			}
			if (p.startsWith('react-dom/')) {
				const found = pkgFile('react-dom', `${p.slice('react-dom/'.length)}.js`);
				if (found) return { path: found };
			}
			return null;
		});
	},
};

// Static data for the lazy loaders above.
mkdirSync(join(distDir, 'locales'), { recursive: true });
for (const file of readdirSync(join(repoRoot, 'packages/lib/locales'))) {
	if (file.endsWith('.json')) copyFileSync(join(repoRoot, 'packages/lib/locales', file), join(distDir, 'locales', file));
}
{
	const { createRequire } = await import('node:module');
	const welcomeAssets = createRequire(import.meta.url)(join(repoRoot, 'packages/lib/welcomeAssets.js'));
	writeFileSync(join(distDir, 'welcomeAssets.json'), JSON.stringify(welcomeAssets));
}

// Production builds are minified (the unminified bundle is ~33 MB of source the
// WebView has to hold and parse). `JOPLIN_TAURI_DEV=1` keeps it readable;
// `JOPLIN_TAURI_ANALYZE=1` writes dist/meta.json for `scripts/bundle-report.mjs`.
const devBuild = process.env.JOPLIN_TAURI_DEV === '1';
const result = await esbuild.build({
	entryPoints: [join(rootDir, 'src/renderer.ts')],
	outfile: join(distDir, 'renderer.bundle.js'),
	bundle: true,
	platform: 'browser',
	target: 'es2022',
	format: 'iife',
	sourcemap: devBuild,
	minify: !devBuild,
	// Joplin relies on class/function names in places (logging, command ids).
	keepNames: true,
	metafile: process.env.JOPLIN_TAURI_ANALYZE === '1',
	logLevel: 'info',
	define: {
		__dirname: '"."',
		__filename: '"./renderer.bundle.js"',
		global: 'window',
	},
	// Prefer the compiled .js (see prerequisites above) over the .ts source for
	// extensionless imports. Otherwise relative imports inside compiled lib code
	// pick Foo.ts while bare '@joplin/lib/foo' imports pick Foo.js, bundling two
	// copies of modules like Setting - and Setting.setConstant('appId') in
	// renderer.ts then misses the copy BaseApplication reads ("SET_ME constant
	// has not been set: appId").
	resolveExtensions: ['.js', '.tsx', '.ts', '.jsx', '.mjs', '.cjs', '.css', '.json'],
	alias: workspaceAliases,
	plugins: [lazyAssetsPlugin, aliasPlugin],
});

// index.html: reuse the Electron template, swap the bundle script.
let indexHtml = readFileSync(join(appDesktopDir, 'index.html'), 'utf8');
indexHtml = indexHtml.replace('./main-html.bundle.js', './renderer.bundle.js');

// Plain-JS helper that index.html loads directly (window event overrides).
const overridesFrom = join(appDesktopDir, 'utils/window/eventHandlerOverrides.js');
if (existsSync(overridesFrom)) {
	mkdirSync(join(distDir, 'utils/window'), { recursive: true });
	copyFileSync(overridesFrom, join(distDir, 'utils/window/eventHandlerOverrides.js'));
} else {
	indexHtml = indexHtml.replace(/<script src="\.\/utils\/window\/eventHandlerOverrides\.js"><\/script>\s*/, '');
}

// Boot diagnostics: loads before the app bundle and mirrors boot stages
// and JS errors into /tmp/joplin-tauri-boot.log via a raw Tauri invoke,
// so headless CI (and the fatal overlay) can show how far boot got.
writeFileSync(join(distDir, 'boot-diagnostics.js'), `(function () {
	var LOG_PATH = '/tmp/joplin-tauri-boot.log';
	function rawInvoke(cmd, args) {
		try {
			var internals = window.__TAURI_INTERNALS__;
			if (!internals || !internals.invoke) return Promise.reject(new Error('no __TAURI_INTERNALS__'));
			return internals.invoke(cmd, args);
		} catch (e) { return Promise.reject(e); }
	}
	function log(msg) {
		var line = '[' + new Date().toISOString() + '] ' + msg + '\\n';
		try { console.error(line); } catch (e) {}
		return rawInvoke('fs_append_text', { path: LOG_PATH, content: line }).catch(function () {});
	}
	window.__joplinBootLog = log;
	window.addEventListener('error', function (ev) {
		var err = ev && ev.error;
		log('window.error: ' + ((err && (err.stack || err.message)) || (ev && ev.message) || 'unknown'));
	});
	window.addEventListener('unhandledrejection', function (ev) {
		var reason = ev && ev.reason;
		log('unhandledrejection: ' + ((reason && reason.message) ? reason.message + ' | ' : '') + ((reason && reason.stack) || String(reason)));
	});
	log('document ready, href=' + location.href + ', internals=' + !!(window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke));
})();
`);
indexHtml = indexHtml.replace(
	'<script src="./renderer.bundle.js"></script>',
	'<script src="./boot-diagnostics.js"></script>\n\t\t<script src="./renderer.bundle.js"></script>',
);

// Vendor scripts (smalltalk, tesseract): copy if a build produced them,
// otherwise drop the tags so the page does not 404-stall on them.
const vendorCopies = [
	['vendor/lib/smalltalk/dist/smalltalk.min.js', 'vendor/lib/smalltalk/dist/smalltalk.min.js'],
	['vendor/lib/tesseract.js/dist/tesseract.min.js', 'vendor/lib/tesseract.js/dist/tesseract.min.js'],
];
for (const [src, dest] of vendorCopies) {
	const from = join(appDesktopDir, src);
	if (existsSync(from)) {
		mkdirSync(join(distDir, dirname(dest)), { recursive: true });
		copyFileSync(from, join(distDir, dest));
	} else {
		indexHtml = indexHtml.replace(new RegExp(`<script src="\\.${src}"></script>`), '');
		console.warn(`vendor asset missing (skipped): ${src} — run app-desktop gulp build for full parity`);
	}
}
// The editors, emoji picker, icon font etc. load more files from
// bridge.vendorDir() ('vendor') at runtime (tinymce, codemirror, fontawesome,
// emoji-button, loadEmojiLib.js, ...). Without them those requests fall back
// to index.html and the renderer throws "SyntaxError: Unexpected token '<'".
const vendorFrom = join(appDesktopDir, 'vendor');
if (existsSync(vendorFrom)) {
	cpSync(vendorFrom, join(distDir, 'vendor'), { recursive: true });
} else {
	console.warn('app-desktop/vendor missing (skipped) — run the app-desktop gulp build for full parity');
}
// Static assets that app-desktop loads by relative URL or through getAssetPath()
// (see src/stubs/getAssetPath.ts): the note viewer iframe and TinyMCE's
// plugin/icon scripts. Without them the request falls back to index.html.
for (const rel of [
	'gui/note-viewer',
	'gui/NoteEditor/NoteBody/TinyMCE/plugins',
	'gui/NoteEditor/NoteBody/TinyMCE/styles',
	'gui/NoteEditor/NoteBody/TinyMCE/icons.js',
	'gui/NoteEditor/NoteBody/TinyMCE/supportedLocales.js',
]) {
	const from = join(appDesktopDir, rel);
	if (!existsSync(from)) {
		console.warn(`app-desktop/${rel} missing (skipped) - run the app-desktop build for full parity`);
		continue;
	}
	mkdirSync(dirname(join(distDir, rel)), { recursive: true });
	cpSync(from, join(distDir, rel), { recursive: true });
}

// style.min.css @imports 'style/icons/style.css' (the icomoon font behind every
// `icon-*` toolbar button). Without this directory the import falls back to
// index.html and those buttons render blank.
const styleDirFrom = join(appDesktopDir, 'style');
if (existsSync(styleDirFrom)) {
	cpSync(styleDirFrom, join(distDir, 'style'), { recursive: true });
} else {
	console.warn('app-desktop/style missing (skipped) — toolbar icons will be blank');
}
writeFileSync(join(distDir, 'index.html'), indexHtml);

// Stylesheet: app-desktop's compiled style.min.css if present.
const styleFrom = join(appDesktopDir, 'style.min.css');
if (existsSync(styleFrom)) {
	copyFileSync(styleFrom, join(distDir, 'style.min.css'));
} else {
	writeFileSync(join(distDir, 'style.min.css'), '/* style.min.css not built yet (run app-desktop compileSass) */\n');
	console.warn('style.min.css missing — wrote placeholder (UI will be unstyled)');
}

// pdf.js worker (served next to index.html; see renderer.ts).
const workerFrom = resolveExisting(
	join(repoRoot, 'node_modules/pdfjs-dist/build/pdf.worker.min.js'),
	join(appDesktopDir, 'node_modules/pdfjs-dist/build/pdf.worker.min.js'),
);
if (workerFrom) {
	copyFileSync(workerFrom, join(distDir, 'pdf.worker.min.js'));
} else {
	console.warn('pdf.worker.min.js not found — PDF preview disabled in this bundle');
}

console.log('renderer bundle built ->', distDir);

if (result.metafile) {
	const { writeFileSync } = await import('node:fs');
	writeFileSync(join(distDir, 'meta.json'), JSON.stringify(result.metafile));
}
