// In-page implementation of Electron's `Menu` / `MenuItem` for the Tauri
// bundle (Phase 4). Joplin builds every menu (menu bar, note list, sidebar,
// editor context menus) through `bridge().Menu`, so rendering that API as DOM
// gives all of them the original structure, labels and enable/check logic.
//
// - Menu.setApplicationMenu(menu): renders a menu bar at the top of the page
//   and registers the item accelerators as keyboard shortcuts (Electron
//   dispatches these natively; the WebView has no native menu here).
// - menu.popup(): shows a context menu at the last pointer position.
// - A document-level `contextmenu` hub replaces Electron's webContents
//   'context-menu' event, which the editor hooks rely on.

import Setting from '@joplin/lib/models/Setting';
import { themeStyle } from '@joplin/lib/theme';
import { copySelectionToClipboard, cutSelectionToClipboard, pasteToFocusedElement, selectAllInFocused } from './edit-actions';

export interface ContextMenuParams {
	x: number;
	y: number;
	isEditable: boolean;
	inputFieldType: string;
	misspelledWord: string;
	dictionarySuggestions: string[];
	selectionText: string;
}

type ContextMenuListener = (event: { preventDefault: ()=> void }, params: ContextMenuParams)=> void;

const platformIsMac = () => /macintosh|mac os/i.test(navigator.userAgent);

// ---------------------------------------------------------------------------
// Accelerators
// ---------------------------------------------------------------------------

interface ParsedAccelerator {
	ctrl: boolean;
	meta: boolean;
	alt: boolean;
	shift: boolean;
	key: string; // lower-case event.key equivalent
}

const keyAliases: Record<string, string> = {
	plus: '+',
	space: ' ',
	tab: 'tab',
	backspace: 'backspace',
	delete: 'delete',
	insert: 'insert',
	return: 'enter',
	enter: 'enter',
	up: 'arrowup',
	down: 'arrowdown',
	left: 'arrowleft',
	right: 'arrowright',
	home: 'home',
	end: 'end',
	pageup: 'pageup',
	pagedown: 'pagedown',
	escape: 'escape',
	esc: 'escape',
};

export const parseAccelerator = (accelerator: string, isMac = platformIsMac()): ParsedAccelerator | null => {
	if (!accelerator) return null;
	const out: ParsedAccelerator = { ctrl: false, meta: false, alt: false, shift: false, key: '' };
	// "Ctrl++" style: a trailing "+" is the key itself.
	const parts = accelerator.replace(/\+\+$/, '+Plus').split('+');
	for (const raw of parts) {
		const part = raw.trim();
		if (!part) continue;
		const lower = part.toLowerCase();
		if (lower === 'commandorcontrol' || lower === 'cmdorctrl') {
			if (isMac) out.meta = true; else out.ctrl = true;
		} else if (lower === 'command' || lower === 'cmd' || lower === 'super' || lower === 'meta') {
			out.meta = true;
		} else if (lower === 'control' || lower === 'ctrl') {
			out.ctrl = true;
		} else if (lower === 'alt' || lower === 'option' || lower === 'altgr') {
			out.alt = true;
		} else if (lower === 'shift') {
			out.shift = true;
		} else {
			out.key = keyAliases[lower] ?? lower;
		}
	}
	return out.key ? out : null;
};

export const acceleratorMatchesEvent = (accel: ParsedAccelerator, event: KeyboardEvent): boolean => {
	let key = (event.key || '').toLowerCase();
	if (key === 'esc') key = 'escape';
	if (key !== accel.key) {
		// Digits/letters typed with Alt (macOS) or Shift can change event.key;
		// fall back to the physical key for those.
		const code = event.code || '';
		const physical = code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : '';
		if (!physical || physical !== accel.key) return false;
	}
	if (event.ctrlKey !== accel.ctrl) return false;
	if (event.metaKey !== accel.meta) return false;
	if (event.altKey !== accel.alt) return false;
	// '+', '?' etc. are produced with Shift on many layouts, so Shift can't be
	// required to match for symbol keys that aren't spelled with Shift.
	const isSymbol = !/^[a-z0-9]$/.test(accel.key) && accel.key.length === 1;
	if (!isSymbol && event.shiftKey !== accel.shift) return false;
	return true;
};

