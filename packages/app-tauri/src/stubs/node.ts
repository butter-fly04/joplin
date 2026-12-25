// Generic Node-builtin stub for the Tauri renderer bundle (Phase 2).
// Importing a builtin must not crash module evaluation (lib/app code
// imports fs/os/http/... at top level in places), but *calling* most of
// it throws a clear Phase 2 error instead of silently misbehaving.
// Real implementations arrive per-feature in Phases 3-6.

const notAvailable = (name: string) => (..._args: any[]): never => {
	throw new Error(`Node builtin '${name}' is not available in the Tauri renderer yet (Phase 2 stub)`);
};

const makeFn = (name: string) => {
	const fn: any = (...args: any[]) => notAvailable(name)(...args);
	fn.__stubName = name;
	return fn;
};

// ---- events ------------------------------------------------------------
export class EventEmitter {
	private listeners_: Map<string, Function[]>;

	// Legacy-style inheritance (for example xml2js's CoffeeScript helper)
	// inherits EventEmitter.prototype without calling this constructor. Node's
	// EventEmitter tolerates that by creating its listener map lazily, so do
	// the same here instead of relying on a class field initializer.
	private getListeners_(): Map<string, Function[]> {
		if (!this.listeners_) this.listeners_ = new Map();
		return this.listeners_;
	}

	public on(event: string, handler: Function) {
		const listeners = this.getListeners_();
		const list = listeners.get(event) ?? [];
		list.push(handler);
		listeners.set(event, list);
		return this;
	}
	public addListener(event: string, handler: Function) {
		return this.on(event, handler);
	}
	public once(event: string, handler: Function) {
		const wrapper = (...args: any[]) => {
			this.off(event, wrapper);
			(handler as any).apply(this, args);
		};
		return this.on(event, wrapper);
	}
	public off(event: string, handler?: Function) {
		const listeners = this.getListeners_();
		if (!handler) listeners.delete(event);
		else listeners.set(event, (listeners.get(event) ?? []).filter((h) => h !== handler));
		return this;
	}
	public removeListener(event: string, handler?: Function) {
		return this.off(event, handler);
	}
	public removeAllListeners(event?: string) {
		const listeners = this.getListeners_();
		if (event) listeners.delete(event);
		else listeners.clear();
		return this;
	}
	public emit(event: string, ...args: any[]) {
		// Copy first: `once` wrappers remove themselves while we iterate.
		// Like Node's EventEmitter, invoke listeners with `this` set to the
		// emitter (xml2js and other legacy listeners rely on it).
		const list = [...(this.getListeners_().get(event) ?? [])];
		for (const h of list) (h as any).apply(this, args);
		return list.length > 0;
	}
	public listeners(event: string) {
		return [...(this.getListeners_().get(event) ?? [])];
	}
	public rawListeners(event: string) {
		return this.listeners(event);
	}
	public eventNames() {
		return [...this.getListeners_().keys()];
	}
	public getMaxListeners() {
		return 10;
	}
	public prependListener(event: string, handler: Function) {
		const listeners = this.getListeners_();
		listeners.set(event, [handler, ...(listeners.get(event) ?? [])]);
		return this;
	}
	public setMaxListeners(_n: number) {
		return this;
	}
	public listenerCount(event: string) {
		return (this.getListeners_().get(event) ?? []).length;
	}
}

// ---- os ------------------------------------------------------------------
const bridgeData = () => (globalThis as any).__joplinTauriBridgeData;
export const homedir = (): string => bridgeData()?.homeDir ?? '';
export const platform = (): string => bridgeData()?.platform ?? 'linux';
export const arch = (): string => bridgeData()?.arch ?? '';
export const tmpdir = (): string => bridgeData()?.tmpDir ?? '/tmp';
export const hostname = (): string => '';
export const userInfo = () => ({ username: '', uid: -1, gid: -1, shell: '', homedir: homedir() });
export const cpus = () => [{ model: '' }];
export const release = () => '';
export const type = () => 'Tauri';
export const totalmem = () => 0;
export const freemem = () => 0;
export const networkInterfaces = () => ({} as any);
export const EOL = '\n';

