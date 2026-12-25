// Replacement for app-desktop's services/electron-context-menu in the Tauri
// bundle (Phase 4). Shows Cut/Copy/Paste (+ spell-checker items) for plain
// <input>/<textarea> fields, driven by the same options app.ts passes to
// electron-context-menu. The editors (CodeMirror / TinyMCE) build their own
// menus through the webContents 'context-menu' event instead.
//
// app-desktop/app.ts loads this with a CommonJS `require(...)` and calls the
// result directly, so it must be `module.exports = fn` (an ESM `export default`
// would make require() return `{ default: fn }`).
import { Menu, MenuItem, onContextMenuEvent, ContextMenuParams } from './menu';
import { copySelectionToClipboard, cutSelectionToClipboard, pasteToFocusedElement } from './edit-actions';

interface Options {
	clipboard?: { readText: ()=> string | Promise<string> };
	shouldShowMenu?: (event: unknown, params: ContextMenuParams)=> boolean;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- electron-context-menu's action/props types are internal
	menu?: (actions: any, props: any)=> any[];
}

const electronContextMenuStub = (options: Options) => {
	onContextMenuEvent((event, params) => {
		if (options?.shouldShowMenu && !options.shouldShowMenu(event, params)) return;

		const hasSelection = !!params.selectionText;
		const run = (action: ()=> Promise<void>) => () => {
			void action().catch((error) => console.warn('Context menu action failed', error));
		};
		const actions = {
			cut: () => new MenuItem({ label: 'Cut', enabled: hasSelection, accelerator: 'CommandOrControl+X', click: run(cutSelectionToClipboard) }),
			copy: () => new MenuItem({ label: 'Copy', enabled: hasSelection, accelerator: 'CommandOrControl+C', click: run(copySelectionToClipboard) }),
			paste: () => new MenuItem({
				label: 'Paste',
				accelerator: 'CommandOrControl+V',
				// document.execCommand('paste') is disabled in WebKitGTK, so read
				// the system clipboard through the Rust plugin and insert it into
				// the focused field. options.clipboard remains accepted for the
				// electron-context-menu API shape but is no longer used here.
				click: run(pasteToFocusedElement),
			}),
			separator: () => new MenuItem({ type: 'separator' }),
		};

		const items = options?.menu ? options.menu(actions, params) : [actions.cut(), actions.copy(), actions.paste()];
		const menu = new Menu();
		for (const item of items) menu.append(item instanceof MenuItem ? item : new MenuItem(item));
		menu.popup({ x: params.x, y: params.y });
	});
};

module.exports = electronContextMenuStub;
