// Test client for the public WebSocket. A prompt_result here is a receipt.
// Check the native settlement event *and* the new answer independently.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "../../dist/server/protocol-version.js";

export const textOf = m => (m?.content ?? []).filter(b => b.type === "text").map(b => b.text).join("\n");
export const toolName = name => name;
export const toolCalls = messages => messages.filter(m => m.role === "assistant").flatMap(m => m.content.filter(b => b.type === "toolCall"));
// A settled session can end with a tool call, an interruption or a length
// limit. None proves that the model consumed the result and replied.
export function finalText(messages) {
	const index = messages.findLastIndex(m => m.role === "assistant");
	const final = messages[index];
	assert(final && index > messages.findLastIndex(m => m.role === "toolResult")
		&& !["error", "aborted", "length", "toolUse"].includes(final.stopReason)
		&& !final.content.some(block => block.type === "toolCall") && textOf(final).trim(),
		"Missing complete final answer after the last tool");
	return textOf(final);
}

const requestText = message => typeof message.content === "string" ? message.content : textOf(message);

export function requestToolNames(body) {
	return (body.tools ?? []).map(tool => tool.name ?? tool.function?.name);
}

export function resultFor(messages, name, { failed = false, contains = "", requests, originalText } = {}) {
	const callIds = new Set();
	const result = messages.find(m => {
		if (m.role === "assistant") {
			for (const call of toolCalls([m])) {
				if (call.id && toolName(call.name) === name) callIds.add(call.id);
			}
		}
		return m.role === "toolResult" && toolName(m.toolName) === name &&
			callIds.has(m.toolCallId) && !!m.isError === failed && textOf(m).includes(contains);
	});
	assert(result, `Missing matching ${failed ? "failed" : "successful"} ${name} call and result`);
	if (requests) {
		const delivered = requests.some(body => body.messages.some(m => m.role === "user" && Array.isArray(m.content) &&
			m.content.some(b => b.type === "tool_result" && b.tool_use_id === result.toolCallId && !!b.is_error === failed &&
				requestText(b).includes(originalText ?? contains))));
		assert(delivered, "Missing " + name + " result in a subsequent provider request");
	}
	return result;
}

function checkTurnOwner(origin, state, receipt) {
	if (state.conversationId !== origin.conversationId || receipt?.conversationId !== undefined && receipt.conversationId !== origin.conversationId) {
		throw Error("Prompt result or settlement for another conversation");
	}
	if (state.sessionId !== origin.sessionId || receipt?.sessionId !== undefined && receipt.sessionId !== origin.sessionId) {
		throw Error("Prompt result or settlement for another session");
	}
	if (state.cwd !== origin.cwd) throw Error("Turn moved to another workspace");
	if (receipt && (!receipt.ok || receipt.receipt !== undefined && receipt.receipt !== "accepted")) {
		throw Error("Prompt receipt: " + (receipt.receipt ?? "rejected"));
	}
}

