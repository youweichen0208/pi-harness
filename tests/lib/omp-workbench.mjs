// Test client for the public WebSocket. A prompt_result here is a receipt.
// Check the native settlement event *and* the new answer independently.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "../../dist/server/protocol-version.js";

export const textOf = m => (m?.content ?? []).filter(b => b.type === "text").map(b => b.text).join("\n");
export const toolName = name => name?.replace(/^_/, "");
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

// OMP 19.5.1 encodes Qwen calls and replies in message text. The wire
// representation has no call IDs. Match the entire ordered group against
// native calls and results, which still carry IDs and error status.
export const inbandQwen = body => /^qwen3[.-]/i.test(body.model) && !body.tools?.length;
const requestText = message => typeof message.content === "string" ? message.content : textOf(message);

export function requestToolNames(body) {
	if (!inbandQwen(body)) return (body.tools ?? []).map(t => t.name);
	const system = requestText({ content: body.system });
	// Restricted profiles use OMP's compact catalog instead of the verbose
	// functions namespace. Never infer permission from an example in a prompt.
	const catalogs = Array.from(system.matchAll(/^<tools>\n([\s\S]*?)\n<\/tools>$/gm));
	if (catalogs.length) return catalogs.flatMap(match => match[1].split("\n").map(line => {
		let item;
		try { item = JSON.parse(line); } catch { throw Error("Invalid Qwen tool catalog"); }
		assert(item?.type === "function" && typeof item.function?.name === "string", "Invalid Qwen tool catalog entry");
		return item.function.name;
	}));
	const inventory = system.match(/^namespace functions \{\n([\s\S]*?)^\} \/\/ namespace functions$/m)?.[1];
	return Array.from((inventory ?? "").matchAll(/^type ([\w.-]+) = \(/gm), match => match[1]);
}

function qwenDelivery(body, messages, result, originalText) {
	let first = messages.indexOf(result);
	while (messages[first - 1]?.role === "toolResult") first--;
	if (messages[first - 1]?.role !== "assistant") return false;
	const calls = toolCalls([messages[first - 1]]);
	const results = messages.slice(first, first + calls.length);
	if (!results.includes(result) || calls.some((call, i) => !call.id || call.argumentsTruncated ||
		results[i]?.role !== "toolResult" || results[i].toolCallId !== call.id ||
		toolName(call.name) !== toolName(results[i].toolName))) return false;
	let callText;
	try {
		callText = calls.map(call => {
			const args = JSON.parse(call.argumentsText);
			return "<tool_call>\n" + JSON.stringify({ name: call.name, arguments: args }) + "\n</tool_call>";
		}).join("\n");
	} catch { return false; }
	const response = results.map(r => {
		const text = r === result && originalText !== undefined ? originalText
			: r.content.filter(b => b.type === "text").map(b => b.text).join("");
		return "<tool_response>\n" + text + "\n</tool_response>";
	}).join("\n");
	return body.messages.some((m, i) => {
		const next = body.messages[i + 1];
		if (m.role !== "assistant" || next?.role !== "user") return false;
		const sent = requestText(m);
		return (sent === callText || sent.endsWith("\n" + callText)) && requestText(next) === response;
	});
}

// Skill expansion can read its own URI before the instructions reach
// the model. Once loaded, the proof permits exactly one file call.
export function verifySkillRead(messages, requests, code) {
	const result = resultFor(messages, "read", { contains: code, requests });
	const calls = toolCalls(messages);
	const readPath = c => toolName(c.name) === "read" && !c.argumentsTruncated && JSON.parse(c.argumentsText).path;
	if (calls.length === 2 && readPath(calls[0]) === "skill://audit-proof") calls.shift();
	assert(calls.length === 1 && calls[0].id === result.toolCallId &&
		["evidence.txt", "./evidence.txt"].includes(readPath(calls[0])), "Skill requires exactly one evidence.txt read and no extra tools");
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
		const delivered = requests.some(body => inbandQwen(body) ? qwenDelivery(body, messages, result, originalText)
			: body.messages.some(m => m.role === "user" && Array.isArray(m.content) &&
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

export function observeWorkbench({ check = () => {}, timeout = 30000, observe = () => {} } = {}) {
	const events = [], sent = [];
	let state, failure;
	function receive(raw) {
		const msg = JSON.parse(String(raw));
		if (msg.type === "snapshot") state = msg.state;
		else if (msg.type === "snapshot_delta") {
			if (state?.rev !== msg.baseRev) { failure = Error("Snapshot revision gap"); return; }
			state = { ...msg.state, messages: [...state.messages, ...msg.appended] };
		}
		events.push(msg);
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
		throw Error("Timed out waiting for " + label);
	}
	const wire = {
		get state() { return state; }, get id() { return state.conversationId; },
		get activity() { return state.omp.activity; }, get messages() { return state.messages; },
		events, sent, receive, wait,
		fail(error) { failure = error; },
		async ready(model) {
			await wait(() => events.some(m => m.type === "ready") && state?.omp?.ready && (!model || state.model?.id === model), "OMP binding");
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
			await wait(() => state.cwd === reply.cwd && state.omp?.ready, "workspace binding");
			return reply.cwd;
		},
		action(action, extra = {}) { wire.send({ type: "omp_activity", conversationId: wire.id, action, ...extra }); },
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
			const prior = wire.activity.events.findLast(e => e.name === "session_settled")?.at;
			const request = browser ? await browser.submit(text) : await wire.submit(text, attachments ? { attachments } : {});
			await wait(() => {
				const received = events.slice(before);
				const receipt = received.find(e => e.type === "prompt_result" && e.requestId === request.requestId && e.receipt !== "processing");
				checkTurnOwner(origin, state, receipt);
				if (state.errorMessage && !state.isStreaming && state.messages.length > previous) throw Error("OMP reported a turn error");
				return receipt?.ok &&
					!state.isStreaming && !wire.activity.pending && state.messages.length > previous &&
					wire.activity.events.some(e => e.name === "session_settled" && e.at > (prior ?? 0)) &&
					state.messages.slice(previous).some(m => m.role === "assistant");
			}, "new answer and session_settled", ms);
			return finalText(state.messages.slice(previous));
		},
	};
	return wire;
}

export async function connectWorkbench(port, { clientId = randomUUID(), wikiCwd, cookie, ...options } = {}) {
	const wire = observeWorkbench(options);
	const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws", { handshakeTimeout: 10000, ...(cookie && { headers: { Cookie: cookie } }) });
	wire.write = raw => ws.send(raw);
	wire.close = () => ws.terminate();
	ws.on("message", wire.receive);
	ws.on("error", wire.fail);
	ws.on("close", () => wire.fail(Error("WebSocket closed")));
	await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
	wire.send({ type: "hello", clientId, wikiCwd, protocolVersion: PROTOCOL_VERSION });
	return wire;
}
