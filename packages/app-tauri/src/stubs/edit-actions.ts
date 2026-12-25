// Renderer-side implementations of the editing actions Electron's native
// webContents provides (paste/copy/cut/undo/redo/selectAll/replaceMisspelling).
//
// The Tauri WebView has no native edit command bridge: WebKitGTK denies
// navigator.clipboard reads and document.execCommand('paste'), so paste reads
// the system clipboard through the Rust clipboard plugin and feeds the text to
// the focused editor. TinyMCE and CodeMirror (contenteditable) get a synthetic
// `paste` ClipboardEvent first, because they handle DOM paste themselves
// (Markdown/resource processing, undo history); plain inputs are edited
// directly. If nothing handles the synthetic event we insert the text with
// execCommand('insertText') as a fallback.

import { readClipboardText, writeClipboardText } from '../native-clipboard';

type TextInput = HTMLInputElement | HTMLTextAreaElement;

const isTextInput = (el: Element | null): el is TextInput => {
	const tag = el?.tagName;
	return tag === 'INPUT' || tag === 'TEXTAREA';
};

const isEditable = (el: Element | null): boolean => {
	return !!el && (isTextInput(el) || (el as HTMLElement).isContentEditable);
};

// Returns the focused element, descending into same-origin iframes (TinyMCE
// edits inside one). `doc` is the document that owns that element.
const focusedContext = (): { doc: Document; target: Element | null } => {
	let doc: Document = document;
	let target: Element | null = document.activeElement;
	for (let depth = 0; depth < 4 && target?.tagName === 'IFRAME'; depth++) {
		try {
			const frameDoc = (target as HTMLIFrameElement).contentDocument;
			if (!frameDoc) break;
			doc = frameDoc;
			target = frameDoc.activeElement ?? frameDoc.body;
		} catch {
			break;
		}
	}
	return { doc, target };
};

const dispatchInput = (el: TextInput) => {
	el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
};

const insertIntoTextInput = (el: TextInput, text: string) => {
	const start = el.selectionStart ?? el.value.length;
	const end = el.selectionEnd ?? start;
	try {
		el.setRangeText(text, start, end, 'end');
	} catch {
		el.value = el.value.slice(0, start) + text + el.value.slice(end);
		el.selectionStart = el.selectionEnd = start + text.length;
	}
	dispatchInput(el);
};

const insertIntoContentEditable = (doc: Document, el: Element, text: string) => {
	try {
		if (doc.execCommand('insertText', false, text)) return;
	} catch {
		// Fall through to the Selection API.
	}
	const selection = doc.getSelection();
	if (!selection || !selection.rangeCount) return;
	const range = selection.getRangeAt(0);
	range.deleteContents();
	const node = doc.createTextNode(text);
	range.insertNode(node);
	range.setStartAfter(node);
	range.collapse(true);
	selection.removeAllRanges();
	selection.addRange(range);
	el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
};

export const insertTextAtCursor = (text: string, target?: Element | null): void => {
	const context = focusedContext();
	const el = target ?? context.target;
	if (!el) return;
	if (isTextInput(el)) {
		insertIntoTextInput(el, text);
	} else if ((el as HTMLElement).isContentEditable) {
		insertIntoContentEditable(context.doc, el, text);
	}
};

// Dispatches an untrusted `paste` event carrying the clipboard text. Returns
// true when a listener (TinyMCE, CodeMirror) handled it and called
// preventDefault().
const dispatchSyntheticPaste = (doc: Document, target: Element, text: string): boolean => {
	try {
		const view = doc.defaultView as (Window & typeof globalThis) | null;
		const DataTransferCtor = view?.DataTransfer ?? DataTransfer;
		const ClipboardEventCtor = view?.ClipboardEvent ?? ClipboardEvent;
		if (!DataTransferCtor || !ClipboardEventCtor) return false;

		const dataTransfer = new DataTransferCtor();
		dataTransfer.setData('text/plain', text);
		const event = new ClipboardEventCtor('paste', {
			clipboardData: dataTransfer,
			bubbles: true,
			cancelable: true,
			composed: true,
		});
		// Older WebKit builds ignore clipboardData in the init dictionary.
		if (!event.clipboardData) {
			Object.defineProperty(event, 'clipboardData', { value: dataTransfer });
		}
		target.dispatchEvent(event);
		return event.defaultPrevented;
	} catch (error) {
		console.warn('Synthetic paste event failed', error);
		return false;
	}
};

