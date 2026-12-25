// Minimal `electron` module stub for the Tauri renderer bundle (Phase 2).
// Only the surface imported by renderer code is provided; most of it is
// inert until the corresponding Phase 4/5 work replaces it with real
// Tauri implementations. The Electron bundle does not use this file.

import * as nativeDialogs from '../dialogs';
import { onContextMenuEvent, offContextMenuEvent, setMenuBarVisibility } from './menu';
import { readClipboardText, writeClipboardText } from '../native-clipboard';
import {
	copySelectionToClipboard,
	cutSelectionToClipboard,
	deleteEdit,
	pasteToFocusedElement,
	redoEdit,
	replaceMisspellingInFocused,
	selectAllInFocused,
	undoEdit,
} from './edit-actions';

type Handler = (...args: any[]) => void;

const handlers = new Map<string, Set<Handler>>();

// Delivers a message as if the Electron main process had sent it with
// `webContents.send(channel, ...args)`.
export const emitIpc = (channel: string, ...args: any[]) => {
	for (const handler of Array.from(handlers.get(channel) ?? [])) handler({}, ...args);
};

export const ipcRenderer = {
	on(channel: string, handler: Handler) {
		if (!handlers.has(channel)) handlers.set(channel, new Set());
		handlers.get(channel)!.add(handler);
		return ipcRenderer;
	},
	once(channel: string, handler: Handler) {
		ipcRenderer.on(channel, handler);
		return ipcRenderer;
	},
	off(channel: string, handler?: Handler) {
		const set = handlers.get(channel);
		if (set) {
			if (handler) set.delete(handler);
			else set.clear();
		}
		return ipcRenderer;
	},
	removeListener(channel: string, handler?: Handler) {
		return ipcRenderer.off(channel, handler);
	},
	removeAllListeners(channel?: string) {
		if (channel) handlers.delete(channel);
		else handlers.clear();
		return ipcRenderer;
	},
	send(_channel: string, ..._args: any[]) {},
	sendSync(_channel: string, ..._args: any[]) {
		return null;
	},
	sendTo(_id: number, _channel: string, ..._args: any[]) {},
	invoke: async (_channel: string, ..._args: any[]) => null,
	postMessage(_channel: string, _message: any, _transfer?: any[]) {},
};

// Real in-page implementation (Phase 4): see ./menu.ts.
export { Menu, MenuItem } from './menu';

// SpellCheckerServiceDriverNative uses webContents.session; spell-checking is
// not available in the Tauri WebView, so every call is a no-op.
const makeSpellCheckerSession = (): any => ({
	availableSpellCheckerLanguages: [],
	setSpellCheckerLanguages: () => undefined,
	setSpellCheckerEnabled: () => undefined,
	getSpellCheckerLanguages: () => [],
	addWordToSpellCheckerDictionary: () => false,
});

const makeWebContents = (): any => ({
	session: makeSpellCheckerSession(),
	once: () => undefined,
	// 'context-menu' is synthesized from DOM contextmenu events (menu.ts);
	// other Electron webContents events don't exist in the Tauri WebView.
	on: (event: string, listener: any) => {
		if (event === 'context-menu') onContextMenuEvent(listener);
	},
	prependListener: (event: string, listener: any) => {
		if (event === 'context-menu') onContextMenuEvent(listener);
	},
	off: (event: string, listener: any) => {
		if (event === 'context-menu') offContextMenuEvent(listener);
	},
	removeListener: (event: string, listener: any) => {
		if (event === 'context-menu') offContextMenuEvent(listener);
	},
	send: () => undefined,
	setZoomFactor: () => undefined,
	// Electron's native editing commands. Paste/copy/cut go through the Rust
	// clipboard plugin: WebKitGTK disables the Web Clipboard read API and
	// execCommand('paste'), so the default DOM commands cannot work here.
	paste: () => {
		void pasteToFocusedElement().catch((error) => console.error('webContents.paste failed', error));
	},
	copy: () => {
		void copySelectionToClipboard().catch((error) => console.error('webContents.copy failed', error));
	},
	cut: () => {
		void cutSelectionToClipboard().catch((error) => console.error('webContents.cut failed', error));
	},
	undo: () => undoEdit(),
	redo: () => redoEdit(),
	selectAll: () => selectAllInFocused(),
	delete: () => deleteEdit(),
	replaceMisspelling: (suggestion: string) => replaceMisspellingInFocused(suggestion),
	openDevTools: () => undefined,
	closeDevTools: () => undefined,
	isDestroyed: () => true,
	getZoomFactor: () => 1,
});

export const makeWindowStub = (): any => {
	const target: any = {
		webContents: makeWebContents(),
		id: 1,
		isDestroyed: () => true,
		isVisible: () => true,
		isFocused: () => true,
		isMinimized: () => false,
		setMenuBarVisibility: (visible: boolean) => setMenuBarVisibility(visible),
		setAutoHideMenuBar: () => undefined,
	};
	return new Proxy(target, {
		get(t, prop) {
			if (prop === 'then') return undefined;
			if (prop in t) return t[prop];
			if (typeof prop === 'string') return () => undefined;
			return undefined;
		},
	});
};

