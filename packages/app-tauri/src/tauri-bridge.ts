// Tauri implementation of the Electron `Bridge` surface used by
// app-desktop renderer code (see packages/app-desktop/bridge.ts).
// Phase 2 implements boot + core paths; shell extras (dialogs, global
// shortcuts, multi-window, clipper) are explicit no-op stubs here and
// implemented in Phase 4 — see TAURI_MIGRATION_PLAN.md §8.
import * as nativeDialogs from './dialogs';
import { invoke } from '@tauri-apps/api/core';
import { isCallbackUrl } from '../../lib/callbackUrlUtils';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Menu, MenuItem, makeWindowStub, nativeImage } from './stubs/electron';
import isSafeToOpen from '../../app-desktop/utils/isSafeToOpen';

export interface TauriBridgeData {
	homeDir: string;
	appDataDir: string;
	exePath: string;
	argv: string[];
	platform: string;
	arch: string;
	profileDir: string;
	rootProfileDir: string;
	altInstanceId: string;
	env: string;
	locale: string;
	tmpDir: string;
}

const allowedExternalProtocols = ['http:', 'https:', 'mailto:', 'joplin:'];

export default class TauriBridge {

	public Menu = Menu;
	public MenuItem = MenuItem;
	public autoUploadCrashDumps = false;
	public extraAllowedOpenExtensions: string[] = [];

	private data_: TauriBridgeData;
	private mainWindow_: any = makeWindowStub();
	private onAllowedExtensionsChangeListener_: (newExtensions: string[]) => void = () => undefined;
	private logFilePath_ = '';

	public constructor(data: TauriBridgeData) {
		this.data_ = data;
	}

	public appId() {
		return 'net.cozic.joplin-desktop';
	}

	public appName() {
		return 'joplin-desktop';
	}

	public rootProfileDir() {
		return this.data_.rootProfileDir;
	}

	public env() {
		return this.data_.env;
	}

	public processArgv() {
		return this.data_.argv;
	}

	public altInstanceId() {
		return this.data_.altInstanceId;
	}

	public electronIsDev() {
		return this.data_.env === 'dev';
	}

	public getLocale = () => {
		return this.data_.locale;
	};

	public setLocale(_locale: string) {
		// lib setLocale is called on the lib side; nothing native to do.
	}

	public setLogFilePath(path: string) {
		this.logFilePath_ = path;
	}

	public setOnAllowedExtensionsChangeListener(listener: (newExtensions: string[]) => void) {
		this.onAllowedExtensionsChangeListener_ = listener;
	}

	public buildDir() {
		return this.data_.appDataDir;
	}

	public vendorDir() {
		return 'vendor';
	}

	public setEnableUnresponsiveCheck(_enabled: boolean) {}

	public async captureException(_error: unknown) {}

	public setupContextMenu(_spellCheckerMenuItemsHandler?: any) {
		// Custom JS context menus arrive in Phase 4.
	}

	public mainWindow() {
		return this.mainWindow_;
	}

	public activeWindow() {
		return this.mainWindow_;
	}

	public windowById(_id: number) {
		return this.mainWindow_;
	}

	public switchToWindow(_windowId: number) {
		void getCurrentWindow().setFocus().catch(() => undefined);
	}

	public switchToMainWindow() {
		this.switchToWindow(0);
	}

	public setZoomFactor(zoom: number) {
		(document.body.style as any).zoom = String(zoom);
	}

	public newBrowserWindow(_options: any) {
		// Secondary/plugin windows arrive in Phase 4/5.
		return makeWindowStub();
	}

	public windowSetSize(_width: number, _height: number) {}

	public openDevTools() {}
	public closeDevTools() {}

