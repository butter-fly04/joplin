// Tauri-backed `fs` / `fs-extra` stub for the renderer bundle (Phase 2).
//
// A WebView has no synchronous filesystem access, so the async API is
// implemented on top of the Rust `fs_*` commands (Tauri invoke), while
// synchronous calls throw a clear Phase 2 error. Boot-path code in
// BaseApplication was already moved to shim.fsDriver() (async). Any
// remaining sync fs call will surface as a fatal error we can fix at
// the call site.
import { invoke } from '@tauri-apps/api/core';
import { Buffer } from 'buffer';

type T = any;

const notAvailable = (name: string) => (..._args: any[]): never => {
	throw new Error(`Sync fs API '${name}' is not available in the Tauri renderer yet (Phase 2). Use shim.fsDriver() (async) instead.`);
};

const syncStub = (name: string) => {
	const fn: T = notAvailable(name);
	fn.__stubName = name;
	return fn;
};

const toFsError = (path: string, error: unknown): Error => {
	const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
	const err: T = new Error(`${raw} (${path})`);
	if (/no such file|not found/i.test(raw)) err.code = 'ENOENT';
	else if (/permission denied/i.test(raw)) err.code = 'EACCES';
	else if (/already exists/i.test(raw)) err.code = 'EEXIST';
	else if (/is a directory/i.test(raw)) err.code = 'EISDIR';
	else if (/not a directory/i.test(raw)) err.code = 'ENOTDIR';
	return err;
};

const call = async <R>(cmd: string, args: Record<string, unknown>, path: string): Promise<R> => {
	try {
		return await invoke<R>(cmd, args);
	} catch (error) {
		throw toFsError(path, error);
	}
};

const encodingOf = (options: T): string | null => {
	if (typeof options === 'string') return options;
	if (options && typeof options === 'object' && typeof options.encoding === 'string') return options.encoding;
	return null;
};

const isUtf8 = (encoding: string | null) => {
	if (!encoding) return true;
	const e = encoding.toLowerCase();
	return e === 'utf8' || e === 'utf-8';
};

const toBase64 = (data: string | Uint8Array, encoding: string | null): string => {
	if (typeof data === 'string') {
		if (encoding && encoding.toLowerCase() === 'base64') return data;
		if (encoding && encoding.toLowerCase() === 'hex') return Buffer.from(data, 'hex').toString('base64');
		if (encoding && encoding.toLowerCase() === 'latin1') return Buffer.from(data, 'latin1').toString('base64');
		return Buffer.from(data, 'utf8').toString('base64');
	}
	return Buffer.from(data).toString('base64');
};

// ---- async fs API ---------------------------------------------------------
const exists = (path: string): Promise<boolean> => invoke<boolean>('fs_exists', { path });
const pathExists = exists;

const mkdirp = async (path: string): Promise<string> => {
	await call('fs_mkdir_all', { path }, path);
	return path;
};
const ensureDir = mkdirp;

const mkdir = async (path: string, options?: T): Promise<string | undefined> => {
	await call('fs_mkdir_all', { path }, path);
	return options?.recursive ? path : undefined;
};

const readFile = async (path: string, options?: T): Promise<T> => {
	const encoding = encodingOf(options);
	if (isUtf8(encoding)) {
		return call<string>('fs_read_text', { path }, path);
	}
	const base64 = await call<string>('fs_read_base64', { path }, path);
	if (encoding && encoding.toLowerCase() === 'base64') return base64;
	const buf = Buffer.from(base64, 'base64');
	if (encoding && encoding.toLowerCase() === 'hex') return buf.toString('hex');
	if (encoding && encoding.toLowerCase() === 'latin1') return buf.toString('latin1');
	return buf;
};

const writeFile = async (path: string, data: string | Uint8Array, options?: T): Promise<void> => {
	const encoding = encodingOf(options);
	if (typeof data === 'string' && isUtf8(encoding)) {
		await call('fs_write_text', { path, content: data }, path);
	} else {
		await call('fs_write_base64', { path, contentBase64: toBase64(data, encoding) }, path);
	}
};

const appendFile = async (path: string, data: string | Uint8Array, options?: T): Promise<void> => {
	const encoding = encodingOf(options);
	if (typeof data === 'string' && isUtf8(encoding)) {
		await call('fs_append_text', { path, content: data }, path);
	} else {
		await call('fs_append_base64', { path, contentBase64: toBase64(data, encoding) }, path);
	}
};

const unlink = async (path: string): Promise<void> => {
	await call('fs_unlink', { path }, path);
};

const remove = async (path: string): Promise<void> => {
	await call('fs_remove_recursive', { path }, path);
};
const rm = remove;
const rmdir = remove;

const emptyDir = async (path: string): Promise<void> => {
	await remove(path);
	await mkdirp(path);
};

const readdir = async (path: string, options?: T): Promise<T[]> => {
	const entries = await call<T[]>('fs_read_dir', { path }, path);
	if (options && (options === true || options.withFileTypes)) {
		return entries.map((e) => ({
			name: e.name,
			isDirectory: () => !!e.isDirectory,
			isFile: () => !e.isDirectory,
			isSymbolicLink: () => false,
		}));
	}
	return entries.map((e) => e.name);
};

const toStat = (path: string, s: T): T => ({
	path,
	size: s.size,
	mtimeMs: s.mtimeMs,
	mtime: new Date(s.mtimeMs),
	birthtimeMs: s.birthtimeMs,
	birthtime: new Date(s.birthtimeMs),
	ctimeMs: s.mtimeMs,
	ctime: new Date(s.mtimeMs),
	atimeMs: s.mtimeMs,
	atime: new Date(s.mtimeMs),
	isDirectory: () => !!s.isDirectory,
	isFile: () => !s.isDirectory,
	isSymbolicLink: () => false,
});

