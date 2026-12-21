// Phase 2 chokidar stub.
//
// lib/services/ResourceEditWatcher and lib/services/ExternalEditWatcher
// import chokidar at module load. Real chokidar pulls in readdirp, which
// calls util.promisify(fs.readdir) at module scope and therefore cannot
// even be evaluated in a WebView. Filesystem event watching (external
// note/resource editing) is out of scope for Phase 2, so we expose the
// small surface those services use (watch/on/add/unwatch/close) as a
// no-op watcher: the app boots, "open with external editor" simply does
// not fire change events.
//
// Replacing this with a real implementation means moving watching into
// Rust (notify crate) and emitting Tauri events — Phase 3/4 work.

type Handler = (...args: any[]) => void;

export class FSWatcher {
	private handlers = new Map<string, Handler[]>();
	private watched = new Set<string>();

	public constructor(paths: string | string[] = []) {
		for (const path of (Array.isArray(paths) ? paths : [paths])) {
			if (path) this.watched.add(path);
		}
	}

	public on(event: string, handler: Handler) {
		const list = this.handlers.get(event) ?? [];
		list.push(handler);
		this.handlers.set(event, list);
		return this;
	}

	public once(event: string, handler: Handler) {
		const wrapper: Handler = (...args: any[]) => {
			this.off(event, wrapper);
			handler(...args);
		};
		return this.on(event, wrapper);
	}

	public off(event: string, handler?: Handler) {
		if (!handler) {
			this.handlers.delete(event);
		} else {
			this.handlers.set(event, (this.handlers.get(event) ?? []).filter((h) => h !== handler));
		}
		return this;
	}

	public add(paths: string | string[]) {
		for (const path of (Array.isArray(paths) ? paths : [paths])) {
			if (path) this.watched.add(path);
		}
		return this;
	}

	public unwatch(paths: string | string[]) {
		for (const path of (Array.isArray(paths) ? paths : [paths])) {
			this.watched.delete(path);
		}
		return this;
	}

	public getWatched(): Record<string, string[]> {
		const result: Record<string, string[]> = {};
		for (const path of this.watched) {
			const idx = path.lastIndexOf('/');
			const dir = idx >= 0 ? path.slice(0, idx) : '.';
			const name = idx >= 0 ? path.slice(idx + 1) : path;
			result[dir] = [...(result[dir] ?? []), name];
		}
		return result;
	}

	public async close(): Promise<void> {
		this.watched.clear();
		this.handlers.clear();
	}
}

export const watch = (paths: string | string[], _options?: Record<string, unknown>) => new FSWatcher(paths);

export default { watch, FSWatcher };
