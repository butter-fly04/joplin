// Tauri renderer entry (Phase 2) — the counterpart of
// packages/app-desktop/main-html.ts for the Tauri shell.
// Sequence matters: (1) fetch paths from Rust, (2) install the `process`
// shim and __joplinTauriBridge global, (3) only then dynamically import
// lib/app code so module-level bridge()/process reads see Tauri values.
// See TAURI_MIGRATION_PLAN.md §6.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isCallbackUrl } from '../../lib/callbackUrlUtils';
import { emitIpc } from './stubs/electron';
import * as React from 'react';
import * as ReactDom from 'react-dom';
import TauriBridge, { TauriBridgeData } from './tauri-bridge';
import { nativeFetch } from './native-fetch';
import packageInfo from '../../app-desktop/package.json';

interface AppPaths {
	homeDir: string;
	appDataDir: string;
	exePath: string;
	argv: string[];
}

const flagValue = (argv: string[], flag: string): string | null => {
	const idx = argv.indexOf(flag);
	if (idx < 0 || idx >= argv.length - 1) return null;
	return argv[idx + 1] || null;
};

// WebKitGTK/WKWebView don't implement the Local Font Access API that the
// Appearance settings use to list fonts; an empty list keeps that screen working.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- non-standard API
if (!(window as any).queryLocalFonts) (window as any).queryLocalFonts = async () => [];

// AlarmServiceDriverNode uses the web Notification API when it thinks it runs in
// Electron; route it to the native notification command as well.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- replacing a DOM global
(window as any).Notification = class TauriNotification {
	public static permission = 'granted';
	public static requestPermission = async () => 'granted';
	public onerror: ((error: unknown)=> void) | null = null;
	public constructor(title: string, options: { body?: string; onerror?: (error: unknown)=> void } = {}) {
		invoke('notify_show', { title, body: options.body ?? '' }).catch((error) => {
			options.onerror?.(error);
			this.onerror?.(error);
		});
	}
	public close() {}
};

// joplin:// links: a second launch forwards its argv (single-instance plugin) and
// macOS delivers URLs through the deep-link plugin. The running app receives
// them as the same message the Electron main process used to send.
const forwardCallbackUrls = (candidates: string[]) => {
	const url = candidates.find(arg => isCallbackUrl(arg));
	if (url) emitIpc('asynchronous-message', 'openCallbackUrl', { url });
};
void listen<string[]>('second-instance', e => forwardCallbackUrls(e.payload));
void listen<string[]>('open-url', e => forwardCallbackUrls(e.payload));

const detectPlatform = (): string => {
	const ua = navigator.userAgent;
	if (/windows/i.test(ua)) return 'win32';
	if (/macintosh|mac os/i.test(ua)) return 'darwin';
	return 'linux';
};

// Fatal-error reporting shared by the boot catch handler and the global
// error hooks below. Everything goes to the profile dir so the CI smoke
// test can read it from the log without a screenshot.
let fatalLogDir = '';
const fatalLines: string[] = [];

// boot-diagnostics.js (written by build-renderer.mjs) appends lines to
// /tmp/joplin-tauri-boot.log without needing any Joplin code to have
// loaded — handy for CI where the WebView console is invisible.
const bootLog = (stage: string) => {
	(globalThis as any).__joplinBootLog?.(stage);
};

const reportFatal = async (label: string, detail: unknown) => {
	let text: string;
	try {
		text = detail instanceof Error
			? `${detail.message ?? String(detail)}\n${detail.stack ?? ''}`
			: typeof detail === 'string' ? detail : JSON.stringify(detail);
	} catch {
		text = String(detail);
	}
	console.error(`[joplin-tauri] ${label}:`, detail);
	fatalLines.push(`--- ${label} (${new Date().toISOString()}) ---\n${text}`);
	const message = fatalLines.join('\n\n');
	try {
		await invoke('fs_write_text', {
			path: fatalLogDir ? `${fatalLogDir}/tauri-fatal.log` : '/tmp/joplin-tauri-fatal.log',
			content: message,
		});
	} catch {
		// Best effort only.
	}
	return message;
};

(globalThis as any).addEventListener?.('error', (event: any) => {
	void reportFatal('window.error', event?.error ?? event?.message ?? 'unknown error');
});
(globalThis as any).addEventListener?.('unhandledrejection', (event: any) => {
	void reportFatal('unhandledrejection', event?.reason ?? 'unknown rejection');
});