const stat = async (path: string): Promise<T> => {
	const s = await call<T | null>('fs_stat', { path }, path);
	if (!s) throw toFsError(path, 'ENOENT: no such file or directory');
	return toStat(path, s);
};
const lstat = stat;

const copy = async (source: string, dest: string): Promise<void> => {
	await call('fs_copy', { source, dest }, source);
};
const cp = copy;
const copyFile = copy;

const move = async (source: string, dest: string): Promise<void> => {
	await call('fs_move', { source, dest }, source);
};
const rename = move;

const chmod = async (path: string, mode: number | string): Promise<void> => {
	const numeric = typeof mode === 'string' ? parseInt(mode, 8) : mode;
	await call('fs_chmod', { path, mode: numeric }, path);
};

const utimes = async (path: string, atime: Date | number, mtime: Date | number): Promise<void> => {
	const toMs = (v: Date | number) => (v instanceof Date ? v.getTime() : v);
	await call('fs_set_timestamp', { path, mtimeMs: toMs(mtime ?? atime) }, path);
};

const access = async (path: string): Promise<void> => {
	if (!(await exists(path))) throw toFsError(path, 'ENOENT: no such file or directory');
};

const realpath = async (path: string): Promise<string> => path;

const mkdtemp = async (prefix: string): Promise<string> => {
	const suffix = Math.random().toString(36).slice(2, 10);
	const path = `${prefix}${suffix}`;
	await mkdirp(path);
	return path;
};

const outputFile = async (path: string, data: string | Uint8Array, options?: T): Promise<void> => {
	await writeFile(path, data, options);
};

const outputJson = async (path: string, obj: T, options?: T): Promise<void> => {
	await writeFile(path, `${JSON.stringify(obj, null, options?.spaces ?? 2)}\n`, 'utf8');
};
const writeJson = outputJson;

const readJson = async (path: string, options?: T): Promise<T> => {
	const text = await readFile(path, 'utf8');
	return JSON.parse(text, options?.reviver);
};

const watch = (_path: string, _options?: T) => ({
	on: () => undefined,
	once: () => undefined,
	off: () => undefined,
	close: () => undefined,
});

// ---- sync API (throws) ----------------------------------------------------
const syncNames = [
	'existsSync', 'readFileSync', 'writeFileSync', 'appendFileSync', 'readdirSync',
	'statSync', 'lstatSync', 'fstatSync', 'mkdirSync', 'mkdirpSync', 'ensureDirSync',
	'pathExistsSync', 'removeSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'copySync',
	'copyFileSync', 'moveSync', 'renameSync', 'realpathSync', 'readlinkSync',
	'chmodSync', 'utimesSync', 'openSync', 'closeSync', 'readSync', 'writeSync',
	'createReadStream', 'createWriteStream', 'createReadStreamSync',
] as const;

const syncFunctions: Record<string, T> = {};
for (const name of syncNames) syncFunctions[name] = syncStub(`fs.${name}`);

const constants = {
	F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1,
	COPYFILE_EXCL: 1, COPYFILE_FICLONE: 2, COPYFILE_FICLONE_FORCE: 4,
	O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_TRUNC: 512, O_APPEND: 1024,
};

const asyncApi: Record<string, T> = {
	exists, pathExists, mkdirp, ensureDir, mkdir, readFile, writeFile, appendFile,
	unlink, remove, rm, rmdir, emptyDir, readdir, stat, lstat, copy, cp, copyFile,
	move, rename, chmod, utimes, access, realpath, mkdtemp, outputFile, outputJson,
	writeJson, readJson, watch,
};

const promises = {
	readFile, writeFile, appendFile, unlink, rm, rmdir, mkdir, readdir, stat, lstat,
	copyFile, cp, rename, chmod, utimes, access, realpath, mkdtemp, constants,
};

export {
	exists, pathExists, mkdirp, ensureDir, mkdir, readFile, writeFile, appendFile,
	unlink, remove, rm, rmdir, emptyDir, readdir, stat, lstat, copy, cp, copyFile,
	move, rename, chmod, utimes, access, realpath, mkdtemp, outputFile, outputJson,
	writeJson, readJson, watch, promises, constants,
};

export const existsSync = syncFunctions.existsSync;
export const readFileSync = syncFunctions.readFileSync;
export const writeFileSync = syncFunctions.writeFileSync;
export const appendFileSync = syncFunctions.appendFileSync;
export const readdirSync = syncFunctions.readdirSync;
export const statSync = syncFunctions.statSync;
export const lstatSync = syncFunctions.lstatSync;
export const mkdirSync = syncFunctions.mkdirSync;
export const mkdirpSync = syncFunctions.mkdirpSync;
export const ensureDirSync = syncFunctions.ensureDirSync;
export const pathExistsSync = syncFunctions.pathExistsSync;
export const removeSync = syncFunctions.removeSync;
export const rmSync = syncFunctions.rmSync;
export const unlinkSync = syncFunctions.unlinkSync;
export const copySync = syncFunctions.copySync;
export const moveSync = syncFunctions.moveSync;
export const realpathSync = syncFunctions.realpathSync;
export const chmodSync = syncFunctions.chmodSync;
export const utimesSync = syncFunctions.utimesSync;
export const openSync = syncFunctions.openSync;
export const closeSync = syncFunctions.closeSync;
export const createReadStream = syncFunctions.createReadStream;
export const createWriteStream = syncFunctions.createWriteStream;

const defaultExport: T = {
	...asyncApi,
	...syncFunctions,
	promises,
	constants,
};

export default defaultExport;