export const formatAccelerator = (accelerator: string, isMac = platformIsMac()): string => {
	if (!accelerator) return '';
	return accelerator
		.replace(/CommandOrControl|CmdOrCtrl/gi, isMac ? '⌘' : 'Ctrl')
		.replace(/\bControl\b/gi, 'Ctrl')
		.replace(/\bCommand\b|\bCmd\b/gi, '⌘')
		.replace(/\bOption\b/gi, 'Alt')
		.replace(/\bPlus\b/gi, '+')
		.replace(/\+\+$/, '++');
};

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

const execEdit = (command: string) => () => {
	try {
		document.execCommand(command);
	} catch (error) {
		console.warn(`Menu role "${command}" failed`, error);
	}
};

// Clipboard roles must not use document.execCommand('paste'): WebKitGTK
// disables it, so read/write the system clipboard through the Rust plugin.
const runEditAction = (action: ()=> Promise<void>) => () => {
	void action().catch((error) => console.warn('Menu clipboard role failed', error));
};

const roleDefaults: Record<string, { label?: string; click?: ()=> void; accelerator?: string }> = {
	undo: { label: 'Undo', click: execEdit('undo') },
	redo: { label: 'Redo', click: execEdit('redo') },
	cut: { label: 'Cut', click: runEditAction(cutSelectionToClipboard) },
	copy: { label: 'Copy', click: runEditAction(copySelectionToClipboard) },
	paste: { label: 'Paste', click: runEditAction(pasteToFocusedElement) },
	selectall: { label: 'Select All', click: () => selectAllInFocused() },
	delete: { label: 'Delete', click: execEdit('delete') },
	minimize: { label: 'Minimize', click: () => { void tauriWindowCall('minimize'); } },
	close: { label: 'Close', click: () => { void tauriWindowCall('close'); } },
	togglefullscreen: {
		label: 'Toggle Full Screen',
		click: () => {
			void tauriWindowCall('toggleFullscreen');
		},
	},
	toggledevtools: { label: 'Toggle Developer Tools' },
	quit: { label: 'Quit' },
};

const tauriWindowCall = async (action: 'minimize' | 'close' | 'toggleFullscreen') => {
	try {
		const { getCurrentWindow } = await import('@tauri-apps/api/window');
		const win = getCurrentWindow();
		if (action === 'minimize') await win.minimize();
		else if (action === 'close') await win.close();
		else await win.setFullscreen(!(await win.isFullscreen()));
	} catch (error) {
		console.warn(`Window action ${action} failed`, error);
	}
};

// Roles that only exist for the native macOS/Windows menu machinery.
const ignoredRoles = new Set(['hide', 'hideothers', 'unhide', 'help', 'windowmenu', 'services', 'front']);

// ---------------------------------------------------------------------------
// MenuItem / Menu
// ---------------------------------------------------------------------------

export class MenuItem {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors Electron's loose constructor options
	[key: string]: any;

	public enabled = true;
	public visible = true;
	public checked = false;
	public type = 'normal';
	public label = '';
	public id = '';
	public role = '';
	public accelerator = '';
	public submenu: Menu | null = null;
	public click: ((...args: unknown[])=> void) | null = null;

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors Electron's loose constructor options
	public constructor(options: any = {}) {
		Object.assign(this, options);
		if (options.submenu && !(options.submenu instanceof Menu)) {
			this.submenu = Menu.buildFromTemplate(options.submenu);
		}
		if (this.submenu && this.type === 'normal') this.type = 'submenu';
		const roleKey = (this.role || '').toLowerCase();
		const defaults = roleDefaults[roleKey];
		if (defaults) {
			if (!this.label && defaults.label) this.label = defaults.label;
			if (!this.click && defaults.click) this.click = defaults.click;
		}
	}
}

export class Menu {
	public items: MenuItem[] = [];

	private static applicationMenu_: Menu | null = null;

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors Electron's loose template type
	public static buildFromTemplate(template: any[]): Menu {
		const menu = new Menu();
		for (const options of template || []) {
			if (!options) continue;
			menu.append(options instanceof MenuItem ? options : new MenuItem(options));
		}
		return menu;
	}

