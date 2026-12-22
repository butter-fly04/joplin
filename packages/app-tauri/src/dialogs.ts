// Native dialogs for the Tauri build (Phase 4), backed by tauri-plugin-dialog.
// The plugin's commands are invoked directly instead of through
// `@tauri-apps/plugin-dialog` so the renderer bundle needs no extra dependency.
// The option objects here are Electron's, as used by app-desktop's bridge.

import { invoke } from '@tauri-apps/api/core';

interface FileFilter { name: string; extensions: string[] }

export interface OpenOptions {
	title?: string;
	defaultPath?: string;
	filters?: FileFilter[];
	properties?: string[];
}

export interface SaveOptions {
	title?: string;
	defaultPath?: string;
	filters?: FileFilter[];
}

export interface MessageOptions {
	type?: string;
	title?: string;
	message?: string;
	detail?: string;
	buttons?: string[];
	cancelId?: number;
}

const cleanFilters = (filters?: FileFilter[]) => (filters ?? [])
	.map(f => ({ name: f.name, extensions: f.extensions.map(e => e.replace(/^\./, '')) }))
	.filter(f => f.extensions.length > 0);

export const showOpenDialog = async (options: OpenOptions = {}): Promise<{ canceled: boolean; filePaths: string[] }> => {
	const properties = options.properties ?? ['openFile'];
	const result = await invoke<string | string[] | null>('plugin:dialog|open', {
		options: {
			title: options.title,
			defaultPath: options.defaultPath || undefined,
			filters: cleanFilters(options.filters),
			directory: properties.includes('openDirectory'),
			multiple: properties.includes('multiSelections'),
			canCreateDirectories: true,
		},
	});
	const filePaths = result === null || result === undefined ? [] : Array.isArray(result) ? result : [result];
	return { canceled: filePaths.length === 0, filePaths };
};

export const showSaveDialog = async (options: SaveOptions = {}): Promise<{ canceled: boolean; filePath: string }> => {
	const result = await invoke<string | null>('plugin:dialog|save', {
		options: {
			title: options.title,
			defaultPath: options.defaultPath || undefined,
			filters: cleanFilters(options.filters),
			canCreateDirectories: true,
		},
	});
	return { canceled: !result, filePath: result ?? '' };
};

const kindFor = (type?: string) => {
	if (type === 'error') return 'error';
	if (type === 'warning') return 'warning';
	return 'info';
};

// Returns the index of the clicked button, like Electron's showMessageBox.
// The plugin supports at most three buttons; extra ones are ignored.
export const showMessageBox = async (options: MessageOptions): Promise<{ response: number; checkboxChecked: boolean }> => {
	const buttons = (options.buttons?.length ? options.buttons : ['OK']).slice(0, 3);
	const message = options.detail ? `${options.message ?? ''}\n\n${options.detail}` : (options.message ?? '');

	let pluginButtons: unknown;
	if (buttons.length === 1) pluginButtons = { OkCustom: buttons[0] };
	else if (buttons.length === 2) pluginButtons = { OkCancelCustom: [buttons[0], buttons[1]] };
	else pluginButtons = { YesNoCancelCustom: [buttons[0], buttons[1], buttons[2]] };

	const result = await invoke<string>('plugin:dialog|message', {
		title: options.title ?? 'Joplin',
		message,
		kind: kindFor(options.type),
		buttons: pluginButtons,
	});

	let response = buttons.indexOf(result);
	if (response < 0) {
		// Built-in result names (used if the platform dialog ignores custom labels).
		if (result === 'Ok' || result === 'Yes') response = 0;
		else if (result === 'No') response = 1;
		else response = options.cancelId ?? buttons.length - 1;
	}
	return { response, checkboxChecked: false };
};
