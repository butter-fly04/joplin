// Just a convenient wrapper to get a typed bridge in TypeScript

import type { Bridge } from '../bridge';

// The Tauri desktop app (packages/app-tauri) sets __joplinTauriBridge on
// the window before importing any app code; Electron uses @electron/remote.
const tauriBridge = (globalThis as any).__joplinTauriBridge;
const remoteBridge = tauriBridge ?? require('@electron/remote').getGlobal('joplinBridge');

export default function bridge(): Bridge {
	return remoteBridge;
}
