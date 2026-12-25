// Rust-backed HTTP client for the Tauri renderer.
//
// The WebView's fetch() enforces CORS, but Joplin's sync targets
// (WebDAV/Nextcloud, etc.) and plugin repositories do not send
// Access-Control-Allow-Origin for tauri://localhost. Electron was not affected
// because shim-init-node ran fetch in the Node main process, where CORS does
// not apply. tauri-plugin-http performs requests in Rust (reqwest) instead;
// the capability in src-tauri/capabilities/default.json restricts it to
// http/https URLs.

import { fetch as pluginFetch } from '@tauri-apps/plugin-http';

const toPluginOptions = (options: any = null) => {
	const output: any = {};
	if (!options) return output;

	if (options.method !== undefined) output.method = options.method;
	if (options.headers !== undefined) output.headers = options.headers;
	if (options.body !== undefined && options.body !== null) output.body = options.body;
	if (options.signal !== undefined) output.signal = options.signal;

	// Joplin uses `maxRedirects` (fetchBlob); the plugin calls it `maxRedirections`.
	const maxRedirections = options.maxRedirects ?? options.maxRedirections;
	if (maxRedirections !== undefined) output.maxRedirections = maxRedirections;

	// In the Node shim, `timeout` bounds connecting via the HTTP agent. The
	// plugin exposes that as `connectTimeout` (milliseconds).
	if (options.timeout !== undefined && options.timeout !== null) {
		output.connectTimeout = options.timeout;
	}

	// Mirrors `net.ignoreTlsErrors` (NODE_TLS_REJECT_UNAUTHORIZED=0 in Electron)
	// for WebDAV servers using self-signed certificates.
	if (options.ignoreTlsErrors) {
		output.danger = {
			acceptInvalidCerts: true,
			acceptInvalidHostnames: true,
		};
	}

	return output;
};

export const nativeFetch = async (url: string, options: any = null): Promise<Response> => {
	try {
		return await pluginFetch(url, toPluginOptions(options));
	} catch (error) {
		if (error instanceof Error) throw error;
		// Tauri serializes Rust command errors to plain strings (for example
		// "url not allowed on the configured scope" or a reqwest error).
		throw new Error(typeof error === 'string' ? error : JSON.stringify(error));
	}
};