	public showItemInFolder(fullPath: string) {
		const parent = fullPath.slice(0, Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\')));
		void invoke('open_external', { urlOrPath: parent }).catch(() => undefined);
	}

	private lastSelectedPaths_: { file: string; directory: string } = { file: '', directory: '' };

	public async showSaveDialog(options: any = {}) {
		if (!('defaultPath' in options) && this.lastSelectedPaths_.file) options.defaultPath = this.lastSelectedPaths_.file;
		const { filePath } = await nativeDialogs.showSaveDialog(options);
		if (filePath) this.lastSelectedPaths_.file = filePath;
		return filePath || undefined;
	}

	public async showOpenDialog(options: any = {}) {
		const kind = options.properties?.includes('openDirectory') ? 'directory' : 'file';
		if (!('defaultPath' in options) && this.lastSelectedPaths_[kind]) options.defaultPath = this.lastSelectedPaths_[kind];
		const { filePaths } = await nativeDialogs.showOpenDialog(options);
		if (filePaths.length) {
			const first = filePaths[0];
			this.lastSelectedPaths_[kind] = first.slice(0, Math.max(first.lastIndexOf('/'), first.lastIndexOf('\\')));
		}
		return filePaths;
	}

	// Joplin's message-box API is synchronous (Electron's showMessageBoxSync), and
	// callers branch on the returned button index immediately. A native Tauri
	// dialog is async, so these use the WebView's blocking alert/confirm, which
	// cannot show custom button labels. A single button is alert(); with two,
	// OK maps to index 0 and Cancel to 1; with more, each non-last button is
	// offered in turn and the last one acts as cancel.
	private showSyncMessageBox_(message: string, buttons: string[]): number {
		/* eslint-disable no-alert */
		if (buttons.length <= 1) {
			globalThis.alert?.(message);
			return 0;
		}
		if (buttons.length === 2) return (globalThis.confirm?.(message) ?? false) ? 0 : 1;
		for (let i = 0; i < buttons.length - 1; i++) {
			if (globalThis.confirm?.(`${message}\n\n${buttons[i]}?`)) return i;
		}
		return buttons.length - 1;
		/* eslint-enable no-alert */
	}

	public showErrorMessageBox(message: string, options: any = null) {
		return this.showSyncMessageBox_(message, options?.buttons ?? ['OK']);
	}

	public showConfirmMessageBox(message: string, options: any = null) {
		return this.showSyncMessageBox_(message, options?.buttons ?? ['OK', 'Cancel']) === 0;
	}

	public showMessageBox(message: string, options: any = {}) {
		const defaults = options.type === 'error' || options.type === 'info' ? ['OK'] : ['OK', 'Cancel'];
		return this.showSyncMessageBox_(message, options.buttons ?? defaults);
	}

	public showInfoMessageBox(message: string, options: any = {}) {
		return this.showSyncMessageBox_(message, options.buttons ?? ['OK']) === 0;
	}

	public async openExternal(url: string) {
		const protocol = new URL(url).protocol;
		if (protocol === 'file:') {
			await this.openItem(url);
		} else if (!allowedExternalProtocols.includes(protocol)) {
			console.warn(`Bridge: openExternal: rejected URL with disallowed scheme "${protocol}"`);
			return;
		} else {
			await invoke('open_external', { urlOrPath: url });
		}
	}

	public async openItem(fullPath: string) {
		if (fullPath.startsWith('file:/')) {
			fullPath = decodeURIComponent(fullPath.replace(/^file:\/\//, ''));
		}
		const exists = await invoke<boolean>('fs_exists', { path: fullPath }).catch(() => false);
		if (!exists) return 'Path does not exist.';
		let safe = false;
		try {
			safe = await isSafeToOpen(fullPath);
		} catch {
			safe = false;
		}
		const ext = fullPath.slice(fullPath.lastIndexOf('.')).toLowerCase();
		if (safe || this.extraAllowedOpenExtensions.includes(ext)) {
			await invoke('open_external', { urlOrPath: fullPath });
			return '';
		}
		// Same three choices as the Electron build (cancel / learn more / open).
		const { response } = await nativeDialogs.showMessageBox({
			title: 'Unknown file type',
			message: `Joplin doesn't recognise the ${ext} extension. Opening this file could be dangerous. What would you like to do?`,
			type: 'warning',
			buttons: ['Cancel', 'Learn more', 'Open it'],
		});
		if (response === 1) {
			await invoke('open_external', { urlOrPath: 'https://joplinapp.org/help/apps/attachments#unknown-filetype-warning' });
			return 'Learn more shown';
		}
		if (response !== 2) return 'Cancelled by user';
		await invoke('open_external', { urlOrPath: fullPath });
		return '';
	}

	public screen() {
		return {
			getPrimaryDisplay: () => ({
				id: 1,
				scaleFactor: 1,
				workAreaSize: { width: 1920, height: 1040 },
				workArea: { x: 0, y: 0, width: 1920, height: 1040 },
				size: { width: 1920, height: 1080 },
				bounds: { x: 0, y: 0, width: 1920, height: 1080 },
			}),
			getAllDisplays: () => [],
			getCursorScreenPoint: () => ({ x: 0, y: 0 }),
			getDisplayNearestPoint: () => ({
				id: 1,
				scaleFactor: 1,
				workAreaSize: { width: 1920, height: 1040 },
				size: { width: 1920, height: 1080 },
				bounds: { x: 0, y: 0, width: 1920, height: 1080 },
			}),
			on: () => undefined,
		};
	}

	public shouldUseDarkColors() {
		return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
	}

	public addEventListener(name: string, fn: () => void) {
		if (name === 'nativeThemeUpdated') {
			globalThis.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', fn);
		}
	}

	public appLaunchCommand(_env: string, _altInstanceId = '') {
		return { execPath: this.data_.exePath, args: [] as string[] };
	}

	public async launchAltAppInstance(_env: string) {
		console.warn('launchAltAppInstance is not implemented in the Tauri bridge yet (Phase 4)');
	}

	public async launchMainAppInstance(_env: string) {
		console.warn('launchMainAppInstance is not implemented in the Tauri bridge yet (Phase 4)');
	}

	public async restart() {
		await invoke('app_restart').catch((error) => console.warn('restart failed', error));
	}

	public createImageFromPath(path: string) {
		return nativeImage.createFromPath(path);
	}

	public menuPopupFromTemplate(_template: any[]) {
		console.warn('menuPopupFromTemplate is not implemented in the Tauri bridge yet (Phase 4)');
	}

	private registeredGlobalHotkey_ = '';

	public updateGlobalHotkey(accelerator: string) {
		if (accelerator === this.registeredGlobalHotkey_) return;
		this.registeredGlobalHotkey_ = accelerator;
		invoke('global_hotkey_set', { accelerator }).catch((error) => {
			// Typically an invalid accelerator, or a session without global shortcut
			// support (e.g. Wayland): don't keep claiming it is registered.
			this.registeredGlobalHotkey_ = '';
			console.warn(`Bridge: Failed to register global shortcut "${accelerator}":`, error);
		});
	}

	public unregisterGlobalHotkey() {
		this.registeredGlobalHotkey_ = '';
		void invoke('global_hotkey_clear').catch(() => undefined);
	}

	public safeStorage = {
		isEncryptionAvailable: () => false,
		encryptString: (_plainText: string): string => {
			throw new Error('safeStorage is not available in the Tauri bridge yet (Phase 4)');
		},
		decryptString: (_cipherText: string): string => {
			throw new Error('safeStorage is not available in the Tauri bridge yet (Phase 4)');
		},
		getSelectedStorageBackend: () => 'unknown',
	};

	public clipboardApi = {
		write: async (data: { text?: string; html?: string; image?: { array: Uint8Array; type: string } }) => {
			if (data.html && globalThis.ClipboardItem) {
				try {
					await globalThis.navigator.clipboard.write([
						new ClipboardItem({
							'text/html': new Blob([data.html], { type: 'text/html' }),
							'text/plain': new Blob([data.text ?? ''], { type: 'text/plain' }),
						}),
					]);
					return;
				} catch {
					// Fall through to plain-text write.
				}
			}
			if (data.text) await globalThis.navigator.clipboard.writeText(data.text);
		},
		read: async (options: { text?: boolean; html?: boolean; image?: boolean }) => {
			let text = '';
			try {
				text = await globalThis.navigator.clipboard.readText();
			} catch {
				// Permission or format unavailable.
			}
			let image: { array: Uint8Array; type: string } | undefined;
			if (options.image) {
				try {
					const items = await globalThis.navigator.clipboard.read();
					for (const item of items) {
						if (item.types.includes('image/png')) {
							const blob = await item.getType('image/png');
							image = { array: new Uint8Array(await blob.arrayBuffer()), type: 'image/png' };
							break;
						}
					}
				} catch {
					// Image clipboard read unavailable on this WebView.
				}
			}
			return {
				formats: ['text/plain'],
				text: options.text ? text : undefined,
				html: options.html ? text : undefined,
				image,
			};
		},
	};

	public electronApp(): any {
		const data = this.data_;
		const appStub: any = {
			name: 'joplin-desktop',
			isPackaged: true,
			getPath: (name: string) => {
				if (name === 'exe') return data.exePath;
				if (name === 'home') return data.homeDir;
				if (name === 'userData' || name === 'appData') return data.appDataDir;
				return data.profileDir;
			},
			getAppPath: () => data.appDataDir,
			getLocale: () => data.locale,
			on: () => appStub,
			once: () => appStub,
			quit: () => undefined,
			relaunch: () => undefined,
			exit: () => undefined,
			setAsDefaultProtocolClient: () => true,
			requestSingleInstanceLock: () => true,
			hasSingleInstanceLock: () => true,
		};
		// Quit really exits; the window's close button only hides to the tray
		// while the tray icon is shown (handled in Rust).
		const closeWindow = () => {
			void invoke('app_exit').catch(() => globalThis.close());
		};
		let trayHandlers: (()=> void)[] = [];
		let trayListenerStarted = false;
		let trayIsShown = false;
		// Attachments and note-viewer files are served by the Rust
		// `joplin-content://` handler (src-tauri/src/content_protocol.rs),
		// which only reads paths registered here. The calls are fire-and-forget
		// because the Electron interface is synchronous.
		const ignoreError = () => undefined;
		const allowFile = (path: string) => {
			void invoke('content_allow_file', { path }).catch(ignoreError);
			return {
				remove: () => {
					void invoke('content_remove_file', { path }).catch(ignoreError);
				},
			};
		};
		let mediaAccessKey: string | null = null;
		const contentProtocolHandler: any = {
			allowReadAccessToDirectory: (path: string) => {
				void invoke('content_allow_dir', { path }).catch(ignoreError);
			},
			allowReadAccessToFile: allowFile,
			allowReadAccessToFiles: (paths: string[]) => {
				const handles = paths.map(allowFile);
				return { remove: () => handles.forEach(h => h.remove()) };
			},
			setMediaAccessEnabled: (enabled: boolean) => {
				if (enabled) {
					if (!mediaAccessKey) {
						const bytes = crypto.getRandomValues(new Uint8Array(24));
						mediaAccessKey = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
					}
				} else {
					mediaAccessKey = null;
				}
				void invoke('content_set_media_key', { key: mediaAccessKey }).catch(ignoreError);
			},
			getMediaAccessKey: () => mediaAccessKey,
		};
		const pluginProtocolHandler: any = {
			registerContentScript: (id: string, _js: string) => ({
				uri: `joplin-content://plugin/${id}`,
				revoke: () => undefined,
			}),
		};
		return {
			electronApp: () => appStub,
			// Used by MainScreen to handle a joplin:// URL the app was launched with.
			initialCallbackUrl: () => data.argv.find(arg => isCallbackUrl(arg)) ?? null,
			buildDir: () => data.appDataDir,
			env: () => data.env,
			processArgv: () => data.argv,
			isReady: () => true,
			quit: closeWindow,
			quitWithSyncCheck: closeWindow,
			exit: closeWindow,
			hide: () => {
				void getCurrentWindow().hide().catch(() => undefined);
			},
			handleAppFailure: (message: string, _canIgnore: boolean) => {
				console.error(message);
				globalThis.alert?.(`Fatal error:\n${message}\n\nLog: ${data.profileDir}/log.txt`);
				return undefined;
			},
			mainProcessLogFilePath: () => `${data.profileDir}/main-log.txt`,
			initializeAutoUpdaterService: () => undefined,
			ipcServerStarted: () => false,
			sendCrossAppIpcMessage: async () => [],
			registerPluginWindow: () => undefined,
			getContentProtocolHandler: () => contentProtocolHandler,
			getPluginProtocolHandler: () => pluginProtocolHandler,
			trayShown: () => trayIsShown,
			createTray: (contextMenu: Menu) => {
				const items = contextMenu.items.filter((i: any) => i.visible !== false);
				trayHandlers = items.map((i: any) => () => i.click?.(i, null, {}));
				if (!trayListenerStarted) {
					trayListenerStarted = true;
					void listen<number>('tray-menu-click', e => trayHandlers[e.payload]?.());
				}
				trayIsShown = true;
				invoke('tray_set', {
					items: items.map((i: any) => ({ label: (i.label ?? '').replace(/&(?!&)/g, ''), separator: i.type === 'separator' })),
					tooltip: 'Joplin',
					dev: false,
				}).catch((error) => {
					trayIsShown = false;
					console.warn('Cannot create tray icon', error);
				});
			},
			destroyTray: () => {
				trayIsShown = false;
				void invoke('tray_destroy').catch(() => undefined);
			},
			accessibilitySupportEnabled: false,
			setAccessibilitySupportEnabled: () => undefined,
			name: 'joplin-desktop',
			logFilePath: this.logFilePath_,
		};
	}
}
