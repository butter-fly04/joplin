// Minimal POSIX-flavoured `path` stub for the Tauri renderer bundle.
// Joplin's own path-utils handles most separator logic; this covers the
// direct `path.join/resolve/basename/...` imports in app/lib code.
// Windows separator handling is a known Phase 2 limitation (R10).

const isAbsolute = (p: string) => p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p);

const normalize = (p: string): string => {
	const isAbs = isAbsolute(p);
	const parts: string[] = [];
	for (const part of p.split(/[\\/]+/)) {
		if (!part || part === '.') continue;
		if (part === '..') {
			if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
			else if (!isAbs) parts.push('..');
			continue;
		}
		parts.push(part);
	}
	const joined = parts.join('/');
	if (isAbs) return `/${joined}`;
	return joined || '.';
};

const join = (...components: string[]): string => {
	const parts = components.filter((c) => typeof c === 'string' && c.length > 0);
	if (!parts.length) return '.';
	return normalize(parts.join('/'));
};

const cwd = (): string => {
	const data = (globalThis as any).__joplinTauriBridgeData;
	return data?.profileDir || '/';
};

const resolve = (...components: string[]): string => {
	let result = '';
	for (const component of components) {
		if (!component) continue;
		if (isAbsolute(component)) result = component;
		else result = result ? `${result}/${component}` : component;
	}
	if (!isAbsolute(result)) result = `${cwd()}/${result}`;
	return normalize(result);
};

const basename = (p: string, ext?: string): string => {
	const trimmed = p.replace(/[\\/]+$/, '');
	const base = trimmed.split(/[\\/]/).pop() || '';
	if (ext && base.endsWith(ext)) return base.slice(0, -ext.length);
	return base;
};

const dirname = (p: string): string => {
	const normalized = normalize(p);
	const idx = normalized.lastIndexOf('/');
	if (idx < 0) return '.';
	if (idx === 0) return '/';
	return normalized.slice(0, idx);
};

const extname = (p: string): string => {
	const base = basename(p);
	const idx = base.lastIndexOf('.');
	return idx > 0 ? base.slice(idx) : '';
};

const relative = (from: string, to: string): string => {
	const fromParts = normalize(from).split('/').filter(Boolean);
	const toParts = normalize(to).split('/').filter(Boolean);
	let i = 0;
	while (i < fromParts.length && i < toParts.length && fromParts[i] === toParts[i]) i++;
	const ups = Array(fromParts.length - i).fill('..');
	return [...ups, ...toParts.slice(i)].join('/') || '.';
};

const parse = (p: string) => ({
	root: isAbsolute(p) ? '/' : '',
	dir: dirname(p),
	base: basename(p),
	ext: extname(p),
	name: basename(p, extname(p)),
});

const format = (obj: any): string => join(obj.dir || obj.root || '', obj.base || `${obj.name || ''}${obj.ext || ''}`);

const pathStub: any = {
	join,
	resolve,
	normalize,
	basename,
	dirname,
	extname,
	relative,
	isAbsolute,
	parse,
	format,
	sep: '/',
	delimiter: ':',
	cwd,
};
pathStub.posix = pathStub;
pathStub.win32 = pathStub;

export default pathStub;
export const { join: joinNamed, resolve: resolveNamed, normalize: normalizeNamed, basename: basenameNamed, dirname: dirnameNamed, extname: extnameNamed, relative: relativeNamed, isAbsolute: isAbsoluteNamed, parse: parseNamed, format: formatNamed, sep, delimiter } = pathStub;
export { joinNamed as join, resolveNamed as resolve, normalizeNamed as normalize, basenameNamed as basename, dirnameNamed as dirname, extnameNamed as extname, relativeNamed as relative, isAbsoluteNamed as isAbsolute, parseNamed as parse, formatNamed as format };
