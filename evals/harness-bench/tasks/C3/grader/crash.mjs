import { open } from "/work/src/server.js";
const app = await open({
	directory: process.argv[2], now: () => 1000, leaseMs: 50, maxAttempts: Number(process.argv[3]),
	send: async () => {
		console.log("IN_FLIGHT");
		return new Promise(() => {});
	},
});
const post = (route, body) => fetch(app.url + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
await post("/subscriptions", { topic: "x", url: "http://127.0.0.1:39841", secret: "s" });
await post("/events", { topic: "x", data: {} });
await post("/drain");
