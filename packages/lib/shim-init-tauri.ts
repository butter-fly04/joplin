import { Buffer } from 'buffer';
import { relative } from 'path';
import shim from './shim';
import GeolocationNode from './geolocation-node';
import FsDriverTauri from './fs-driver-tauri';
import { TauriDatabaseDriver, TauriInvoke } from './database-driver-tauri';
import FileApiDriverLocal from './file-api-driver-local';
import crypto from './services/e2ee/crypto';
import { _, closestSupportedLocale, defaultLocale, setLocale } from './locale';
import Resource from './models/Resource';
import BaseItem from './models/BaseItem';
import { basename, fileExtension, safeFileExtension } from './path-utils';
import * as mimeUtils from './mime-utils';
import { ResourceEntity } from './services/database/types';
import { CreateResourceFromPathOptions } from './shim';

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

	// Mirrors shim-init-node's path.relative(process.cwd(), path). The Tauri
	// renderer resolves "path" to stubs/path.ts and exposes process.cwd() as the
	// profile directory (see renderer.ts). The Markdown editor calls this while
	// pasting (Note.replaceResourceExternalToInternalLinks); without it the
	// default shim throws "Not implemented" and Ctrl+V does nothing there.
	shim.pathRelativeToCwd = (path: string): string => {
		return relative((globalThis as any).process?.cwd?.() ?? '/', path);
	};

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

	// System clipboard through the Rust tauri-plugin-clipboard-manager. WebKitGTK
	// denies navigator.clipboard reads and document.execCommand('paste'), so
	// both reading and writing must go through the native plugin.
	const readClipboardText = async (): Promise<string> => {
		try {
			return (await invoke('plugin:clipboard-manager|read_text')) ?? '';
		} catch {
			// Empty clipboard (no text) or plugin unavailable: try the WebView
			// API, and treat any failure as an empty clipboard.
			try {
				return (await globalThis.navigator?.clipboard?.readText()) ?? '';
			} catch {
				return '';
			}
		}
	};
	const writeClipboardText = async (text: string) => {
		try {
			await invoke('plugin:clipboard-manager|write_text', { text, label: null });
		} catch (error) {
			if (globalThis.navigator?.clipboard?.writeText) {
				await globalThis.navigator.clipboard.writeText(text);
			} else {
				throw error;
			}
		}
	};
	const writeClipboardHtml = async (html: string, altText: string) => {
		try {
			await invoke('plugin:clipboard-manager|write_html', { html, altText });
		} catch (error) {
			if (globalThis.navigator?.clipboard?.writeText) {
				await globalThis.navigator.clipboard.writeText(altText ?? '');
			} else {
				throw error;
			}
		}
	};

	shim.clipboard = {
		read: async (clipOptions: any) => {
			const formats: string[] = ['text/plain'];
			const text = await readClipboardText();
			return { formats, text, html: clipOptions?.html ? text : undefined, image: undefined as undefined };
		},
		write: async (data: any) => {
			if (data?.html) {
				await writeClipboardHtml(data.html, data.text ?? '');
			} else if (data?.text) {
				await writeClipboardText(data.text);
			}
		},
		readText: readClipboardText,
		readHTML: async () => '',
		availableFormats: async () => ['text/plain'],
		writeText: writeClipboardText,
		writeImage: async () => {
			throw new Error('writeImage is not implemented in the Tauri shim yet (Phase 4)');
		},
	} as any;

	// Same as Electron: IP-based lookup when the 'trackLocation' setting is on.
	shim.Geolocation = GeolocationNode;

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

	// Used by the first-run welcome notes and by attachments. Unlike
	// shim-init-node this does not resize large images or sniff the file type
	// from content (both need Node-only libraries); the mime type comes from the
	// file name.
	shim.createResourceFromPath = async function(filePath: string, defaultProps: ResourceEntity = null, options: CreateResourceFromPathOptions = null) {
		const destinationResourceId = options?.destinationResourceId ?? '';
		const userSideValidation = !!options?.userSideValidation;
		const isUpdate = !!destinationResourceId;

		if (!(await fsDriver.exists(filePath))) throw new Error(_('Cannot access %s', filePath));

		defaultProps = defaultProps ? defaultProps : {};

		const resourceId = isUpdate ? destinationResourceId : (defaultProps.id ? defaultProps.id : BaseItem.generateUuid());

		let resource: ResourceEntity = isUpdate ? {} : Resource.new();
		resource.id = resourceId;

		// On update the mime type follows the new file, but the title is kept.
		resource.mime = mimeUtils.fromFilename(filePath) || 'application/octet-stream';
		if (!isUpdate) resource.title = basename(filePath);
		resource.file_extension = safeFileExtension(fileExtension(filePath));

		const targetPath = Resource.fullPath(resource);
		await fsDriver.copy(filePath, targetPath);

		// Only title and id are honoured from defaultProps.
		if ('title' in defaultProps) resource.title = defaultProps.title;

		if (!(await fsDriver.waitTillExists(targetPath))) throw new Error(`Resource file was not created: ${targetPath}`);

		resource.size = (await fsDriver.stat(targetPath)).size;

		const saveOptions: { isNew: boolean; userSideValidation?: boolean } = { isNew: !isUpdate };
		if (userSideValidation) saveOptions.userSideValidation = true;

		if (!isUpdate) return Resource.save(resource, saveOptions);

		const tempPath = `${targetPath}.tmp`;
		await fsDriver.move(targetPath, tempPath);
		resource = await Resource.save(resource, saveOptions);
		await Resource.updateResourceBlobContent(resource.id, tempPath);
		await fsDriver.remove(tempPath);
		return resource;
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
	// Return null so KeychainServiceDriverNode reports itself unsupported.
	shim.keytar = ((): any => null);

	if (options.restartApp) {
		shim.restartApp = () => options.restartApp();
	}
}
