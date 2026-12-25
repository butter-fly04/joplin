// Native system clipboard bridge for the Tauri renderer (Phase 4).
// WebKitGTK does not give web content access to navigator.clipboard.readText()
// (it fails/returns an empty string without a prompt) and disables
// document.execCommand('paste'), so every paste path in Joplin goes through
// the Rust tauri-plugin-clipboard-manager commands instead.

import { invoke } from '@tauri-apps/api/core';

const invokeClipboard = <T>(command: string, args?: Record<string, unknown>) =>
	invoke<T>(`plugin:clipboard-manager|${command}`, args);

export const readClipboardText = async (): Promise<string> => {
	try {
		return (await invokeClipboard<string>('read_text')) ?? '';
	} catch {
		// Empty clipboard (no text), plugin unavailable (browser preview), or
		// permission error: try the WebView API, and treat a failure as empty.
		try {
			return (await globalThis.navigator?.clipboard?.readText()) ?? '';
		} catch {
			return '';
		}
	}
};

export const writeClipboardText = async (text: string): Promise<void> => {
	try {
		await invokeClipboard<void>('write_text', { text, label: null });
	} catch (error) {
		if (globalThis.navigator?.clipboard?.writeText) {
			await globalThis.navigator.clipboard.writeText(text);
		} else {
			throw error;
		}
	}
};

// Writes HTML plus its plain-text fallback (one native call: on Linux, macOS
// and Windows the two representations must be set together or apps lose the
// text fallback).
export const writeClipboardHtml = async (html: string, altText: string): Promise<void> => {
	try {
		await invokeClipboard<void>('write_html', { html, altText: altText ?? '' });
	} catch (error) {
		if (globalThis.navigator?.clipboard?.writeText) {
			await globalThis.navigator.clipboard.writeText(altText ?? '');
		} else {
			throw error;
		}
	}
};
