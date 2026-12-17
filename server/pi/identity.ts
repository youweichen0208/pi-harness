export type EntryType = "chat" | "wiki" | "ssh" | "playground";
export interface HostIdentity {
	readonly clientId: string;
	readonly sessionId: string;
	readonly runtimeId: string;
	readonly entryType: EntryType;
	readonly workspace: string;
	readonly allowedTools: ReadonlySet<string>;
	readonly model?: { provider: string; modelId: string };
}
export type HostOperation = (args: unknown, identity: HostIdentity, signal: AbortSignal) => Promise<unknown> | unknown;
export interface HostRequest {
	type: "host";
	id: number;
	name: string;
	args: unknown;
}

/** One private channel per process. Never look up another worker by a
 * caller-supplied session or tool identifier. IDs increase on this channel. */
export class HostGate {
	private last = 0;
	private active = new AbortController();
	private identity: HostIdentity;
	private operations: ReadonlyMap<string, HostOperation>;

	constructor(identity: HostIdentity, operations: ReadonlyMap<string, HostOperation>) {
		this.identity = { ...identity, allowedTools: new Set(identity.allowedTools), model: identity.model && { ...identity.model } };
		this.operations = new Map(operations);
	}

	revoke() { this.active.abort(); }

	async dispatch(request: HostRequest) {
		const op = this.operations.get(request.name);
		const { signal } = this.active;
		if (signal.aborted || !op || !this.identity.allowedTools.has(request.name)
			|| request.type !== "host" || !Number.isSafeInteger(request.id) || request.id <= this.last
			|| Object.keys(request).some(key => !["type", "name", "id", "args"].includes(key))) {
			throw Error("Invalid or expired Pi host request");
		}
		this.last = request.id;
		const result = await op(request.args, this.identity, signal);
		if (signal.aborted) throw Error("Pi host request expired");
		return result;
	}
}