// `retain` maps each frame before it is kept in `events`; long live runs use it to drop snapshot payloads.
export function observeWorkbench({ check = () => {}, timeout = 30000, observe = () => {}, retain = msg => msg } = {}) {
	const events = [], sent = [];
	let state, failure;
	function receive(raw) {
		const msg = JSON.parse(String(raw));
		if (msg.type === "snapshot") state = msg.state;
		else if (msg.type === "snapshot_delta") {
			if (state?.rev !== msg.baseRev) { failure = Error("Snapshot revision gap"); return; }
			state = { ...msg.state, messages: [...state.messages, ...msg.appended] };
		}
		events.push(retain(msg));
		observe(msg, state);
	}
	async function wait(test, label, ms = timeout) {
		const deadline = Date.now() + ms;
		while (Date.now() < deadline) {
			check();
			if (failure) throw failure;
			const value = test();
			if (value) return value;
			await delay(25);
		}
		// Keep CI failures diagnosable without logging prompts, provider keys or local paths.
		const progress = {
			revision: state?.rev, streaming: state?.isStreaming,
			worker: !!state?.runtime?.runtimeId, conflict: state?.runtime?.conflict,
			roles: state?.messages?.slice(-6).map(m => m.role),
			blocks: state?.streamingMessage?.content.map(b => b.type),
			activity: state?.activity?.events?.slice(-4).map(e => e.name),
			frames: events.slice(-24).map(e => e.type),
		};
		throw Error("Timed out waiting for " + label + " " + JSON.stringify(progress));
	}
	const wire = {
		get state() { return state; }, get id() { return state.conversationId; },
		get activity() { return state.activity; }, get messages() { return state.messages; },
		events, sent, receive, wait,
		fail(error) { failure = error; },
		async ready(model) {
			await wait(() => events.some(m => m.type === "ready" && m.protocolVersion === PROTOCOL_VERSION) && state?.runtime?.ready && (!model || state.model?.id === model), "Pi binding");
		},
		send(msg) { sent.push(msg); wire.write(JSON.stringify(msg)); },
		async request(message, accept, label = message.type) {
			const after = events.length;
			wire.send(message);
			return wait(() => events.slice(after).find(accept), label);
		},
		async selectWorkspace(path) {
			const requestId = randomUUID();
			const reply = await wire.request({ type: "set_cwd", path, requestId, source: "ui" },
				e => e.type === "cwd_result" && e.requestId === requestId);
			assert.equal(reply.ok, true, reply.error);
			await wait(() => state.cwd === reply.cwd && state.runtime?.ready, "workspace binding");
			return reply.cwd;
		},
		action(action, extra = {}) { wire.send({ type: "pi_activity", conversationId: wire.id, action, ...extra }); },
		async submit(text, extra = {}) {
			const { cwd, conversationId, sessionId } = state;
			const request = { type: "prompt", requestId: randomUUID(), text, target: { cwd, conversationId, sessionId }, ...extra };
			const after = events.length;
			wire.send(request);
			const result = await wait(() => events.slice(after).find(e => e.type === "prompt_result" && e.requestId === request.requestId && e.receipt !== "processing"), "prompt receipt");
			checkTurnOwner(request.target, state, result);
			return request;
		},
		async turn(text, { browser, timeout: ms, attachments } = {}) {
			const before = events.length, previous = state.messages.length, origin = state;
			const prior = wire.activity.events.findLast(e => e.name === "agent_settled")?.at;
			const request = browser ? await browser.submit(text) : await wire.submit(text, attachments ? { attachments } : {});
			await wait(() => {
				const received = events.slice(before);
				const receipt = received.find(e => e.type === "prompt_result" && e.requestId === request.requestId && e.receipt !== "processing");
				checkTurnOwner(origin, state, receipt);
				if (state.errorMessage && !state.isStreaming && state.messages.length > previous) throw Error("Pi reported a turn error");
				return receipt?.ok &&
					!state.isStreaming && state.messages.length > previous &&
					wire.activity.events.some(e => e.name === "agent_settled" && e.at > (prior ?? 0)) &&
					state.messages.slice(previous).some(m => m.role === "assistant");
			}, "new answer and agent_settled", ms);
			return finalText(state.messages.slice(previous));
		},
	};
	return wire;
}

export async function connectWorkbench(port, { clientId = randomUUID(), wikiCwd, cookie, socketPath, ...options } = {}) {
	const wire = observeWorkbench(options);
	const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws", { handshakeTimeout: 10000,
		...(socketPath && { createConnection: () => createConnection(socketPath) }), ...(cookie && { headers: { Cookie: cookie } }) });
	wire.write = raw => ws.send(raw);
	wire.close = () => ws.terminate();
	ws.on("message", wire.receive);
	ws.on("error", wire.fail);
	ws.on("close", () => wire.fail(Error("WebSocket closed")));
	await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
	wire.send({ type: "hello", clientId, wikiCwd, protocolVersion: PROTOCOL_VERSION });
	return wire;
}
