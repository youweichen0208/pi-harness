import { isRecord, OMP_FRAME_BYTES, OMP_MESSAGE_BYTES } from "./framing.js";
import { OmpCommandRejectedError, OmpTransport, type OmpFrame, type OmpTransportOptions } from "./transport.js";

export interface SessionBinding {
	/** Host-owned absolute directory for this conversation. Never take from a browser command. */
	sessionDir: string;
	resume: boolean;
	/** Use the worker's selected model when resuming across assistant profiles. */
	resumeWithStartupModel?: boolean;
	/** The host can rebind an idle session to its current model after a catalog edit. */
	restoreModel?: { provider: string; modelId: string };
	askDialog?: boolean;
	/** Ordinary chats add optional bridges. Restricted sessions require their exact inventory. */
	optionalHostTools?: boolean;
	tools: { name: string; label: string; description: string; parameters: Record<string, unknown>; loadMode?: "essential" | "discoverable" }[];
	schemes: { scheme: string; description: string; writable?: boolean; immutable?: boolean }[];
}

function assertInventory(actual: unknown, expected: string[]) {
	if (!Array.isArray(actual) || actual.length !== expected.length ||
		[...actual].sort().some((name, index) => name !== expected[index])) {
		throw Error("OMP registered a different capability set than requested");
	}
}

async function registerHostTools(transport: OmpTransport, binding: SessionBinding) {
	let tools = binding.tools;
	for (;;) {
		try {
			const { data } = await transport.request("set_host_tools", { tools });
			assertInventory(isRecord(data) && data.toolNames, tools.map(t => t.name).sort());
			return;
		} catch (error) {
			// dumpTools only lists active tools. OMP's registry also includes
			// inactive ones. Only its explicit conflict permits dropping a bridge.
			if (!binding.optionalHostTools || !(error instanceof OmpCommandRejectedError)) throw error;
			const conflict = /^OMP set_host_tools command rejected: RPC host tool "([^"]+)" conflicts with an existing tool$/.exec(error.message);
			if (!conflict || !tools.some(t => t.name === conflict[1])) throw error;
			tools = tools.filter(t => t.name !== conflict[1]);
		}
	}
}

/** The caller holds conversation ownership until after close() drains and reaps this process.
 * During startup a UI response must be writable even though no prompt can be admitted yet.
 */
export async function openOmpSession(
	options: Omit<OmpTransportOptions, "onEvent"> & {
		beforeBind?: (pid: number) => void;
		onEvent: (event: Parameters<OmpTransportOptions["onEvent"]>[0], reply: (frame: OmpFrame) => void) => void;
	},
	binding: SessionBinding,
) {
	let ready!: (frame: OmpFrame) => void;
	let failed!: (reason: Error) => void;
	const handshake = new Promise<OmpFrame>((resolve, reject) => { ready = resolve; failed = reject; });
	const transport = new OmpTransport({
		...options,
		onEvent(event) {
			if (event.frame.type === "ready") ready(event.frame);
			else options.onEvent(event, frame => transport.send(frame));
		},
		onExit(error) {
			failed(error);
			options.onExit(error);
		},
	});
	const timeout = setTimeout(() => failed(Error("OMP startup timed out")), 30_000);
	try {
		const greeting = await handshake;
		if (!Array.isArray(greeting.supportedProtocolVersions) || !greeting.supportedProtocolVersions.includes(2) ||
			greeting.maxFrameBytes !== OMP_FRAME_BYTES || greeting.maxReassembledFrameBytes !== OMP_MESSAGE_BYTES)
			throw Error("Unexpected OMP transport capabilities for locked release");
		if (binding.askDialog) await transport.request("set_ask_dialog", { enabled: true });
		await transport.request("negotiate_protocol", { protocolVersion: 2 });
		if (!transport.pid) throw Error("Missing OMP process identity");
		options.beforeBind?.(transport.pid);
		const lease = (await transport.request("get_session_lease", { sessionIds: [options.conversationId] })).data;
		if (!isRecord(lease) || !Array.isArray(lease.held) || !Array.isArray(lease.unknown) ||
			lease.held.includes(options.conversationId) || lease.unknown.includes(options.conversationId))
			throw Error("OMP session already owned or lease unavailable");
		const selection: { provider?: string; modelId?: string } = { ...binding.restoreModel };
		if (binding.resume && binding.resumeWithStartupModel) {
			const initial = (await transport.request("get_state")).data;
			const model = isRecord(initial) && initial.model;
			if (!isRecord(model) || typeof model.provider !== "string" || typeof model.id !== "string") throw Error("Missing startup model");
			selection.provider = model.provider;
			selection.modelId = model.id;
		}
		const { data } = await transport.request("open_session", { sessionId: options.conversationId, sessionDir: binding.sessionDir, ...selection });
		if (!isRecord(data) || data.cancelled !== false || data.resumed !== binding.resume || data.sessionId !== options.conversationId)
			throw Error("OMP opened an unexpected session");
		await registerHostTools(transport, binding);
		const uris = (await transport.request("set_host_uri_schemes", { schemes: binding.schemes })).data;
		assertInventory(isRecord(uris) && uris.schemes, binding.schemes.map(s => s.scheme).sort());
		const state = (await transport.request("get_state")).data;
		if (!isRecord(state) || state.sessionId !== options.conversationId) throw Error("OMP session binding changed during initialization");
		return { transport, state };
	} catch (error) {
		await transport.close();
		throw error;
	} finally {
		clearTimeout(timeout);
	}
}