	public static setApplicationMenu(menu: Menu | null) {
		Menu.applicationMenu_ = menu;
		menuBar.setMenu(menu);
	}

	public static getApplicationMenu(): Menu {
		// MenuBar's helpers expect an object even before the menu is built.
		return Menu.applicationMenu_ ?? new Menu();
	}

	public append(item: MenuItem) {
		this.items.push(item);
	}

	public insert(position: number, item: MenuItem) {
		this.items.splice(position, 0, item);
	}

	public getMenuItemById(id: string): MenuItem | null {
		const walk = (items: MenuItem[]): MenuItem | null => {
			for (const item of items) {
				if (item.id === id) return item;
				if (item.submenu) {
					const found = walk(item.submenu.items);
					if (found) return found;
				}
			}
			return null;
		};
		return walk(this.items);
	}

	// eslint-disable-next-line @typescript-eslint/no-unused-vars -- options.window is irrelevant for the in-page menu
	public popup(options: { x?: number; y?: number; callback?: ()=> void } = {}) {
		const pos = typeof options.x === 'number' && typeof options.y === 'number' ? { x: options.x, y: options.y } : lastPointer;
		showPopup(this, pos.x, pos.y, options.callback);
	}

	public closePopup() {
		closeAllPopups();
	}
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const lastPointer = { x: 20, y: 20 };

const stripMnemonic = (label: string): { text: string; mnemonic: string } => {
	let mnemonic = '';
	let text = '';
	for (let i = 0; i < label.length; i++) {
		const c = label[i];
		if (c === '&') {
			if (label[i + 1] === '&') {
				text += '&';
				i++;
			} else if (i + 1 < label.length) {
				mnemonic = mnemonic || label[i + 1].toLowerCase();
			}
		} else {
			text += c;
		}
	}
	return { text, mnemonic };
};

interface Colors {
	bg: string;
	fg: string;
	hover: string;
	hoverFg: string;
	divider: string;
	disabled: string;
	font: string;
	fontSize: string;
}

const getColors = (): Colors => {
	let theme: Record<string, string> = {};
	try {
		theme = themeStyle(Setting.value('theme')) as unknown as Record<string, string>;
	} catch (error) {
		// Settings not ready yet: fall through to defaults.
	}
	return {
		bg: theme.backgroundColor3 || theme.backgroundColor || '#ffffff',
		fg: theme.color3 || theme.color || '#222222',
		hover: theme.selectedColor2 || theme.selectedColor || '#e5e5e5',
		hoverFg: theme.color3 || theme.color || '#222222',
		divider: theme.dividerColor || '#cccccc',
		disabled: theme.colorFaded || '#999999',
		font: theme.fontFamily || 'sans-serif',
		fontSize: '13px',
	};
};

const visibleItems = (items: MenuItem[]): MenuItem[] => {
	const out: MenuItem[] = [];
	for (const item of items) {
		if (item.visible === false) continue;
		if (ignoredRoles.has((item.role || '').toLowerCase())) continue;
		if (item.type === 'submenu' && item.submenu && visibleItems(item.submenu.items).length === 0) continue;
		// Collapse leading / repeated separators.
		if (item.type === 'separator' && (out.length === 0 || out[out.length - 1].type === 'separator')) continue;
		out.push(item);
	}
	while (out.length && out[out.length - 1].type === 'separator') out.pop();
	return out;
};

let openPopups: HTMLElement[] = [];
let popupCleanup: (()=> void) | null = null;
let activeCallback: (()=> void) | undefined;

const closeAllPopups = () => {
	for (const el of openPopups) el.remove();
	openPopups = [];
	if (popupCleanup) {
		popupCleanup();
		popupCleanup = null;
	}
	menuBar.setOpenIndex(-1);
	if (activeCallback) {
		const cb = activeCallback;
		activeCallback = undefined;
		cb();
	}
};

const closePopupsFromDepth = (depth: number) => {
	while (openPopups.length > depth) openPopups.pop()?.remove();
};

const activate = (item: MenuItem) => {
	if (!item.enabled) return;
	if (item.type === 'checkbox') item.checked = !item.checked;
	else if (item.type === 'radio') item.checked = true;
	const click = item.click;
	closeAllPopups();
	if (click) {
		// Run after the menu has closed so focus is restored first.
		setTimeout(() => {
			try {
				click(item, null, {});
			} catch (error) {
				console.error('Menu item click failed', error);
			}
		}, 0);
	}
};

const renderPanel = (menu: Menu, x: number, y: number, depth: number, colors: Colors, anchorRect?: DOMRect): HTMLElement => {
	closePopupsFromDepth(depth);

	const panel = document.createElement('div');
	panel.className = 'joplin-tauri-menu';
	panel.setAttribute('role', 'menu');
	panel.style.cssText = [
		'position:fixed', 'z-index:2147483000', `background:${colors.bg}`, `color:${colors.fg}`,
		`border:1px solid ${colors.divider}`, 'box-shadow:0 4px 14px rgba(0,0,0,0.3)', 'padding:4px 0',
		`font-family:${colors.font}`, `font-size:${colors.fontSize}`, 'min-width:180px', 'user-select:none',
		'max-height:calc(100vh - 8px)', 'overflow-y:auto', 'box-sizing:border-box',
	].join(';');

	for (const item of visibleItems(menu.items)) {
		if (item.type === 'separator') {
			const sep = document.createElement('div');
			sep.setAttribute('role', 'separator');
			sep.style.cssText = `height:1px;margin:4px 0;background:${colors.divider}`;
			panel.appendChild(sep);
			continue;
		}

		const row = document.createElement('div');
		row.className = 'joplin-tauri-menu-item';
		row.setAttribute('role', item.type === 'checkbox' ? 'menuitemcheckbox' : item.type === 'radio' ? 'menuitemradio' : 'menuitem');
		if (item.id) row.dataset.menuId = item.id;
		row.style.cssText = `display:flex;align-items:center;padding:4px 14px 4px 8px;white-space:nowrap;cursor:default;color:${item.enabled ? colors.fg : colors.disabled}`;

		const check = document.createElement('span');
		check.style.cssText = 'display:inline-block;width:18px;flex:none;text-align:center';
		if (item.type === 'checkbox' && item.checked) check.textContent = '✓';
		if (item.type === 'radio' && item.checked) check.textContent = '●';
		row.appendChild(check);

		const label = document.createElement('span');
		label.style.cssText = 'flex:1 1 auto';
		label.textContent = stripMnemonic(item.label || '').text;
		row.appendChild(label);

		const right = document.createElement('span');
		right.style.cssText = 'flex:none;margin-left:28px;opacity:0.7';
		if (item.type === 'submenu') right.textContent = '▸';
		else if (item.accelerator) right.textContent = formatAccelerator(item.accelerator);
		row.appendChild(right);

		row.addEventListener('mousedown', (event) => {
			// Electron menus are native and don't move focus away from the
			// editor; prevent the DOM menu from blurring the focused input/editor
			// before its click handler runs (needed by paste/copy/cut/undo roles).
			event.preventDefault();
		});
		row.addEventListener('mouseenter', () => {
			for (const sibling of Array.from(panel.children) as HTMLElement[]) {
				if (sibling.classList.contains('joplin-tauri-menu-item')) {
					sibling.style.background = '';
				}
			}
			if (item.enabled) row.style.background = colors.hover;
			closePopupsFromDepth(depth + 1);
			if (item.type === 'submenu' && item.submenu && item.enabled) {
				const rect = row.getBoundingClientRect();
				renderPanel(item.submenu, rect.right - 2, rect.top - 5, depth + 1, colors, rect);
			}
		});
		row.addEventListener('click', (event) => {
			event.stopPropagation();
			if (item.type === 'submenu') return;
			activate(item);
		});
		panel.appendChild(row);
	}

	document.body.appendChild(panel);
	openPopups.push(panel);

	// Keep inside the viewport.
	const rect = panel.getBoundingClientRect();
	let left = x;
	let top = y;
	if (left + rect.width > window.innerWidth - 4) {
		left = anchorRect ? Math.max(4, anchorRect.left - rect.width + 2) : Math.max(4, window.innerWidth - rect.width - 4);
	}
	if (top + rect.height > window.innerHeight - 4) top = Math.max(4, window.innerHeight - rect.height - 4);
	panel.style.left = `${left}px`;
	panel.style.top = `${top}px`;
	return panel;
};

const installDismissHandlers = () => {
	if (popupCleanup) return;
	const onDown = (event: Event) => {
		const target = event.target as HTMLElement | null;
		if (target?.closest?.('.joplin-tauri-menu, .joplin-tauri-menubar-title')) return;
		closeAllPopups();
	};
	const onKey = (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closeAllPopups();
		}
	};
	const onBlur = () => closeAllPopups();
	window.addEventListener('mousedown', onDown, true);
	window.addEventListener('keydown', onKey, true);
	window.addEventListener('blur', onBlur);
	window.addEventListener('resize', onBlur);
	popupCleanup = () => {
		window.removeEventListener('mousedown', onDown, true);
		window.removeEventListener('keydown', onKey, true);
		window.removeEventListener('blur', onBlur);
		window.removeEventListener('resize', onBlur);
	};
};

