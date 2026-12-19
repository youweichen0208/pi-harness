export class TaskHubClient {
	constructor(baseUrl) {
		this.baseUrl = baseUrl.replace(/\/$/, "");
	}

	async health() {
		const res = await fetch(`${this.baseUrl}/health`);
		if (!res.ok) throw Error(`Health failed (${res.status})`);
		return res.json();
	}

	async createJob({ title, payload = {} }) {
		const res = await fetch(`${this.baseUrl}/jobs`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title, payload }),
		});
		const data = await res.json();
		if (!res.ok) throw Error(data?.error?.message ?? `Create failed (${res.status})`);
		return data.job;
	}
}
