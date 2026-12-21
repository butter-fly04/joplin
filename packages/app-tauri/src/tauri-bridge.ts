// Tauri implementation of the Electron `Bridge` surface used by
// app-desktop renderer code (see packages/app-desktop/bridge.ts).
// Phase 2 implements boot + core paths; shell extras (dialogs, global
// shortcuts, multi-window, clipper) are explicit no-op stubs here and
// implemented in Phase 4 — see TAURI_MIGRATION_PLAN.md §8.
import { invoke } from '@tauri-apps/api/core';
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

	public async showSaveDialog(_options?: any) {
		// TODO(Phase 4): tauri-plugin-dialog.
		console.warn('showSaveDialog is not implemented in the Tauri bridge yet (Phase 4)');
		return null;
	}

	public async showOpenDialog(_options?: any) {
		console.warn('showOpenDialog is not implemented in the Tauri bridge yet (Phase 4)');
		return [];
	}

	public showErrorMessageBox(message: string) {
		// eslint-disable-next-line no-alert
		globalThis.alert?.(message);
		return 0;
	}

	public showConfirmMessageBox(message: string) {
		// eslint-disable-next-line no-alert
		return globalThis.confirm?.(message) ?? false;
	}

	public showMessageBox(message: string, _options: any = {}) {
		// eslint-disable-next-line no-alert
		globalThis.alert?.(message);
		return 0;
	}

	public showInfoMessageBox(message: string) {
		// eslint-disable-next-line no-alert
		globalThis.alert?.(message);
		return 0;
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
		// eslint-disable-next-line no-alert
		if (globalThis.confirm?.(`Unknown file type\n\n"${ext}" could be dangerous. Open anyway?`)) {
			await invoke('open_external', { urlOrPath: fullPath });
		}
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

	public updateGlobalHotkey(_accelerator: string) {
		console.warn('Global hotkeys are not implemented in the Tauri bridge yet (Phase 4)');
	}

	public unregisterGlobalHotkey() {}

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
		const closeWindow = () => {
			void getCurrentWindow().close().catch(() => globalThis.close());
		};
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
			initialCallbackUrl: () => null,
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
			// Tray support arrives in Phase 4.
			trayShown: () => false,
			createTray: (_contextMenu: any) => undefined,
			destroyTray: () => undefined,
			accessibilitySupportEnabled: false,
			setAccessibilitySupportEnabled: () => undefined,
			name: 'joplin-desktop',
			logFilePath: this.logFilePath_,
		};
	}
}
