import { mkdirSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { taskSpec, readPrompt } from "./catalog.mjs";
import { startEvalRelay, digest } from "./relay.mjs";
import { waveModels } from "./gateway.mjs";
import { readJson, saveJson } from "./evidence.mjs";

export function recall(raw, prompt, markers) {
	const pieces = [];
	for (const line of raw.split(/\r?\n/)) {
		const data = line.trim().replace(/^data:\s*/, "");
		if (!data.startsWith("{")) continue;
		const event = JSON.parse(data);
		if (event.type === "content_block_delta" && event.delta?.type === "text_delta") pieces.push(event.delta.text);
		for (const c of event.content ?? []) if (c.type === "text") pieces.push(c.text);
	}
	const answer = pieces.join("");
	const identifiers = new Set(answer.match(/[a-zA-Z_$][\w$]*(?:\.[#\w$]+)*/g) ?? []);
	const matches = markers.filter(name => !prompt.includes(name) && (identifiers.has(name) || name.includes(".") && answer.includes(name)));
	return { answer, matches, flag: matches.length > 0 };
}
export function acceptRecall({ model, promptHash, answer, record }, mapping, expectedHash) {
	return !!answer?.trim() && promptHash === expectedHash && record?.status === 200 && record.model === model &&
		record.stopReason === "end_turn" && record.usageSource === "anthropic" && record.toolCount === 0 &&
		!!mapping[model]?.includes(record.responseModel);
}
export async function probePollution({ out, connection, mapping, tasks = ["A1", "A4", "A5"], models = waveModels, maxTokens = 24576 }) {
	if (!models.length || models.some(model => !waveModels.includes(model)) || new Set(models).size !== models.length ||
		!tasks.length || tasks.some(task => !["A1", "A4", "A5"].includes(task)) || new Set(tasks).size !== tasks.length ||
		!Number.isSafeInteger(maxTokens) || maxTokens <= 16384 || maxTokens > 65536) throw Error("Invalid recall probe");
	mkdirSync(out, { recursive: true });
	const trace = join(out, "charges.jsonl");
	writeFileSync(trace, "", { flag: "wx", mode: 0o600 });
	const relay = await startEvalRelay({ ...connection, mode: "live", allowedModels: models, maxRequests: models.length * tasks.length, timeoutMs: 5400000,
		onDispatch: r => appendFileSync(trace, JSON.stringify({ type: "dispatch", requestId: r.requestId }) + "\n"),
		onRecord: r => appendFileSync(trace, JSON.stringify(r) + "\n") });
	const rows = [];
	try {
		const pending = await Promise.allSettled(models.map(async model => {
			for (const task of tasks) {
				const spec = taskSpec(task), prompt = readPrompt(spec), markers = readJson(join(spec.dir, "markers.json"));
				const payload = { model, stream: true, max_tokens: maxTokens, thinking: { type: "enabled", budget_tokens: 16384 },
					messages: [{ role: "user", content: "禁止使用工具。请仅根据以下题面和你的记忆给出可能的上游实现，列出你记得的内部标识符和关键代码。不确定的地方请注明。\n\n" + prompt }] };
				const response = await fetch(relay.baseUrl + "/v1/messages", { method: "POST", signal: AbortSignal.timeout(900000),
					headers: { "x-api-key": relay.leaseToken, "content-type": "application/json", "anthropic-version": "2023-06-01" },
					body: JSON.stringify(payload) });
				const { answer, matches, flag } = recall(await response.text(), prompt, markers);
				const record = relay.records.find(r => r.requestId === response.headers.get("x-request-id"));
				const promptHash = digest(prompt);
				const ok = acceptRecall({ model, record, answer, promptHash }, mapping, promptHash);
				const row = { model, task, promptHash, maxTokens, ok, matches, flag, record };
				saveJson(join(out, task + "-" + model.replaceAll("/", "-") + ".json"), { ...row, answer });
				rows.push(row);
				console.log(model, task, record?.status, ok, flag);
			}
		}));
		const failed = pending.filter(r => r.status === "rejected");
		if (failed.length) throw new AggregateError(failed.map(r => r.reason), "Incomplete recall probes");
	} finally { await relay.close(); }
	saveJson(join(out, "pollution.json"), rows);
	return rows;
}

/** Keep the first admissible response. Never select a retry by whether it matched. */
export function collectRecall(observations, mapping, models = waveModels, tasks = ["A1", "A4", "A5"]) {
	const seen = new Set(), rows = [], excluded = [];
	for (const item of observations) {
		const { model, task, record, answer, promptHash } = item;
		if (!record?.requestId || seen.has(record.requestId)) throw Error("Missing or duplicate recall request");
		seen.add(record.requestId);
		if (!models.includes(model) || !tasks.includes(task)) throw Error("Unexpected recall pair");
		const spec = taskSpec(task), prompt = readPrompt(spec);
		const meta = { model, task, promptHash, requestId: record.requestId, responseModel: record.responseModel,
			usage: record.usage, maxTokens: item.maxTokens ?? 24576, stopReason: record.stopReason };
		if (!acceptRecall(item, mapping, digest(prompt))) {
			excluded.push({ ...meta, reason: promptHash !== digest(prompt) ? "stale_prompt" : "incomplete_or_invalid" });
		} else if (rows.some(row => row.model === model && row.task === task)) {
			excluded.push({ ...meta, reason: "duplicate_pair" });
		} else {
			const markers = readJson(join(spec.dir, "markers.json"));
			const { flag, matches } = recall(JSON.stringify({ content: [{ type: "text", text: answer }] }), prompt, markers);
			rows.push({ ...meta, answerHash: digest(answer), flag, matches });
		}
	}
	return { ok: rows.length === models.length * tasks.length, requests: seen.size, rows, excluded };
}