// ---- fs / fs-extra -------------------------------------------------------
const fsNames = [
	'readFile', 'readFileSync', 'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync',
	'readdir', 'readdirSync', 'stat', 'statSync', 'lstat', 'lstatSync', 'existsSync',
	'createReadStream', 'createWriteStream', 'mkdir', 'mkdirSync', 'mkdirp', 'ensureDir',
	'remove', 'unlink', 'unlinkSync', 'copy', 'move', 'moveSync', 'rename', 'renameSync',
	'chmod', 'chmodSync', 'utimes', 'utimesSync', 'readlink', 'realpath', 'realpathSync',
	'truncate', 'watch', 'open', 'openSync', 'close', 'closeSync', 'read', 'write',
	'readdirp', 'pathExists', 'emptyDir', 'copyFile', 'symlink', 'link',
] as const;
for (const name of fsNames) {
	(exportsLike as any)[name] = makeFn(`fs.${name}`);
}
function exportsLike() {}
// All Node builtins share this module, so fs.promises and dns.promises must
// share one `promises` export. Names that dns.promises defines resolve to the
// dns stubs; everything else is an fs.promises stub function.
(exportsLike as any).promises = new Proxy({}, {
	get: (_t, p) => (typeof p === 'string' && p in dnsPromises) ? (dnsPromises as any)[p] : makeFn(`fs.promises.${String(p)}`),
});
(exportsLike as any).constants = {};
export const readFileSync = (exportsLike as any).readFileSync;
export const writeFileSync = (exportsLike as any).writeFileSync;
export const existsSync = () => false;
export const statSync = (exportsLike as any).statSync;
export const readdirSync = (exportsLike as any).readdirSync;
export const createReadStream = (exportsLike as any).createReadStream;
export const createWriteStream = (exportsLike as any).createWriteStream;
export const promises = (exportsLike as any).promises;
export const readFile = (exportsLike as any).readFile;
export const writeFile = (exportsLike as any).writeFile;
export const appendFile = (exportsLike as any).appendFile;
export const appendFileSync = (exportsLike as any).appendFileSync;
export const readdir = (exportsLike as any).readdir;
export const stat = (exportsLike as any).stat;
export const lstat = (exportsLike as any).lstat;
export const lstatSync = (exportsLike as any).lstatSync;
export const mkdir = (exportsLike as any).mkdir;
export const mkdirSync = (exportsLike as any).mkdirSync;
export const mkdirp = (exportsLike as any).mkdirp;
export const ensureDir = (exportsLike as any).ensureDir;
export const remove = (exportsLike as any).remove;
export const unlink = (exportsLike as any).unlink;
export const unlinkSync = (exportsLike as any).unlinkSync;
export const copy = (exportsLike as any).copy;
export const move = (exportsLike as any).move;
export const moveSync = (exportsLike as any).moveSync;
export const rename = (exportsLike as any).rename;
export const renameSync = (exportsLike as any).renameSync;
export const chmod = (exportsLike as any).chmod;
export const chmodSync = (exportsLike as any).chmodSync;
export const utimes = (exportsLike as any).utimes;
export const utimesSync = (exportsLike as any).utimesSync;
export const readlink = (exportsLike as any).readlink;
export const realpath = (exportsLike as any).realpath;
export const realpathSync = (exportsLike as any).realpathSync;
export const truncate = (exportsLike as any).truncate;
export const watch = (exportsLike as any).watch;
export const open = (exportsLike as any).open;
export const openSync = (exportsLike as any).openSync;
export const close = (exportsLike as any).close;
export const closeSync = (exportsLike as any).closeSync;
export const read = (exportsLike as any).read;
export const write = (exportsLike as any).write;
export const pathExists = (exportsLike as any).pathExists;
export const emptyDir = (exportsLike as any).emptyDir;
export const copyFile = (exportsLike as any).copyFile;
export const symlink = (exportsLike as any).symlink;
export const link = (exportsLike as any).link;
export const gzip = makeFn('zlib.gzip');
export const gunzip = makeFn('zlib.gunzip');
export const deflate = makeFn('zlib.deflate');
export const inflate = makeFn('zlib.inflate');
export const createGzip = makeFn('zlib.createGzip');
export const createGunzip = makeFn('zlib.createGunzip');
export const lookup = makeFn('dns.lookup');
export const resolve = makeFn('dns.resolve');
export const resolve4 = makeFn('dns.resolve4');
export const resolve6 = makeFn('dns.resolve6');
export const setDefaultResultOrder = (_order: string) => undefined;
export const getDefaultResultOrder = () => 'verbatim';
export class Resolver extends EventEmitter {
	public setDefaultResultOrder = (_order: string) => undefined;
	public resolve = makeFn('dns.Resolver.resolve');
	public resolve4 = makeFn('dns.Resolver.resolve4');
	public resolve6 = makeFn('dns.Resolver.resolve6');
}
// Not exported: merged into the shared `promises` export above.
const dnsPromises = {
	lookup: makeFn('dns.promises.lookup'),
	resolve: makeFn('dns.promises.resolve'),
	setDefaultResultOrder,
	getDefaultResultOrder,
	Resolver,
};
export const Script = makeFn('vm.Script');
export const runInThisContext = makeFn('vm.runInThisContext');
export const compileFunction = makeFn('vm.compileFunction');

