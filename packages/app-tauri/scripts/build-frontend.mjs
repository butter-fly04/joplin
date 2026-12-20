// Bundles the skeleton frontend into dist/ (cross-platform; no shell cp).
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
mkdirSync(dist, { recursive: true });

await build({
	entryPoints: [join(root, 'src/main.ts')],
	outfile: join(dist, 'main.js'),
	bundle: true,
	platform: 'browser',
	target: 'es2022',
	format: 'iife',
});

copyFileSync(join(root, 'src/index.html'), join(dist, 'index.html'));
copyFileSync(join(root, 'src/style.css'), join(dist, 'style.css'));
console.log('frontend built ->', dist);
