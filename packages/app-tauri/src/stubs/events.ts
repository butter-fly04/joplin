// Node `events` module stub for the Tauri renderer bundle (Phase 2).
//
// app-desktop code uses both `import { EventEmitter } from 'events'` and
// `import EventEmitter = require('events')` followed by `new EventEmitter()`,
// so the module export itself must be the class while also exposing the
// `EventEmitter` named property. The class implementation lives in node.ts
// (shared with the other Node builtin stubs).
import { EventEmitter as NodeEventEmitter } from './node';

const EventEmitter: any = NodeEventEmitter;
EventEmitter.EventEmitter = EventEmitter;
EventEmitter.default = EventEmitter;
EventEmitter.defaultMaxListeners = 10;

// Minimal static helpers from the Node API. `once` is used by some
// promise-based callers; the async-iterator `on` helper is not needed yet.
EventEmitter.once = (emitter: any, name: string) => new Promise((resolve) => {
	emitter.once(name, (...args: any[]) => resolve(args));
});
EventEmitter.listenerCount = (emitter: any, name: string) => emitter.listenerCount(name);

export = EventEmitter;
