// Phase 1 walking skeleton (see TAURI_MIGRATION_PLAN.md §5).
// One window, a note list, a CodeMirror 6 markdown editor, persistence
// via Tauri commands. No @joplin/lib, Redux, sync, or settings yet —
// those arrive in Phase 2 behind the same commands.
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers, highlightActiveLine, keymap } from '@codemirror/view';
import { history, defaultKeymap, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { invoke } from '@tauri-apps/api/core';

interface Note {
	id: string;
	title: string;
	body: string;
	updatedAt: number;
}

interface NoteSummary {
	id: string;
	title: string;
	updatedAt: number;
}

const $ = (id: string) => document.getElementById(id)!;
const listEl = $<HTMLElement>('note-list');
const titleEl = $<HTMLInputElement>('note-title');
const statusEl = $<HTMLElement>('status');
const editorHost = $<HTMLElement>('editor');

let current: Note | null = null;
let saveTimer: number | undefined;
let suppressSave = false;

function setStatus(text: string) {
	statusEl.textContent = text;
}

async function refreshList(selectId?: string) {
	try {
		const notes = await invoke<NoteSummary[]>('note_list');
		listEl.innerHTML = '';
		for (const note of notes) {
			const btn = document.createElement('button');
			btn.className = 'note-item' + (note.id === selectId ? ' active' : '');
			btn.textContent = note.title || 'Untitled';
			btn.onclick = () => { void openNote(note.id); };
			listEl.appendChild(btn);
		}
		if (notes.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'note-item empty';
			empty.textContent = 'No notes yet';
			listEl.appendChild(empty);
		}
	} catch (error) {
		setStatus(`Tauri backend unavailable: ${String(error)}`);
	}
}

const saveListener = EditorView.updateListener.of((update) => {
	if (!update.docChanged || !current || suppressSave) return;
	current.body = update.state.doc.toString();
	window.clearTimeout(saveTimer);
	saveTimer = window.setTimeout(() => { void saveCurrent(); }, 500);
});

const view = new EditorView({
	parent: editorHost,
	state: EditorState.create({
		doc: '',
		extensions: [
			lineNumbers(),
			highlightActiveLine(),
			history(),
			syntaxHighlighting(defaultHighlightStyle),
			markdown(),
			EditorView.lineWrapping,
			keymap.of([...defaultKeymap, ...historyKeymap]),
			saveListener,
		],
	}),
});

async function saveCurrent() {
	if (!current) return;
	current.title = titleEl.value;
	current.updatedAt = Date.now();
	try {
		await invoke('note_save', { note: current });
		setStatus(`Saved ${new Date(current.updatedAt).toLocaleTimeString()}`);
		void refreshList(current.id);
	} catch (error) {
		setStatus(`Save failed: ${String(error)}`);
	}
}

function setEditorDoc(text: string) {
	suppressSave = true;
	view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
	suppressSave = false;
}

async function openNote(id: string) {
	try {
		const note = await invoke<Note>('note_load', { id });
		current = note;
		titleEl.value = note.title;
		setEditorDoc(note.body);
		setStatus('Loaded');
		void refreshList(id);
	} catch (error) {
		setStatus(`Load failed: ${String(error)}`);
	}
}

async function newNote() {
	current = { id: '', title: '', body: '', updatedAt: Date.now() };
	// Rust generates the id when empty — mimic via crypto.randomUUID here
	// so subsequent saves target the same note.
	current.id = crypto.randomUUID();
	titleEl.value = '';
	setEditorDoc('');
	titleEl.focus();
	await saveCurrent();
}

$<HTMLButtonElement>('new-note').onclick = () => { void newNote(); };
titleEl.addEventListener('input', () => {
	if (!current) return;
	current.title = titleEl.value;
	window.clearTimeout(saveTimer);
	saveTimer = window.setTimeout(() => { void saveCurrent(); }, 500);
});

void refreshList().then(async () => {
	const first = listEl.querySelector<HTMLElement>('.note-item:not(.empty)');
	if (first) {
		// Re-open the first note in the list.
		try {
			const notes = await invoke<NoteSummary[]>('note_list');
			if (notes.length > 0) await openNote(notes[0].id);
		} catch { /* backend unavailable in plain-browser dev */ }
	} else {
		setStatus('Create a note to begin');
	}
});