// ---- http/https/net/tls/child_process ------------------------------------
export const createServer = makeFn('http.createServer');
export const request = makeFn('http.request');
export const get = makeFn('http.get');
export const connect = makeFn('net.connect');
export const createConnection = connect;
export class Server extends EventEmitter {}
export class Socket extends EventEmitter {}
export const spawn = makeFn('child_process.spawn');
export const exec = makeFn('child_process.exec');
export const execFile = makeFn('child_process.execFile');
export const execSync = makeFn('child_process.execSync');

// ---- stream --------------------------------------------------------------
export class Stream extends EventEmitter {
	public pipe(_dest: any) {
		return _dest;
	}
	public setEncoding(_e: string) { return this; }
	public resume() { return this; }
	public pause() { return this; }
}
export class Readable extends Stream {
}
export class Writable extends Stream {
	public write(_chunk: any) { return true; }
	public end() { return this; }
}
export class Transform extends Readable {}
export class PassThrough extends Transform {}
export const pipeline = makeFn('stream.pipeline');
export const finished = makeFn('stream.finished');

// ---- util ----------------------------------------------------------------
// promisify must NOT throw at wrap time: packages such as readdirp do
// `const readdir = promisify(fs.readdir)` at module scope. Return a lazy
// function that only fails if the promisified call is actually used.
export const promisify = (fn: any) => {
	const wrapped: any = (...args: any[]) => {
		try {
			const result = fn?.(...args);
			return Promise.resolve(result);
		} catch (error) {
			return Promise.reject(error);
		}
	};
	wrapped.__stubName = 'util.promisify';
	return wrapped;
};
export const callbackify = (fn: any) => fn;
export const format = (...args: any[]) => args.map(String).join(' ');
export const inspect = (obj: any) => String(obj);
export const deprecate = (fn: any) => fn;
export const debuglog = (_section: string) => () => undefined;
export const types = { isProxy: () => false, isAnyArrayBuffer: () => false };
export const inherits = (_ctor: any, _superCtor: any) => undefined;