// esbuild's ESM output with code splitting emits CommonJS modules as chunks
// that only do `export default require(...)`. Unlike the single-file bundle,
// `default` is then the whole `module.exports` object (and named exports are
// not copied onto the namespace). @joplin packages are compiled to CommonJS
// with `__esModule`, so unwrap them to keep `.default` and named imports
// working for every dynamically loaded module.
const interopNamespace = <T>(ns: T): T => {
	const cjsExports = (ns as any)?.default;
	if (cjsExports && (typeof cjsExports === 'object' || typeof cjsExports === 'function') && cjsExports.__esModule) {
		return cjsExports as T;
	}
	return ns;
};

async function main() {
	bootLog('renderer main() entered');
	const paths = await invoke<AppPaths>('app_paths');
	bootLog(`app_paths ok: home=${paths.homeDir} argv=${JSON.stringify(paths.argv)}`);
	const argv = paths.argv;
	// BaseApplication's flag parser only accepts `--flag value`; expand the
	// `--flag=value` forms for the boot flags so the Rust settings lookup and
	// renderer resolve the same profile directory.
	for (let i = 0; i < argv.length; i++) {
		const match = /^(--(?:profile|env|alt-instance-id))=(.*)$/.exec(argv[i]);
		if (match && match[2]) argv.splice(i, 1, match[1], match[2]);
	}
	const env = flagValue(argv, '--env') ?? 'prod';
	const altInstanceId = flagValue(argv, '--alt-instance-id') ?? '';
	const profileFromArgs = flagValue(argv, '--profile');

	// Mirror lib/determineBaseAppDirs (minus portable mode), but with its own
	// default directory. Opening an existing Electron profile migrates its
	// database to this lib's schema version, after which an older Electron
	// release refuses to start ("Unknown profile version"). To work on a
	// real profile, back it up first and pass it explicitly, e.g.
	// `--profile ~/.config/joplin-desktop`.
	let profileDir: string;
	if (profileFromArgs) {
		profileDir = profileFromArgs;
	} else {
		profileDir = `${paths.homeDir}/.config/joplin${env === 'dev' ? 'dev' : ''}-tauri-desktop${altInstanceId ? `-${altInstanceId}` : ''}`;
		// BaseApplication re-derives the profile from argv (determineBaseAppDirs)
		// and would fall back to ~/.config/joplin-desktop, i.e. the Electron
		// profile. Make the Tauri default explicit so both agree. It goes before
		// any positional argument (such as a joplin:// URL) because flag parsing
		// stops at the first one.
		argv.splice(1, 0, '--profile', profileDir);
	}
	// app-desktop's start() inserts the missing script argument only outside
	// dev mode; Tauri always starts without that argument, so add the slot
	// here when app.start() will not, keeping the flags parseable.
	if (env === 'dev') argv.splice(1, 0, '.');
	fatalLogDir = profileDir;

	const data: TauriBridgeData = {
		homeDir: paths.homeDir,
		appDataDir: paths.appDataDir,
		exePath: paths.exePath,
		argv,
		platform: detectPlatform(),
		arch: '',
		profileDir,
		rootProfileDir: profileDir,
		altInstanceId,
		env,
		locale: navigator.language,
		tmpDir: `${profileDir}/tmp`,
	};

	// lib/app code reads `process` globally (argv, env, platform).
	(globalThis as any).process = {
		argv,
		env: { LANG: navigator.language },
		platform: data.platform,
		versions: {},
		cwd: () => profileDir,
		exit: (code?: number) => {
			console.error(`process.exit(${code}) called in Tauri renderer`);
		},
	};

	const bridge = new TauriBridge(data);
	(globalThis as any).__joplinTauriBridge = bridge;
	(globalThis as any).__joplinTauriBridgeData = data;

	// ---- dynamic imports from here on (bridge must be in place) ----
	const shim = interopNamespace(await import('@joplin/lib/shim')).default;
	bootLog('import shim ok');

	// Assign a preliminary FS driver BEFORE importing shim-init-tauri:
	// evaluating that module's import graph must never observe the
	// default shim.fsDriver() ("Not implemented: fsDriver"). The init
	// function below replaces it with its own instance right after.
	const { default: FsDriverTauri } = interopNamespace(await import('@joplin/lib/fs-driver-tauri'));
	const prelimDriver = new FsDriverTauri((cmd: string, args?: Record<string, unknown>) => invoke(cmd, args));
	shim.fsDriver_ = prelimDriver;
	shim.fsDriver = () => prelimDriver;
	bootLog('preliminary FS driver ok');

	const { default: shimInitTauri } = interopNamespace(await import('@joplin/lib/shim-init-tauri'));
	bootLog('import shim-init-tauri ok');

	(window as any).React = React;
	(window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
		supportsFiber: true,
		inject: () => undefined,
		onCommitFiberRoot: () => undefined,
		onCommitFiberUnmount: () => undefined,
	};

	shimInitTauri({
		invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args),
		electronBridge: bridge,
		nativeFetch,
		React,
		ReactDom,
		appVersion: () => packageInfo.version,
		restartApp: () => {
			void invoke('app_restart').catch(() => undefined);
		},
	});

	const fsDriver = shim.fsDriver();

	// Electron's main process creates the profile dir at startup
	// (main.ts mkdirpSync) — the Tauri entry must do the same before
	// the DB/log files are opened under it.
	await invoke('fs_mkdir_all', { path: profileDir }).catch((error) => {
		console.warn(`Could not create profile dir ${profileDir}:`, error);
	});
	bootLog(`shimInitTauri ok, profile dir ready: ${profileDir}`);

	const Logger = interopNamespace(await import('@joplin/utils/Logger')).default;
	Logger.fsDriver_ = fsDriver;
	const Resource = interopNamespace(await import('@joplin/lib/models/Resource')).default;
	Resource.fsDriver_ = fsDriver;
	const EncryptionService = interopNamespace(await import('@joplin/lib/services/e2ee/EncryptionService')).default;
	EncryptionService.fsDriver_ = fsDriver;
	const FileApiDriverLocal = interopNamespace(await import('@joplin/lib/file-api-driver-local')).default;
	FileApiDriverLocal.fsDriver_ = fsDriver;

	const BaseItem = interopNamespace(await import('@joplin/lib/models/BaseItem')).default;
	BaseItem.loadClass('Note', interopNamespace(await import('@joplin/lib/models/Note')).default);
	BaseItem.loadClass('Folder', interopNamespace(await import('@joplin/lib/models/Folder')).default);
	BaseItem.loadClass('Resource', Resource);
	BaseItem.loadClass('Tag', interopNamespace(await import('@joplin/lib/models/Tag')).default);
	BaseItem.loadClass('NoteTag', interopNamespace(await import('@joplin/lib/models/NoteTag')).default);
	BaseItem.loadClass('MasterKey', interopNamespace(await import('@joplin/lib/models/MasterKey')).default);
	BaseItem.loadClass('Revision', interopNamespace(await import('@joplin/lib/models/Revision')).default);

	const Setting = interopNamespace(await import('@joplin/lib/models/Setting')).default;
	const { AppType } = interopNamespace(await import('@joplin/lib/models/Setting'));
	bootLog('models imported');
	Setting.setConstant('appId', bridge.appId());
	Setting.setConstant('appType', AppType.Desktop);
	Setting.setConstant('pluginAssetDir', `${paths.appDataDir}/pluginAssets`);

	const { default: initLib } = interopNamespace(await import('@joplin/lib/initLib'));
	const logger = new Logger();
	Logger.initializeGlobalLogger(logger);
	initLib(logger);
	bootLog('initLib ok');

	const app = interopNamespace(await import('../../app-desktop/app')).default;
	bootLog('app module imported, calling start()');
	const startResult = await app().start(bridge.processArgv());
	bootLog(`app.start() returned: ${JSON.stringify(startResult ?? null)}`);

	if (!startResult?.action) {
		await import('../../app-desktop/gui/Root');
	} else if (startResult.action === 'upgradeSyncTarget') {
		await import('../../app-desktop/gui/Root_UpgradeSyncTarget');
	}
	bootLog('Root rendered');
}

main().catch(async (error) => {
	const message = await reportFatal('boot', error);
	const text = `Failed to start Joplin (Tauri Phase 2 renderer):\n\n${message}`;
	try {
		document.body.innerHTML = `<pre style="white-space:pre-wrap;padding:16px;font-family:monospace">${text}</pre>`;
	} catch {
		globalThis.alert?.(text);
	}
});
