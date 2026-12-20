import { Buffer } from 'buffer';
import shim from './shim';
import FsDriverTauri from './fs-driver-tauri';
import { TauriDatabaseDriver, TauriInvoke } from './database-driver-tauri';
import FileApiDriverLocal from './file-api-driver-local';
import crypto from './services/e2ee/crypto';
import { closestSupportedLocale, defaultLocale, setLocale } from './locale';

// Shim init for the Tauri desktop renderer (Phase 2). Mirrors the
// browser-safe parts of shim-init-node.ts; Node-only capabilities
// (undici agents/proxy, sharp via file paths, sqlite3/sqlite-vec/onnx
// native modules, tar/zip, dgram) are left unimplemented on purpose
// and documented in TAURI_MIGRATION_PLAN.md, not silently emulated.
export interface ShimInitTauriOptions {
	invoke: TauriInvoke;
	electronBridge?: any;
	React?: any;
	ReactDom?: any;
	appVersion?: () => string;
	restartApp?: () => void;
}

export default function shimInitTauri(options: ShimInitTauriOptions) {
	const invoke = options.invoke;

	shim.setSqliteVec(null);
	shim.setOnnxRuntime(null);
	// NB: no nodeSqlite — BaseApplication uses databaseDriver_ below.
	shim.databaseDriver_ = () => new TauriDatabaseDriver(invoke);

	const fsDriver = new FsDriverTauri(invoke);
	shim.fsDriver_ = fsDriver;
	shim.fsDriver = () => fsDriver;
	shim.FileApiDriverLocal = FileApiDriverLocal;
	shim.FormData = (typeof FormData !== 'undefined' ? FormData : null) as unknown as typeof shim.FormData;
	shim.sjclModule = require('./vendor/sjcl.js');
	shim.crypto = crypto;
	shim.electronBridge_ = options.electronBridge ?? null;
	shim.electronBridge = () => shim.electronBridge_;

	if (options.React) shim.setReact(options.React);
	if (options.ReactDom) shim.setReactDom(options.ReactDom);

	shim.randomBytes = async (count: number) => {
		return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(count)));
	};

	shim.stringByteLength = (str: string) => new TextEncoder().encode(str).length;

	shim.isAppleSilicon = () => false;
	shim.platformArch = () => '';

	shim.detectAndSetLocale = function(Setting: any) {
		let locale = shim.electronBridge_?.getLocale?.() || globalThis.navigator?.language || defaultLocale();
		locale = locale.split('.')[0];
		locale = closestSupportedLocale(locale);
		Setting.setValue('locale', locale);
		setLocale(locale);
		return locale;
	};

	shim.showMessageBox = async (message: string, bridgeOptions: any = null) => {
		return shim.electronBridge().showMessageBox(message, bridgeOptions ?? {});
	};

	shim.clipboard = {
		read: async (clipOptions: any) => {
			const formats: string[] = ['text/plain'];
			let text = '';
			try {
				text = await globalThis.navigator.clipboard.readText();
			} catch {
				// Clipboard permission/format unavailable.
			}
			return { formats, text, html: clipOptions?.html ? text : undefined, image: undefined as undefined };
		},
		write: async (data: any) => {
			if (data.text) await globalThis.navigator.clipboard.writeText(data.text);
		},
		readText: async () => {
			try {
				return await globalThis.navigator.clipboard.readText();
			} catch {
				return '';
			}
		},
		readHTML: async () => '',
		availableFormats: async () => ['text/plain'],
		writeText: async (text: string) => {
			await globalThis.navigator.clipboard.writeText(text);
		},
		writeImage: async () => {
			throw new Error('writeImage is not implemented in the Tauri shim yet (Phase 4)');
		},
	} as any;

	shim.fetch = async (url: string, fetchOptions: any = null) => {
		return fetch(url, fetchOptions ?? undefined);
	};

	shim.fetchBlob = async function(url: string, fetchOptions: any) {
		if (!fetchOptions?.path) throw new Error('fetchBlob: target file path is missing');
		const filePath = fetchOptions.path;
		try {
			const response = await fetch(url, {
				method: fetchOptions.method ?? 'GET',
				headers: fetchOptions.headers,
				signal: fetchOptions.signal,
			});
			const buffer = new Uint8Array(await response.arrayBuffer());
			await fsDriver.writeFile(filePath, Buffer.from(buffer).toString('base64'), 'base64');
			return {
				ok: response.ok,
				path: filePath,
				status: response.status,
				headers: response.headers,
				text: async () => response.statusText,
				json: async () => ({ message: `${response.status}: ${response.statusText}` }),
			};
		} catch (error) {
			try {
				await fsDriver.unlink(filePath);
			} catch {
				// Ignore cleanup errors, report the original failure.
			}
			throw error;
		}
	};

	shim.uploadBlob = async function(url: string, uploadOptions: any) {
		if (!uploadOptions?.path) throw new Error('uploadBlob: source file path is missing');
		const data = await fsDriver.readFile(uploadOptions.path, 'Buffer');
		const formData = new FormData();
		const blob = new Blob([data as any]);
		formData.append(uploadOptions.fieldName ?? 'file', blob, uploadOptions.path.split('/').pop());
		for (const [key, value] of Object.entries(uploadOptions.fields ?? {})) {
			formData.append(key, String(value));
		}
		return fetch(url, { method: uploadOptions.method ?? 'POST', headers: uploadOptions.headers, body: formData });
	};

	shim.openUrl = (url: string) => shim.electronBridge().openExternal(url);
	shim.httpAgent_ = null;
	shim.httpAgent = () => null;

	shim.waitForFrame = async () => Date.now();
	shim.appVersion = () => options.appVersion?.() ?? '0.0.0';

	shim.setTimeout = (fn: any, interval: number) => globalThis.setTimeout(fn, interval);
	shim.setInterval = (fn: any, interval: number) => globalThis.setInterval(fn, interval);
	shim.clearTimeout = (id: any) => globalThis.clearTimeout(id);
	shim.clearInterval = (id: any) => globalThis.clearInterval(id);

	// No OS keychain in Phase 2: behave like keytar-less Linux Joplin.
	shim.keytar = () => ({
		setPassword: async (): Promise<void> => undefined,
		getPassword: async (): Promise<string | null> => null,
		deletePassword: async (): Promise<void> => undefined,
	});

	if (options.restartApp) {
		shim.restartApp = () => options.restartApp();
	}
}
