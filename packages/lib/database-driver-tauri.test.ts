import { TauriDatabaseDriver } from './database-driver-tauri';

describe('TauriDatabaseDriver', () => {

	const makeDriver = (responder: (cmd: string, args: any) => any) => {
		const calls: [string, any][] = [];
		const invoke = async (cmd: string, args?: any) => {
			calls.push([cmd, args]);
			return responder(cmd, args);
		};
		return { driver: new TauriDatabaseDriver(invoke as any), calls };
	};

	test('open/selectOne/selectAll/exec map to db_* commands', async () => {
		const { driver, calls } = makeDriver((cmd) => {
			if (cmd === 'db_select_one') return { id: 'n1', title: 'Hello' };
			if (cmd === 'db_select_all') return [{ id: 'n1' }, { id: 'n2' }];
			return null;
		});

		await driver.open({ name: '/profile/database.sqlite' });
		expect(calls[0]).toEqual(['db_open', { name: '/profile/database.sqlite' }]);

		const one = await driver.selectOne('SELECT id, title FROM notes WHERE id = ?', ['n1']);
		expect(one).toEqual({ id: 'n1', title: 'Hello' });
		expect(calls[1]).toEqual(['db_select_one', { sql: 'SELECT id, title FROM notes WHERE id = ?', params: ['n1'] }]);

		const all = await driver.selectAll('SELECT id FROM notes');
		expect(all).toEqual([{ id: 'n1' }, { id: 'n2' }]);
		expect(calls[2][1].params).toEqual([]);

		await driver.exec('UPDATE notes SET title = ?', ['New']);
		expect(calls[3][0]).toBe('db_exec');

		await driver.execBatch([{ sql: 'INSERT INTO notes VALUES (?)', params: [1] }, { sql: 'DELETE FROM notes' }]);
		expect(calls[4]).toEqual(['db_exec_batch', {
			statements: [
				{ sql: 'INSERT INTO notes VALUES (?)', params: [1] },
				{ sql: 'DELETE FROM notes', params: [] },
			],
		}]);
	});

	test('selectOne converts a null row to undefined and bytes to arrays', async () => {
		const { driver, calls } = makeDriver(() => null);
		const row = await driver.selectOne('SELECT data FROM t WHERE data = ?', [new Uint8Array([1, 2, 3]) as any]);
		expect(row).toBeUndefined();
		expect(calls[0][1].params).toEqual([[1, 2, 3]]);
	});

	test('busy errors are tagged SQLITE_BUSY for JoplinDatabase retry logic', async () => {
		const { driver } = makeDriver(() => {
			throw new Error('database is locked');
		});
		await expect(driver.selectOne('SELECT 1')).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
	});

	test('deleteDatabase closes and unlinks db + sidecar files', async () => {
		const { driver, calls } = makeDriver(() => null);
		await driver.deleteDatabase({ name: '/p/database.sqlite' });
		const unlinks = calls.filter(([cmd]) => cmd === 'fs_unlink').map(([, args]) => args.path);
		expect(unlinks).toEqual(['/p/database.sqlite', '/p/database.sqlite-wal', '/p/database.sqlite-shm']);
	});

	test('unsupported operations throw instead of silently succeeding', async () => {
		const { driver } = makeDriver(() => null);
		await expect(driver.loadExtension('/some/ext.so')).rejects.toThrow(/not available/);
		expect(() => driver.lastInsertId()).toThrow('NOT IMPLEMENTED');
		await expect(driver.selectOne('SELECT ?', { named: 1 } as any)).rejects.toThrow(/named parameters/);
	});
});