// ---- crypto (node) -------------------------------------------------------
export const randomBytes = (size: number) => {
	const arr = new Uint8Array(size);
	globalThis.crypto.getRandomValues(arr);
	return arr;
};
export const randomUUID = () => globalThis.crypto.randomUUID();
// Synchronous SHA-1 (the note list hashes its render dependencies with it).
// Other algorithms need a real implementation (SubtleCrypto is async-only).
function sha1(bytes: Uint8Array): Uint8Array {
	const rotl = (n: number, b: number) => (n << b) | (n >>> (32 - b));
	const len = bytes.length;
	const padded = new Uint8Array(((len + 8) >> 6 << 6) + 64);
	padded.set(bytes);
	padded[len] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(padded.length - 8, Math.floor((len * 8) / 0x100000000));
	view.setUint32(padded.length - 4, (len * 8) >>> 0);
	let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
	const w = new Array<number>(80);
	for (let off = 0; off < padded.length; off += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
		for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
		let a = h0, b = h1, c = h2, d = h3, e = h4;
		for (let i = 0; i < 80; i++) {
			let f: number, k: number;
			if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
			else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
			else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
			else { f = b ^ c ^ d; k = 0xCA62C1D6; }
			const t = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
			e = d; d = c; c = rotl(b, 30) >>> 0; b = a; a = t;
		}
		h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
	}
	const out = new Uint8Array(20);
	const outView = new DataView(out.buffer);
	[h0, h1, h2, h3, h4].forEach((h, i) => outView.setUint32(i * 4, h));
	return out;
}

export const createHash = (algorithm: string) => {
	if (algorithm.toLowerCase() !== 'sha1') throw new Error(`Node builtin 'crypto.createHash(${algorithm})' is not available in the Tauri renderer yet (Phase 2 stub)`);
	const chunks: Uint8Array[] = [];
	const hash = {
		update(data: string | Uint8Array) {
			chunks.push(typeof data === 'string' ? new TextEncoder().encode(data) : data);
			return hash;
		},
		digest(encoding?: 'hex' | 'base64') {
			const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
			let pos = 0;
			for (const c of chunks) { all.set(c, pos); pos += c.length; }
			const digest = sha1(all);
			if (encoding === 'hex') return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
			if (encoding === 'base64') return btoa(String.fromCharCode(...digest));
			return digest;
		},
	};
	return hash;
};
export const createHmac = makeFn('crypto.createHmac');
export const timingSafeEqual = (a: Uint8Array, b: Uint8Array) => {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
};

// ---- timers ---------------------------------------------------------------
export const setTimeout = globalThis.setTimeout.bind(globalThis);
export const clearTimeout = globalThis.clearTimeout.bind(globalThis);
export const setInterval = globalThis.setInterval.bind(globalThis);
export const clearInterval = globalThis.clearInterval.bind(globalThis);
export const setImmediate = (fn: Function, ...args: any[]) => globalThis.setTimeout(() => (fn as any)(...args), 0);
export const clearImmediate = (id: any) => globalThis.clearTimeout(id);

