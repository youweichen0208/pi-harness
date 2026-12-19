import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import { Check } from "typebox/value";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TextContent, ImageContent } from "@earendil-works/pi-ai";
import type { HostIdentity, HostOperation } from "./identity.js";
import type { HostCall } from "./runtime.js";
import { isRecord } from "./presentation.js";

export interface HostTool {
	name: string;
	label: string;
	description: string;
	parameters: Record<string, unknown>;
	defaultActive?: boolean;
}
export interface ToolReply {
	content: (TextContent | ImageContent)[];
	details?: unknown;
}
export interface HostBridge {
	readonly tools: readonly HostTool[];
	readonly instructions?: string;
	execute(name: string, toolCallId: string, args: Record<string, unknown>, who: HostIdentity, signal: AbortSignal): Promise<ToolReply>;
}

export const answer = (value: unknown, details: unknown = {}): ToolReply => ({
	content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], details,
});

const callId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 1024;
export function bindTools(bridge: HostBridge) {
	const active = new Map<string, { controller: AbortController; runtimeId: string }>();
	const operations = new Map<string, HostOperation>();
	const tools = bridge.tools.map(({ name, description, label, parameters, defaultActive }) => {
		const key = "tool." + name;
		if (!/^[a-z][a-z0-9_]{0,79}$/.test(name) || operations.has(key) || parameters.type !== "object") throw Error("Invalid host tool");
		const schema = Type.Unsafe<Record<string, unknown>>(parameters);
		operations.set(key, async (input, who, lifetime) => {
			if (!isRecord(input) || Object.keys(input).some(k => !["id", "toolCallId", "args"].includes(k)) ||
				!callId(input.id) || active.has(input.id) || !callId(input.toolCallId) ||
				!isRecord(input.args) || !Check(schema, input.args)) throw Error("Invalid " + name + " request");
			const controller = new AbortController();
			active.set(input.id, { controller, runtimeId: who.runtimeId });
			const signal = AbortSignal.any([lifetime, controller.signal]);
			try {
				signal.throwIfAborted();
				const result = await bridge.execute(name, input.toolCallId, input.args, who, signal);
				signal.throwIfAborted();
				return result;
			} finally { active.delete(input.id); }
		});
		return { name, label, description, parameters, ...(defaultActive === false ? { defaultActive: false } : {}) };
	});
	operations.set("tool_cancel", (args, who) => {
		if (typeof args !== "string") throw Error("Invalid tool cancellation");
		const request = active.get(args);
		if (request?.runtimeId === who.runtimeId) request.controller.abort();
	});
	return { tools, operations };
}

export function customTools(specs: readonly HostTool[] | undefined, host: HostCall): ToolDefinition[] {
	return (specs ?? []).map(spec => ({
		...spec, parameters: Type.Unsafe<Record<string, unknown>>(spec.parameters),
		async execute(toolCallId, args, signal) {
			signal?.throwIfAborted();
			const id = randomUUID();
			const cancel = () => { void host("tool_cancel", id).catch(() => {}); };
			signal?.addEventListener("abort", cancel, { once: true });
			try {
				const reply = await host("tool." + spec.name, { id, toolCallId, args }) as ToolReply;
				signal?.throwIfAborted();
				return { content: reply.content, details: reply.details ?? {} };
			} finally { signal?.removeEventListener("abort", cancel); }
		},
	}));
}