export class BrowserWindow {
	public static getFocusedWindow() {
		return null;
	}
	public static fromId(_id: number) {
		return makeWindowStub();
	}
	public static fromWebContents(_wc: any) {
		return makeWindowStub();
	}
	public static getAllWindows() {
		return [];
	}
	public constructor(_options?: any) {
		return makeWindowStub();
	}
}

const fakeImage = () => ({
	toPNG: () => new Uint8Array(),
	toJPEG: (_quality?: number) => new Uint8Array(),
	toDataURL: () => 'data:image/png;base64,',
	getSize: () => ({ width: 0, height: 0 }),
	getBounds: () => ({ x: 0, y: 0, width: 0, height: 0 }),
	resize: () => fakeImage(),
	crop: () => fakeImage(),
	isEmpty: () => true,
});

export const nativeImage = {
	createFromPath: (_path: string) => fakeImage(),
	createFromBuffer: (_buffer: Uint8Array) => fakeImage(),
	createFromDataURL: (_dataUrl: string) => fakeImage(),
	createEmpty: () => fakeImage(),
};

export class NativeImage {}

export const webUtils = {
	getPathForFile: (_file: File) => '',
};

export const net = {
	fetch: (input: any, init?: any) => fetch(input, init),
	request: () => {
		throw new Error('electron.net.request is not available in the Tauri renderer (Phase 6)');
	},
};

export const protocol = {
	registerSchemesAsPrivileged: (_schemes: any[]) => undefined,
	handle: (_scheme: string, _handler: any) => undefined,
	registerBufferProtocol: () => undefined,
	registerFileProtocol: () => undefined,
	registerHttpProtocol: () => undefined,
	registerStreamProtocol: () => undefined,
	unregisterProtocol: () => undefined,
	isProtocolHandled: async () => false,
};

export const dialog = {
	// Electron's signatures are (window?, options); the window is irrelevant here.
	showOpenDialog: async (a?: any, b?: any) => nativeDialogs.showOpenDialog(b ?? a),
	showSaveDialog: async (a?: any, b?: any) => nativeDialogs.showSaveDialog(b ?? a),
	showMessageBox: async (a?: any, b?: any) => nativeDialogs.showMessageBox(b ?? a),
	showErrorBox: (_title: string, content: string) => {
		globalThis.alert?.(content);
	},
};

export const shell = {
	openExternal: async (url: string) => {
		globalThis.open?.(url, '_blank');
	},
	openPath: async (_path: string) => '',
	showItemInFolder: (_path: string) => undefined,
};

export const clipboard = {
	writeText: async (text: string) => {
		await writeClipboardText(text);
	},
	readText: async () => readClipboardText(),
	write: async (_data: any) => undefined,
	read: async (_format?: string) => '',
	availableFormats: async () => ['text/plain'],
};

const appStub: any = {
	name: 'joplin-desktop',
	isPackaged: true,
	getPath: (_name: string) => '',
	getAppPath: () => '',
	getLocale: () => globalThis.navigator?.language ?? 'en',
	getAppMetrics: () => [],
	on: () => appStub,
	once: () => appStub,
	quit: () => undefined,
	relaunch: () => undefined,
	setAsDefaultProtocolClient: () => true,
	requestSingleInstanceLock: () => true,
	hasSingleInstanceLock: () => true,
	exit: () => undefined,
};

export const app = appStub;

export const safeStorage = {
	isEncryptionAvailable: () => false,
	getSelectedStorageBackend: () => 'unknown',
	encryptString: (_plainText: string) => {
		throw new Error('safeStorage is not available in the Tauri renderer (Phase 4)');
	},
	decryptString: (_cipherText: Uint8Array) => {
		throw new Error('safeStorage is not available in the Tauri renderer (Phase 4)');
	},
	setUsePlainTextEncryption: (_use: boolean) => undefined,
};

export const nativeTheme = {
	shouldUseDarkColors: () => globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
	on: (_event: string, _handler: Handler) => undefined,
	themeSource: 'system',
};

export const screen = {
	getPrimaryDisplay: () => ({
		id: 1,
		scaleFactor: 1,
		workAreaSize: { width: 1920, height: 1040 },
		size: { width: 1920, height: 1080 },
	}),
	getAllDisplays: () => [],
	getCursorScreenPoint: () => ({ x: 0, y: 0 }),
	on: () => undefined,
};

export class Session {}
export const session = {
	defaultSession: {
		webRequest: { onBeforeSendHeaders: () => undefined, onHeadersReceived: () => undefined },
		clearCache: async () => undefined,
	},
	fromPartition: (_partition: string) => session.defaultSession,
};

export const ipcMain = {
	on: () => undefined,
	once: () => undefined,
	handle: () => undefined,
	removeHandler: () => undefined,
};

export const contextBridge = {
	exposeInMainWorld: (_key: string, _api: any) => undefined,
};

export const globalShortcut = {
	register: (_accelerator: string, _handler: Handler) => false,
	unregister: (_accelerator: string) => undefined,
	unregisterAll: () => undefined,
	isRegistered: () => false,
};

export const systemPreferences = {
	getUserDefault: (_key: string, _type: string) => null,
};

export default {};