// ---- url ------------------------------------------------------------------
export const URL = globalThis.URL;
export const URLSearchParams = globalThis.URLSearchParams;
export const pathToFileURL = (p: string) => new globalThis.URL(`file://${p}`);
export const fileURLToPath = (u: any) => String(u).replace(/^file:\/\//, '');

// ---- misc ------------------------------------------------------------------
export const performance = globalThis.performance;
export class AsyncLocalStorage<T = any> {
	private store_: T | undefined;
	public run(value: T, fn: Function, ...args: any[]) {
		const prev = this.store_;
		this.store_ = value;
		try {
			return (fn as any)(...args);
		} finally {
			this.store_ = prev;
		}
	}
	public getStore() {
		return this.store_;
	}
	public enterWith(value: T) {
		this.store_ = value;
	}
	public exit(fn: Function, ...args: any[]) {
		return (fn as any)(...args);
	}
	public disable() {}
}
// ---- node:diagnostics_channel / node:util/types (undici) ------------------
export const channel = (_name: string) => ({
	publish: (..._args: any[]) => undefined,
	subscribe: (_fn: any) => undefined,
	unsubscribe: (_fn: any) => undefined,
	hasSubscribers: false,
});
export const subscribe = (_channel: any, _fn: any) => undefined;
export const unsubscribe = (_channel: any, _fn: any) => undefined;
export const hasSubscribers = (_channel: any) => false;
export const tracingChannel = (_name: string) => channel(_name);
export const isArrayBuffer = (v: any) => v instanceof ArrayBuffer;
export const isAnyArrayBuffer = (v: any) => ArrayBuffer.isView(v) || v instanceof ArrayBuffer;
export const isSharedArrayBuffer = (v: any) => v instanceof SharedArrayBuffer;
export const isBuffer = (v: any) => typeof Buffer !== 'undefined' && Buffer.isBuffer?.(v);
export const isDate = (v: any) => v instanceof Date;
export const isError = (v: any) => v instanceof Error;
export const isMap = (v: any) => v instanceof Map;
export const isSet = (v: any) => v instanceof Set;
export const isRegExp = (v: any) => v instanceof RegExp;
export const isPromise = (v: any) => !!v && typeof v.then === 'function';
export const isPrimitive = (v: any) => v === null || (typeof v !== 'object' && typeof v !== 'function');
export const isUint8Array = (v: any) => v instanceof Uint8Array;
export class Console {
	public log(..._args: any[]) {}
	public info(..._args: any[]) {}
	public warn(..._args: any[]) {}
	public error(..._args: any[]) {}
	public debug(..._args: any[]) {}
}
export const console = globalThis.console;
export const webcrypto = globalThis.crypto;
export class BlockList {
	public check(_address: string, _type?: string) {
		return false;
	}
	public addAddress(_address: string, _type?: string) {}
	public addRange(_start: string, _end: string, _type?: string) {}
	public addSubnet(_network: string, _prefix: number, _type?: string) {}
}
export const isIP = (input: string): number => {
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(input) && input.split('.').every((p) => Number(p) <= 255)) return 4;
	if (/^[0-9a-fA-F:]+$/.test(input) && input.includes(':')) return 6;
	return 0;
};
export const isIPv4 = (input: string) => isIP(input) === 4;
export const isIPv6 = (input: string) => isIP(input) === 6;
export const getCACertificates = (_type?: string): string[] => [];
export const setDefaultCACertificates = (_certs: string[]) => undefined;
const deepEqualLoose = (a: any, b: any): boolean => {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
	if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
	if (a instanceof RegExp && b instanceof RegExp) return String(a) === String(b);
	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	if (aKeys.length !== bKeys.length) return false;
	return aKeys.every((k) => deepEqualLoose(a[k], b[k]));
};
export const isDeepStrictEqual = (a: any, b: any): boolean => deepEqualLoose(a, b);
export const createInterface = makeFn('readline.createInterface');
export const parseQuery = (s: string) => Object.fromEntries(new URLSearchParams(s));
export const stringifyQuery = (o: any) => new URLSearchParams(o).toString();
export const constants = {
	signals: {
		SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGBUS: 7, SIGFPE: 8,
		SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15,
		SIGCHLD: 17, SIGCONT: 18, SIGSTOP: 19, SIGTSTP: 20, SIGTTIN: 21, SIGTTOU: 22, SIGURG: 23,
		SIGXCPU: 24, SIGXFSZ: 25, SIGVTALRM: 26, SIGPROF: 27, SIGWINCH: 28, SIGIO: 29, SIGPWR: 30,
		SIGSYS: 31,
	},
	errno: {},
	priority: {},
};
export const Worker = makeFn('worker_threads.Worker');
export { EventEmitter as defaultEmitter };

const defaultExport: any = {
	EventEmitter, homedir, platform, arch, tmpdir, hostname, userInfo, cpus, release, type,
	totalmem, freemem, networkInterfaces, EOL,
	readFileSync, writeFileSync, existsSync, statSync, readdirSync, createReadStream, createWriteStream, promises,
	createServer, request, get, connect, createConnection, Server, Socket,
	spawn, exec, execFile, execSync,
	Stream, Readable, Writable, Transform, PassThrough, pipeline, finished,
	promisify, format, inspect, deprecate, debuglog, types, inherits,
	randomBytes, randomUUID, createHash, createHmac, timingSafeEqual,
	setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate,
	URL, URLSearchParams, pathToFileURL, fileURLToPath,
	performance, AsyncLocalStorage, createInterface, parseQuery, stringifyQuery, constants, Worker,
};
for (const name of fsNames) defaultExport[name] = (exportsLike as any)[name];
export default defaultExport;