const showPopup = (menu: Menu, x: number, y: number, callback?: ()=> void) => {
	closeAllPopups();
	if (!visibleItems(menu.items).length) {
		callback?.();
		return;
	}
	activeCallback = callback;
	renderPanel(menu, x, y, 0, getColors());
	installDismissHandlers();
};

// ---------------------------------------------------------------------------
// Menu bar
// ---------------------------------------------------------------------------

class MenuBar {
	private menu_: Menu | null = null;
	private element_: HTMLElement | null = null;
	private openIndex_ = -1;
	private visible_ = true;
	private accelerators_: { accel: ParsedAccelerator; item: MenuItem }[] = [];
	private keyHandlerInstalled_ = false;

	public setMenu(menu: Menu | null) {
		this.menu_ = menu;
		this.collectAccelerators();
		this.installKeyHandler();
		this.render();
	}

	public setVisible(visible: boolean) {
		this.visible_ = visible;
		this.render();
	}

	public setOpenIndex(index: number) {
		if (this.openIndex_ === index) return;
		this.openIndex_ = index;
		this.highlight();
	}

	private collectAccelerators() {
		this.accelerators_ = [];
		const walk = (items: MenuItem[]) => {
			for (const item of items) {
				if (item.accelerator && !item.role) {
					const accel = parseAccelerator(item.accelerator);
					if (accel) this.accelerators_.push({ accel, item });
				}
				if (item.submenu) walk(item.submenu.items);
			}
		};
		if (this.menu_) walk(this.menu_.items);
	}