const pasteTextInto = (doc: Document, target: Element, text: string) => {
	if (isTextInput(target)) {
		insertIntoTextInput(target, text);
	} else if ((target as HTMLElement).isContentEditable) {
		// The in-page menu normally keeps focus in the editor (mousedown on menu
		// rows is prevented); restore it in case the WebView still blurred it.
		if (doc.activeElement !== target) {
			try {
				(target as HTMLElement).focus({ preventScroll: true });
			} catch {
				// Focus is best-effort; the DOM event below is dispatched directly.
			}
		}
		if (!dispatchSyntheticPaste(doc, target, text)) {
			insertIntoContentEditable(doc, target, text);
		}
	}
};

// Mirrors webContents.paste(): reads the system clipboard and pastes into
// whatever editable element currently has focus. No-op in read-only views
// (the rendered note viewer), which is also what Electron does.
export const pasteToFocusedElement = async (): Promise<void> => {
	// Resolve the target before awaiting the clipboard so an in-page menu that
	// stole focus cannot redirect the paste.
	const { doc, target } = focusedContext();
	const editable = isEditable(target) ? target : null;
	const text = await readClipboardText();
	if (!text || !editable) return;
	pasteTextInto(doc, editable, text);
};

export const copySelectionToClipboard = async (): Promise<void> => {
	const { doc, target } = focusedContext();
	const text = isTextInput(target)
		? target.value.slice(target.selectionStart ?? 0, target.selectionEnd ?? 0)
		: (doc.getSelection?.()?.toString() ?? '');
	if (text) await writeClipboardText(text);
};

const deleteSelection = (doc: Document, target: Element | null) => {
	if (isTextInput(target)) {
		const start = target.selectionStart ?? 0;
		const end = target.selectionEnd ?? start;
		if (end > start) {
			target.setRangeText('', start, end, 'end');
			dispatchInput(target);
		}
		return;
	}
	try {
		if (!doc.execCommand('delete')) doc.getSelection()?.deleteFromDocument();
	} catch {
		doc.getSelection()?.deleteFromDocument();
	}
};

export const cutSelectionToClipboard = async (): Promise<void> => {
	const { doc, target } = focusedContext();
	const text = isTextInput(target)
		? target.value.slice(target.selectionStart ?? 0, target.selectionEnd ?? 0)
		: (doc.getSelection?.()?.toString() ?? '');
	if (!text) return;
	await writeClipboardText(text);
	if (isEditable(target)) deleteSelection(doc, target);
};

export const selectAllInFocused = (): void => {
	const { doc, target } = focusedContext();
	if (isTextInput(target)) {
		target.select();
		return;
	}
	try {
		if (!doc.execCommand('selectAll')) doc.getSelection()?.selectAllChildren(target ?? doc.body);
	} catch {
		doc.getSelection()?.selectAllChildren(target ?? doc.body);
	}
};

const execEditCommand = (command: string): void => {
	try {
		focusedContext().doc.execCommand(command);
	} catch (error) {
		console.warn(`Edit command "${command}" failed`, error);
	}
};

export const undoEdit = (): void => execEditCommand('undo');
export const redoEdit = (): void => execEditCommand('redo');
export const deleteEdit = (): void => execEditCommand('delete');

// Electron's webContents.replaceMisspelling(suggestion): replace the misspelled
// word under the caret in a plain input/textarea. Rich text editors route the
// command to their own replaceSelection, so this is only reached elsewhere.
export const replaceMisspellingInFocused = (suggestion: string): void => {
	const { doc, target } = focusedContext();
	if (isTextInput(target)) {
		const value = target.value;
		const caretStart = target.selectionStart ?? value.length;
		const caretEnd = target.selectionEnd ?? caretStart;
		const before = value.slice(0, caretStart).match(/\S*$/)?.[0] ?? '';
		const after = value.slice(caretEnd).match(/^\S*/)?.[0] ?? '';
		const start = caretStart - before.length;
		const end = caretEnd + after.length;
		if (end > start) {
			target.setRangeText(suggestion, start, end, 'end');
			dispatchInput(target);
			return;
		}
	}
	try {
		doc.execCommand('insertText', false, suggestion);
	} catch (error) {
		console.warn('replaceMisspelling failed', error);
	}
};
