import { Buffer } from 'buffer';
import FsDriverBase, { Stat, ArchiveExtractOptions, TarOptions, ZipEntry } from './fs-driver-base';
import { TauriInvoke } from './database-driver-tauri';

interface RustStat {
	size: number;
	mtimeMs: number;
	birthtimeMs: number;
	isDirectory: boolean;
}

interface RustDirEntry extends RustStat {
	name: string;
}

const toStat = (path: string, s: RustStat): Stat => ({
	birthtime: new Date(s.birthtimeMs),
	mtime: new Date(s.mtimeMs),
	isDirectory: () => s.isDirectory,
	path,
	size: s.size,
});

const toBase64 = (content: string | Uint8Array): string => {
	if (typeof content === 'string') return Buffer.from(content, 'utf8').toString('base64');
	return Buffer.from(content).toString('base64');
};

// Filesystem driver backed by the Rust `fs_*` commands in
// packages/app-tauri/src-tauri/src/fs_ops.rs (Phase 2). Mirrors
// FsDriverNode semantics; tar/zip extraction is not implemented yet.
export default class FsDriverTauri extends FsDriverBase {

	private handles_ = new Map<number, { path: string; offset: number }>();
	private nextHandle_ = 1;
	private appendQueue_: Promise<void> = Promise.resolve();

	public constructor(private invoke_: TauriInvoke) {
		super();

		// Code such as MdToHtml copies individual driver methods onto another
		// object (e.g. `fsDriver_.exists = options.fsDriver.exists`). FsDriverNode
		// never touches `this`, so that works there; here every method goes
		// through this.call_, so bind them all to stay safe when detached.
		const self = this as unknown as Record<string, unknown>;
		for (let proto = Object.getPrototypeOf(this); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
			for (const name of Object.getOwnPropertyNames(proto)) {
				if (name === 'constructor' || Object.prototype.hasOwnProperty.call(this, name)) continue;
				if (typeof self[name] === 'function') self[name] = (self[name] as Function).bind(this);
			}
		}
	}

	private async call_<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
		try {
			return await this.invoke_(cmd, args);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`${message}`);
		}
	}

	public async appendFile(path: string, content: string, encoding = 'base64') {
		if (encoding === 'base64') {
			await this.call_('fs_append_base64', { path, contentBase64: content });
		} else {
			await this.call_('fs_append_text', { path, content });
		}
	}

	// Best-effort sync append (ENEX importer): enqueued in order, and
	// reads/writes through this driver wait for the queue to drain.
	public appendFileSync(path: string, content: string): void {
		this.appendQueue_ = this.appendQueue_
			.then(async (): Promise<void> => {
				await this.call_('fs_append_text', { path, content });
			})
			.catch((): void => undefined);
	}

	public async writeFile(path: string, content: string | Uint8Array, encoding = 'base64') {
		await this.appendQueue_;
		if (encoding === 'buffer') {
			await this.call_('fs_write_base64', { path, contentBase64: toBase64(content as Uint8Array) });
		} else if (encoding === 'base64') {
			await this.call_('fs_write_base64', { path, contentBase64: content as string });
		} else {
			await this.call_('fs_write_text', { path, content: content as string });
		}
	}

	public async remove(_path: string) {
		await this.call_('fs_remove_recursive', { path: _path });
	}

	public async move(source: string, dest: string) {
		await this.call_('fs_move', { source, dest });
	}

	public exists(path: string) {
		return this.call_<boolean>('fs_exists', { path });
	}

	public async mkdir(path: string) {
		await this.call_('fs_mkdir_all', { path });
		if (!(await this.exists(path))) throw new Error(`Could not create directory: ${path}`);
	}

	public async stat(path: string): Promise<Stat> {
		const stat = await this.call_<RustStat | null>('fs_stat', { path });
		return stat ? toStat(path, stat) : null;
	}

	public async setTimestamp(path: string, timestampDate: Date | number) {
		const mtimeMs = timestampDate instanceof Date ? timestampDate.getTime() : timestampDate;
		await this.call_('fs_set_timestamp', { path, mtimeMs });
	}

	public async readDirStats(path: string, options: { recursive?: boolean } = null) {
		const recursive = !!options?.recursive;
		const entries = await this.call_<RustDirEntry[]>('fs_read_dir', { path });
		const output: Stat[] = [];
		for (const entry of entries) {
			output.push(toStat(entry.name, entry));
			if (recursive && entry.isDirectory) {
				const subStats = await this.readDirStats(`${path}/${entry.name}`, options);
				for (const sub of subStats) {
					sub.path = `${entry.name}/${sub.path}`;
					output.push(sub);
				}
			}
		}
		return output;
	}

	public async open(path: string, mode: string | number) {
		const modeStr = typeof mode === 'string' ? mode : '';
		if (modeStr.includes('w')) {
			await this.call_('fs_write_base64', { path, contentBase64: '' });
		} else if (modeStr.includes('a')) {
			await this.call_('fs_append_base64', { path, contentBase64: '' });
		}
		const handle = this.nextHandle_++;
		this.handles_.set(handle, { path, offset: 0 });
		return handle;
	}

	public async close(handle: number) {
		this.handles_.delete(handle);
	}

	public async readFile(path: string, encoding = 'utf8'): Promise<any> {
		await this.appendQueue_;
		if (encoding === 'Buffer' || encoding === 'buffer') {
			const base64 = await this.call_<string>('fs_read_base64', { path });
			return new Uint8Array(Buffer.from(base64, 'base64'));
		}
		if (encoding === 'base64') {
			return this.call_('fs_read_base64', { path });
		}
		return this.call_('fs_read_text', { path });
	}

	public async copy(source: string, dest: string) {
		await this.call_('fs_copy', { source, dest });
	}

	public async chmod(source: string, mode: string | number) {
		await this.call_('fs_chmod', { path: source, mode: typeof mode === 'string' ? parseInt(mode, 8) : mode });
	}

	public async unlink(path: string) {
		await this.call_('fs_unlink', { path });
	}

	public async readFileChunk(handle: number, length: number, encoding = 'base64') {
		const entry = this.handles_.get(handle as unknown as number);
		if (!entry) throw new Error(`Unknown file handle: ${handle}`);
		const base64 = await this.call_<string>('fs_read_chunk', { path: entry.path, offset: entry.offset, length });
		if (!base64) return null;
		entry.offset += Buffer.from(base64, 'base64').length;
		if (encoding === 'base64') return base64;
		if (encoding === 'ascii') return Buffer.from(base64, 'base64').toString('latin1');
		throw new Error(`Unsupported encoding: ${encoding}`);
	}

	public resolve(...pathComponents: string[]) {
		// Minimal absolute-path resolution suitable for the desktop
		// (profile/resource paths are already absolute at call sites).
		const joined = pathComponents.filter(Boolean).join('/');
		return joined.replace(/\/+/g, '/');
	}

	public async md5File(path: string): Promise<string> {
		return this.call_('fs_md5', { path });
	}

	public async tarExtract(_options: TarOptions) {
		throw new Error('tarExtract is not implemented in the Tauri FS driver yet (Phase 6)');
	}

	public async tarCreate(_options: TarOptions, _filePaths: string[]) {
		throw new Error('tarCreate is not implemented in the Tauri FS driver yet (Phase 6)');
	}

	public async zipExtract(_options: ArchiveExtractOptions): Promise<ZipEntry[]> {
		throw new Error('zipExtract is not implemented in the Tauri FS driver yet (Phase 6)');
	}
}
