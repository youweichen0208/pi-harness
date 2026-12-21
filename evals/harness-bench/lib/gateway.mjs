import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { startEvalRelay } from "./relay.mjs";

export const waveModels = ["qwen4-max", "volcengine/deepseek-v4.1-flash", "moonshot/kimi-k3.1-pro"];
export const plainModelNames = Object.freeze(Object.fromEntries(waveModels.map(model => [model, model.split("/").at(-1)])));

export async function relaySecret(input=process.stdin,output=process.stderr) {
	const terminal=!!input.isTTY;
	const muted=new Writable({write(_data,_encoding,done){done();}});
	const lines=createInterface({input,output:muted,terminal,historySize:0});
	try {
		if(terminal) output.write("Relay ready. Waiting for one hidden line of input.\n");
		return await new Promise((resolve,reject)=>{
			lines.once("line",resolve);
			lines.once("SIGINT",()=>reject(Error("Relay input cancelled")));
			lines.once("close",()=>resolve(""));
			lines.once("error",reject);
		});
	} finally {
		lines.close();
		input.pause();
		muted.destroy();
	}
}

/** Called on the orchestrator only. The execution environment receives just the relay lease. */
export function gateway(url = process.env.ANTHROPIC_BASE_URL, token = process.env.ANTHROPIC_AUTH_TOKEN, modelNames = "original") {
	if (!url || !token) throw Error("Set ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN on the relay host");
	if (!["original", "plain"].includes(modelNames)) throw Error("Invalid gateway model names");
	const endpoint = new URL(url);
	if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
		throw Error("Expected an HTTPS gateway without embedded credentials or query parameters");
	}
	const upstreamUrl = endpoint.href.replace(/\/$/, "");
	const profile = modelNames === "plain" ? { upstreamModels: plainModelNames } : {};
	// Bind the transport mapping to the evidence. The registered model IDs and seeds stay fixed.
	const identity = modelNames === "original" ? upstreamUrl : JSON.stringify([upstreamUrl, plainModelNames]);
	return {
		upstreamUrl, ...profile,
		gatewayId: createHash("sha256").update(identity).digest("hex"),
		getUpstreamAuth: async () => ({ apiKey: token }),
	};
}

export async function probeMapping({ outDir, connection, models = waveModels, repeats = 20, budget = 60, onProbe = () => {} }) {
	if (!models.length || models.some(m => !waveModels.includes(m)) || new Set(models).size !== models.length ||
		!Number.isSafeInteger(repeats) || repeats <= 0 || repeats > 20 || models.length * repeats > budget) {
		throw Error("Invalid model probe plan or insufficient budget");
	}
	mkdirSync(outDir, { recursive: true });
	const path = join(outDir, "probes.jsonl");
	writeFileSync(path, "", { flag: "wx", mode: 0o600 });
	const mapping = Object.fromEntries(models.map(model => [model, []]));
	const relay = await startEvalRelay({
		mode: "live", ...connection, allowedModels: models, maxRequests: models.length * repeats, timeoutMs: 30 * 60_000,
		onRecord: rec => appendFileSync(path, JSON.stringify(rec) + "\n"),
	});
	try {
		for (let i = 0; i < repeats; i++) for (const model of models) {
			const response = await fetch(relay.baseUrl + "/v1/messages", {
				method: "POST", signal: AbortSignal.timeout(90_000),
				headers: { "x-api-key": relay.leaseToken, "content-type": "application/json", "anthropic-version": "2023-06-01" },
				body: JSON.stringify({ model, stream: true, max_tokens: 64, messages: [{ role: "user", content: "Reply only OK. Check " + (i + 1) }] }),
			});
			await response.arrayBuffer();
			const record = relay.records.at(-1);
			if (!response.ok || record?.status !== 200 || !record.responseModel || record.usageSource !== "anthropic") {
				throw Error("Unverified gateway response for " + model + " (HTTP " + response.status + "), stopping probes");
			}
			if (!mapping[model].includes(record.responseModel)) mapping[model].push(record.responseModel);
			onProbe({ model, responseModel: record.responseModel, count: i + 1 });
		}
		const result = { gatewayId: connection.gatewayId, models, repeats, mapping, confirmed: false, requests: relay.requests,
			...(connection.upstreamModels ? { upstreamModels: connection.upstreamModels } : {}) };
		writeFileSync(join(outDir, "mapping.json"), JSON.stringify(result, null, 2), { flag: "wx", mode: 0o600 });
		return result;
	} finally { await relay.close(); }
}
