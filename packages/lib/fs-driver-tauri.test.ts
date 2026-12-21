import FsDriverTauri from './fs-driver-tauri';

describe('FsDriverTauri', () => {

	const makeDriver = (responder: (cmd: string, args: any) => any) => {
		const calls: [string, any][] = [];
		const invoke = async (cmd: string, args?: any) => {
			calls.push([cmd, args]);
			return responder(cmd, args);
		};
		return { driver: new FsDriverTauri(invoke as any), calls };
	};

	test('methods keep working when detached from the driver (MdToHtml copies them onto its own object)', async () => {
		const { driver, calls } = makeDriver((cmd) => (cmd === 'fs_exists' ? true : null));
		const { exists, cacheCssToFile } = driver;
		expect(await exists('/some/file')).toBe(true);
		expect(calls[0]).toEqual(['fs_exists', { path: '/some/file' }]);
		// Inherited from FsDriverBase and uses this.exists / this.writeFile.
		const detached = { cacheCssToFile };
		const result = await detached.cacheCssToFile(['body{}']);
		expect(result.path.endsWith('.css')).toBe(true);
	});

	test('stat maps Rust stat json and passes through null for missing files', async () => {
		const { driver } = makeDriver((cmd, args) => {
			if (cmd !== 'fs_stat') return null;
			return args.path === '/exists' ? { size: 42, mtimeMs: 1000, birthtimeMs: 500, isDirectory: false } : null;
		});
		const stat = await driver.stat('/exists');
		expect(stat.size).toBe(42);
		expect(stat.mtime.getTime()).toBe(1000);
		expect(stat.birthtime.getTime()).toBe(500);
		expect(stat.isDirectory()).toBe(false);
		expect(stat.path).toBe('/exists');
		expect(await driver.stat('/missing')).toBeNull();
		expect(await driver.isDirectory('/missing')).toBe(false);
	});

	test('readDirStats returns relative paths and recurses with prefixes', async () => {
		const { driver } = makeDriver((cmd, args) => {
			if (cmd !== 'fs_read_dir') return null;
			if (args.path === '/root') {
				return [
					{ name: 'a.txt', size: 1, mtimeMs: 1, birthtimeMs: 1, isDirectory: false },
					{ name: 'sub', size: 0, mtimeMs: 1, birthtimeMs: 1, isDirectory: true },
				];
			}
			if (args.path === '/root/sub') {
				return [{ name: 'b.txt', size: 2, mtimeMs: 1, birthtimeMs: 1, isDirectory: false }];
			}
			return [];
		});
		const shallow = await driver.readDirStats('/root');
		expect(shallow.map((s) => s.path)).toEqual(['a.txt', 'sub']);
		const deep = await driver.readDirStats('/root', { recursive: true });
		expect(deep.map((s) => s.path)).toEqual(['a.txt', 'sub', 'sub/b.txt']);
	});

	test('writeFile/readFile route by encoding', async () => {
		const { driver, calls } = makeDriver((cmd) => {
			if (cmd === 'fs_read_base64') return Buffer.from('hi').toString('base64');
			if (cmd === 'fs_read_text') return 'text';
			return null;
		});
		await driver.writeFile('/a', 'hello', 'utf8');
		expect(calls[0]).toEqual(['fs_write_text', { path: '/a', content: 'hello' }]);
		await driver.writeFile('/a', new Uint8Array([104, 105]) as any, 'buffer');
		expect(calls[1][0]).toBe('fs_write_base64');
		expect(Buffer.from(calls[1][1].contentBase64, 'base64').toString()).toBe('hi');
		expect(await driver.readFile('/a', 'utf8')).toBe('text');
		expect(new TextDecoder().decode(await driver.readFile('/a', 'Buffer'))).toBe('hi');
	});

	test('open truncates on w, chunks advance offset, close invalidates handle', async () => {
		const chunks = ['AAEC', 'AwQ='];
		let chunkIndex = 0;
		const { driver, calls } = makeDriver((cmd) => {
			if (cmd === 'fs_read_chunk') return chunks[chunkIndex++] ?? '';
			return null;
		});
		const handle = await driver.open('/file', 'w');
		expect(calls[0]).toEqual(['fs_write_base64', { path: '/file', contentBase64: '' }]);
		expect(await driver.readFileChunk(handle, 3)).toBe('AAEC');
		expect(calls[1][1]).toMatchObject({ path: '/file', offset: 0, length: 3 });
		expect(await driver.readFileChunk(handle, 3)).toBe('AwQ=');
		expect(calls[2][1].offset).toBe(3);
		expect(await driver.readFileChunk(handle, 3)).toBeNull();
		await driver.close(handle);
		await expect(driver.readFileChunk(handle, 3)).rejects.toThrow(/Unknown file handle/);
	});

	test('basic ops delegate and archive ops fail loudly', async () => {
		const { driver, calls } = makeDriver((cmd) => {
			if (cmd === 'fs_md5') return 'abc123';
			if (cmd === 'fs_exists') return true;
			return null;
		});
		expect(await driver.md5File('/x')).toBe('abc123');
		expect(await driver.exists('/x')).toBe(true);
		await driver.mkdir('/x/y');
		expect(calls.map(([cmd]) => cmd)).toContain('fs_mkdir_all');
		await expect(driver.tarExtract({ file: 'x.tar', cwd: '/x' })).rejects.toThrow(/not implemented/);
		await expect(driver.zipExtract({ source: 'x.zip', extractTo: '/x' })).rejects.toThrow(/not implemented/);
	});
});
