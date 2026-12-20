// Phase 2 undici stub.
//
// BaseApplication pulls in shim-init-node (for its type/function), which
// imports undici at module scope. Undici's Node build probes
// util.debuglog/process.versions and uses Node sockets, none of which
// exist in a WebView. The Tauri renderer uses the WebView's fetch (see
// shim-init-tauri), so undici only needs to exist structurally here.
const unavailable = (name: string) => (..._args: any[]): never => {
	throw new Error(`undici.${name} is not available in the Tauri renderer yet (Phase 2)`);
};

export class Dispatcher {
	public dispatch = unavailable('Dispatcher.dispatch');
	public close = async () => undefined;
	public destroy = async () => undefined;
}

export class Agent extends Dispatcher {
	public constructor(_options?: any) {
		super();
	}
}

export class ProxyAgent extends Agent {}
export class Client extends Dispatcher {}
export class Pool extends Dispatcher {}

export const interceptors = {
	redirect: (_opts?: any) => (dispatch: any) => dispatch,
	retry: (_opts?: any) => (dispatch: any) => dispatch,
	dump: (_opts?: any) => (dispatch: any) => dispatch,
	responseError: (_opts?: any) => (dispatch: any) => dispatch,
};

export const buildConnector = (_opts?: any) => unavailable('buildConnector');

export const fetch = (...args: any[]) => (globalThis as any).fetch(...args);
export const request = (...args: any[]) => (globalThis as any).fetch(...args);

export const FormData = (globalThis as any).FormData;
export const Headers = (globalThis as any).Headers;
export const Request = (globalThis as any).Request;
export const Response = (globalThis as any).Response;

export const setGlobalDispatcher = (_dispatcher: any) => undefined;
export const getGlobalDispatcher = () => new Dispatcher();
export const errors = {};

export default {
	Dispatcher, Agent, ProxyAgent, Client, Pool, interceptors, buildConnector,
	fetch, request, FormData, Headers, Request, Response,
	setGlobalDispatcher, getGlobalDispatcher, errors,
};
