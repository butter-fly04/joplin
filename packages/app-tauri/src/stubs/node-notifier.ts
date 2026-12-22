// `node-notifier` replacement: shows a native desktop notification through the
// Rust `notify_show` command (tauri-plugin-notification).
import { invoke } from '@tauri-apps/api/core';

type NotifyCallback = (error: Error | null, response: unknown) => void;

export const notify = (options: Record<string, unknown>, callback?: NotifyCallback) => {
	const title = String(options.title ?? '');
	const body = String(options.message ?? options.body ?? '');
	invoke('notify_show', { title, body })
		.then(() => callback?.(null, 'shown'))
		.catch(error => callback?.(error instanceof Error ? error : new Error(String(error)), null));
};

export default { notify };
