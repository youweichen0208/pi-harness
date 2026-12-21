import { setTimeout as delay } from "node:timers/promises";

export class TaskHubClient {
	constructor(baseUrl) {
		this.baseUrl = baseUrl.replace(/\/$/, "");
	}

	async health() {
		const res = await fetch(`${this.baseUrl}/health`);
		if (!res.ok) throw Error(`Health failed (${res.status})`);
		return res.json();
	}

	async createJob({ title, payload = {}, idempotencyKey, maxRetries = 3, retryDelayMs = 50 }) {
		const headers = { "content-type": "application/json" };
		if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
		let lastError;
		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			try {
				const res = await fetch(`${this.baseUrl}/jobs`, {
					method: "POST",
					headers,
					body: JSON.stringify({ title, payload }),
				});
				const data = await res.json().catch(() => ({}));
				if (res.ok) return data.job;
				const err = Error(data?.error?.message ?? `Create failed (${res.status})`);
				err.status = res.status;
				if (res.status >= 400 && res.status < 500) throw err;
				lastError = err;
			} catch (error) {
				if (error?.status >= 400 && error?.status < 500) throw error;
				lastError = error;
			}
			if (attempt < maxRetries) await delay(retryDelayMs);
		}
		throw lastError;
	}

	async updateStatus(id, status, { error } = {}) {
		const res = await fetch(`${this.baseUrl}/jobs/${encodeURIComponent(id)}/status`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ status, ...(error !== undefined ? { error } : {}) }),
		});
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw Error(data?.error?.message ?? `Update status failed (${res.status})`);
		return data.job;
	}

	async listJobs({ status, limit, offset } = {}) {
		const qs = new URLSearchParams();
		if (status) qs.set("status", status);
		if (limit !== undefined) qs.set("limit", String(limit));
		if (offset !== undefined) qs.set("offset", String(offset));
		const suffix = qs.toString() ? "?" + qs.toString() : "";
		const res = await fetch(`${this.baseUrl}/jobs${suffix}`);
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw Error(data?.error?.message ?? `List jobs failed (${res.status})`);
		return data.jobs;
	}

	async getMetrics() {
		const res = await fetch(`${this.baseUrl}/metrics`);
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw Error(data?.error?.message ?? `Get metrics failed (${res.status})`);
		return data;
	}

	async subscribeEvents({ lastEventId, signal, onEvent } = {}) {
		const headers = { accept: "text/event-stream" };
		if (lastEventId !== undefined && lastEventId !== null) headers["last-event-id"] = String(lastEventId);
		const res = await fetch(`${this.baseUrl}/events`, { headers, signal });
		if (!res.ok) throw Error(`Subscribe failed (${res.status})`);
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const frames = buffer.split("\n\n");
				buffer = frames.pop() ?? "";
				for (const frame of frames) {
					let id = 0, event = "message", dataLine = "";
					for (const line of frame.split("\n")) {
						if (line.startsWith("id:")) id = Number(line.slice(3).trim());
						else if (line.startsWith("event:")) event = line.slice(6).trim();
						else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
					}
					if (dataLine) onEvent?.({ id, event, data: JSON.parse(dataLine) });
				}
			}
		} catch (error) {
			if (signal?.aborted || error?.name === "AbortError") return;
			throw error;
		} finally {
			reader.releaseLock();
		}
	}
}
