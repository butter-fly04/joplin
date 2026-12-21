// Phase 2 execa stub. `@joplin/utils/index` re-exports execCommand,
// which imports execa at module scope. Real execa evaluates human-signals
// against os.constants.signals at import time and needs child_process to
// run anything. Spawning processes from the renderer is out of scope for
// Phase 2, so calls reject with a clear error instead of breaking boot.
type ExecaArgs = any[];

const unavailable = (command?: string) =>
	new Error(`execCommand/execa is not available in the Tauri renderer yet (Phase 2)${command ? ` (command: ${command})` : ''}`);

const execa: any = (command?: string, _args?: ExecaArgs, _options?: any) => Promise.reject(unavailable(command));
execa.sync = (command?: string) => {
	throw unavailable(command);
};
execa.command = execa;
execa.execa = execa;
execa.execaSync = execa.sync;
execa.execaCommand = execa;
execa.execaCommandSync = execa.sync;
execa.default = execa;

export const execaSync = execa.sync;
export const execaCommand = execa;
export default execa;