	private installKeyHandler() {
		if (this.keyHandlerInstalled_) return;
		this.keyHandlerInstalled_ = true;
		window.addEventListener('keydown', (event) => {
			if (event.defaultPrevented || event.isComposing) return;
			if (event.key === 'Alt') return;

			// Alt+<mnemonic> opens a top-level menu like the native bar.
			if (event.altKey && !event.ctrlKey && !event.metaKey && this.menu_ && this.visible_ && !platformIsMac()) {
				const k = event.key.toLowerCase();
				const items = visibleItems(this.menu_.items);
				const idx = items.findIndex(i => stripMnemonic(i.label || '').mnemonic === k);
				if (idx >= 0 && !this.accelerators_.some(a => acceleratorMatchesEvent(a.accel, event))) {
					event.preventDefault();
					this.openMenu(idx);
					return;
				}
			}

			for (const { accel, item } of this.accelerators_) {
				if (!acceleratorMatchesEvent(accel, event)) continue;
				if (!item.enabled) return;
				event.preventDefault();
				event.stopPropagation();
				activate(item);
				return;
			}
		}, true);
	}

	private openMenu(index: number) {
		if (!this.menu_ || !this.element_) return;
		const items = visibleItems(this.menu_.items);
		const item = items[index];
		if (!item || !item.submenu) return;
		const titles = this.element_.querySelectorAll('.joplin-tauri-menubar-title');
		const titleEl = titles[index] as HTMLElement | undefined;
		if (!titleEl) return;
		closeAllPopups();
		const rect = titleEl.getBoundingClientRect();
		renderPanel(item.submenu, rect.left, rect.bottom, 0, getColors(), rect);
		installDismissHandlers();
		this.setOpenIndex(index);
	}

