// `@electron/remote` stub for the Tauri renderer bundle (Phase 2).
// The real bridge instance is injected as window.__joplinTauriBridge by
// src/renderer.ts before any app code is imported.
import { app, BrowserWindow, Menu, MenuItem, NativeImage, dialog, nativeImage, shell } from './electron';

export const getGlobal = (name: string): any => {
	const g: any = globalThis;
	if (name === 'joplinBridge') return g.__joplinTauriBridge ?? {};
	return {};
};

export const getCurrentWindow = (): any => {
	throw new Error('@electron/remote getCurrentWindow is not available in the Tauri renderer (Phase 4)');
};

export const getCurrentWebContents = (): any => {
	throw new Error('@electron/remote getCurrentWebContents is not available in the Tauri renderer (Phase 4)');
};

export { app, BrowserWindow, Menu, MenuItem, NativeImage, dialog, nativeImage, shell };
export default {};
