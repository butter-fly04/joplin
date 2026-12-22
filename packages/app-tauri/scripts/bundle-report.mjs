// Prints which packages contribute most to the renderer bundle.
// Usage: JOPLIN_TAURI_ANALYZE=1 npm run build:renderer && node scripts/bundle-report.mjs [topN]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const meta = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../dist/meta.json'), 'utf8'));
const out = Object.values(meta.outputs).find(o => o.entryPoint) ?? Object.values(meta.outputs)[0];
const groups = new Map();
for (const [file, info] of Object.entries(out.inputs)) {
	let key;
	const nm = file.lastIndexOf('node_modules/');
	if (nm >= 0) {
		const rest = file.slice(nm + 'node_modules/'.length).split('/');
		key = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
	} else {
		const m = file.match(/^packages\/([^/]+)\/([^/]+)/);
		key = m ? `packages/${m[1]}/${m[2]}` : file.split('/').slice(0, 2).join('/');
	}
	groups.set(key, (groups.get(key) ?? 0) + info.bytesInOutput);
}
const total = [...groups.values()].reduce((a, b) => a + b, 0);
const top = Number(process.argv[2] ?? 40);
console.log(`total bundled: ${(total / 1048576).toFixed(1)} MB`);
for (const [k, v] of [...groups.entries()].sort((a, b) => b[1] - a[1]).slice(0, top)) {
	console.log(`${(v / 1024).toFixed(0).padStart(7)} KB  ${((v / total) * 100).toFixed(1).padStart(5)}%  ${k}`);
}