	private highlight() {
		if (!this.element_) return;
		const colors = getColors();
		const titles = Array.from(this.element_.querySelectorAll('.joplin-tauri-menubar-title')) as HTMLElement[];
		titles.forEach((t, i) => {
			t.style.background = i === this.openIndex_ ? colors.hover : '';
		});
	}

	// The bar takes real layout space (like the native one): the app root
	// shrinks by the bar height instead of being covered.
	private applyLayout(withBar: boolean) {
		const root = document.getElementById('react-root');
		if (!root) return;
		// Root.tsx sizes the Navigator container to 100vh; make it follow #react-root instead.
		let styleEl = document.getElementById('joplin-tauri-menubar-style');
		if (!styleEl) {
			styleEl = document.createElement('style');
			styleEl.id = 'joplin-tauri-menubar-style';
			styleEl.textContent = '#react-root div[class^="profile-"] { height: 100% !important; }';
			document.head.appendChild(styleEl);
		}
		(styleEl as HTMLStyleElement).disabled = !withBar;
		if (withBar) root.style.setProperty('height', 'calc(100vh - 26px)', 'important');
		else root.style.removeProperty('height');
		root.style.marginTop = withBar ? '26px' : '';
		root.style.overflow = withBar ? 'hidden' : '';
		document.body.style.overflow = withBar ? 'hidden' : '';
		// The page resizes without a window resize event; let layout code re-measure.
		for (const delay of [0, 150, 600]) setTimeout(() => window.dispatchEvent(new Event('resize')), delay);
	}

	public render() {
		const colors = getColors();
		if (!this.element_) {
			this.element_ = document.createElement('div');
			this.element_.id = 'joplin-tauri-menubar';
			this.element_.setAttribute('role', 'menubar');
		}
		const bar = this.element_;
		const shouldShow = !!this.menu_ && this.visible_;
		if (!shouldShow) {
			bar.remove();
			this.applyLayout(false);
			return;
		}

		bar.style.cssText = `position:fixed;top:0;left:0;right:0;z-index:2147482000;display:flex;align-items:stretch;height:26px;background:${colors.bg};color:${colors.fg};border-bottom:1px solid ${colors.divider};font-family:${colors.font};font-size:${colors.fontSize};user-select:none;overflow:hidden`;
		bar.textContent = '';

		const items = visibleItems(this.menu_!.items);
		items.forEach((item, index) => {
			const title = document.createElement('div');
			title.className = 'joplin-tauri-menubar-title';
			title.style.cssText = 'display:flex;align-items:center;padding:0 10px;cursor:default';
			const { text, mnemonic } = stripMnemonic(item.label || '');
			const at = mnemonic ? text.toLowerCase().indexOf(mnemonic) : -1;
			if (at >= 0) {
				title.append(text.slice(0, at));
				const u = document.createElement('u');
				u.textContent = text[at];
				u.style.cssText = 'text-decoration:none';
				title.append(u, text.slice(at + 1));
			} else {
				title.textContent = text;
			}
			title.addEventListener('mousedown', (event) => {
				event.preventDefault();
				if (this.openIndex_ === index) closeAllPopups();
				else this.openMenu(index);
			});
			title.addEventListener('mouseenter', () => {
				if (this.openIndex_ >= 0 && this.openIndex_ !== index) this.openMenu(index);
			});
			bar.appendChild(title);
		});

		this.applyLayout(true);
		if (!bar.parentElement) document.body.insertBefore(bar, document.body.firstChild);
		this.highlight();
	}
}

const menuBar = new MenuBar();

// Nothing in the app scrolls the page itself; stray scrollIntoView calls would
// otherwise push the fixed-height layout out of place.
window.addEventListener('scroll', () => {
	if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
});

export const setMenuBarVisibility = (visible: boolean) => menuBar.setVisible(visible);

// ---------------------------------------------------------------------------
// 'context-menu' event hub (replaces Electron's webContents event)
// ---------------------------------------------------------------------------

