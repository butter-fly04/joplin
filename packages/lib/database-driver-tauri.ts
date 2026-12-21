import DatabaseDriver, { DatabaseOpenOptions, SqlSelectParams } from './database-driver';

// The Tauri `invoke` function, injected so this driver (and its tests)
// does not depend on @tauri-apps/api being resolvable in every bundle.
export type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<any>;

// Database driver backed by the Rust `db_*` commands in
// packages/app-tauri/src-tauri/src/db.rs (Phase 2). Positional `?`
// params only; BLOB values are passed as byte arrays and returned
// as base64 strings by the Rust side.
export class TauriDatabaseDriver implements DatabaseDriver {

	public constructor(private invoke_: TauriInvoke) {}

	private toParams_(params: SqlSelectParams | null): unknown[] {
		if (params === null || params === undefined) return [];
		if (!Array.isArray(params)) {
			throw new Error('TauriDatabaseDriver: named parameters are not supported (Phase 2 limitation)');
		}
		return params.map((param: any) => {
			if (param instanceof Uint8Array) return Array.from(param);
			return param === undefined ? null : param;
		});
	}

	private wrapError_(error: any): Error {
		const wrapped: any = error instanceof Error ? error : new Error(String(error));
		if (/busy|locked/i.test(wrapped.message)) wrapped.code = 'SQLITE_BUSY';
		return wrapped;
	}

	public async open(options: DatabaseOpenOptions): Promise<void> {
		await this.invoke_('db_open', { name: options.name });
	}

	public async deleteDatabase(options: DatabaseOpenOptions): Promise<void> {
		await this.invoke_('db_close');
		for (const suffix of ['', '-wal', '-shm']) {
			try {
				await this.invoke_('fs_unlink', { path: options.name + suffix });
			} catch {
				// Best effort cleanup of sidecar files.
			}
		}
	}

	public async selectOne(sql: string, params: SqlSelectParams = null): Promise<any> {
		const row = await this.invoke_('db_select_one', { sql, params: this.toParams_(params) }).catch((error) => {
			throw this.wrapError_(error);
		});
		return row ?? undefined;
	}

	public async selectAll(sql: string, params: SqlSelectParams = null): Promise<any> {
		return this.invoke_('db_select_all', { sql, params: this.toParams_(params) }).catch((error) => {
			throw this.wrapError_(error);
		});
	}

	public async exec(sql: string, params: SqlSelectParams = null): Promise<void> {
		await this.invoke_('db_exec', { sql, params: this.toParams_(params) }).catch((error) => {
			throw this.wrapError_(error);
		});
	}

	public async execBatch(statements: { sql: string; params?: SqlSelectParams }[]): Promise<void> {
		await this.invoke_('db_exec_batch', {
			statements: statements.map((s) => ({ sql: s.sql, params: this.toParams_(s.params ?? null) })),
		}).catch((error) => {
			throw this.wrapError_(error);
		});
	}

	public async close(): Promise<void> {
		await this.invoke_('db_close');
	}

	// Database.tryCall passes driver errors through this before rethrowing.
	public sqliteErrorToJsError(error: any, sql: string = null, params: SqlSelectParams = null): Error {
		const message = error instanceof Error ? `${error.message}` : String(error);
		const parts: string[] = [message];
		if (sql) parts.push(sql);
		if (params) parts.push(JSON.stringify(params));
		const output: any = new Error(parts.join(': '));
		if (error?.code) output.code = error.code;
		return output;
	}

	public async loadExtension(_path: string): Promise<void> {
		throw new Error('Loadable SQLite extensions (sqlite-vec) are not available in the Tauri driver yet');
	}

	public lastInsertId(): number {
		throw new Error('NOT IMPLEMENTED');
	}
}