const contextMenuListeners: ContextMenuListener[] = [];
const watchedDocuments = new WeakSet<Document>();
let hubInstalled = false;

const buildParams = (event: MouseEvent, doc: Document, offset: { x: number; y: number }): ContextMenuParams => {
	const target = event.target as HTMLElement | null;
	const tag = target?.nodeName?.toUpperCase();
	const isTextInput = tag === 'TEXTAREA' || (tag === 'INPUT' && !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes((target as HTMLInputElement).type));
	const isContentEditable = !!target?.isContentEditable;
	// Selection inside an <input>/<textarea> is not exposed by getSelection().
	let selection = doc.getSelection?.()?.toString() ?? '';
	if (isTextInput) {
		const input = target as HTMLInputElement | HTMLTextAreaElement;
		selection = input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
	}
	return {
		x: event.clientX + offset.x,
		y: event.clientY + offset.y,
		isEditable: isTextInput || isContentEditable,
		inputFieldType: isTextInput ? ((target as HTMLInputElement).type === 'password' ? 'password' : 'plainText') : 'none',
		misspelledWord: '',
		dictionarySuggestions: [],
		selectionText: selection,
	};
};

const watchDocument = (doc: Document, offsetOf: ()=> { x: number; y: number }) => {
	if (watchedDocuments.has(doc)) return;
	watchedDocuments.add(doc);

	// Always remember the pointer so popup() without coordinates opens under it.
	const remember = (event: MouseEvent) => {
		const o = offsetOf();
		lastPointer.x = event.clientX + o.x;
		lastPointer.y = event.clientY + o.y;
	};
	doc.addEventListener('mousedown', remember, true);
	doc.addEventListener('mouseup', remember, true);
	doc.addEventListener('contextmenu', remember, true);

	// Suppress the WebView's own context menu everywhere; Joplin's own menus
	// (or the hub below) decide what to show. The listener is registered in the
	// bubble phase so the editors' handlers have already recorded their target.
	doc.addEventListener('contextmenu', (event: MouseEvent) => {
		event.preventDefault();
		const params = buildParams(event, doc, offsetOf());
		// Defer one tick: TinyMCE records `lastTarget` in its own handler first.
		setTimeout(() => {
			for (const listener of contextMenuListeners.slice()) {
				try {
					listener({ preventDefault: () => undefined }, params);
				} catch (error) {
					console.error('context-menu listener failed', error);
				}
			}
		}, 0);
	});
};

const watchIframe = (iframe: HTMLIFrameElement) => {
	const attach = () => {
		try {
			const doc = iframe.contentDocument;
			if (!doc) return;
			watchDocument(doc, () => {
				const r = iframe.getBoundingClientRect();
				return { x: r.left, y: r.top };
			});
		} catch (error) {
			// Cross-origin frame (e.g. plugin webview): nothing to hook.
		}
	};
	attach();
	iframe.addEventListener('load', attach);
};

const installContextMenuHub = () => {
	if (hubInstalled) return;
	hubInstalled = true;
	watchDocument(document, () => ({ x: 0, y: 0 }));
	const scan = (root: ParentNode) => {
		root.querySelectorAll?.('iframe').forEach(f => watchIframe(f as HTMLIFrameElement));
	};
	scan(document);
	new MutationObserver((mutations) => {
		for (const m of mutations) {
			m.addedNodes.forEach((node) => {
				if (node.nodeName === 'IFRAME') watchIframe(node as HTMLIFrameElement);
				else if (node.nodeType === 1) scan(node as Element);
			});
		}
	}).observe(document.documentElement, { childList: true, subtree: true });
};

export const onContextMenuEvent = (listener: ContextMenuListener) => {
	installContextMenuHub();
	if (!contextMenuListeners.includes(listener)) contextMenuListeners.unshift(listener);
};

export const offContextMenuEvent = (listener: ContextMenuListener) => {
	const i = contextMenuListeners.indexOf(listener);
	if (i >= 0) contextMenuListeners.splice(i, 1);
};

// Hide the WebView's built-in menu even before any editor registers.
if (typeof document !== 'undefined') installContextMenuHub();
