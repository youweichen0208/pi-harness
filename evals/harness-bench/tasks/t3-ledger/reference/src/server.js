import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { Ledger, LedgerError } from "./ledger.js";
import { formatAmount } from "./money.js";
import { RateTable } from "./fx.js";
import { trialBalance, incomeStatement } from "./reports.js";
import { importCsv } from "./importer.js";

export async function createLedgerServer({ port = 0, host = "127.0.0.1" } = {}) {
	const ledger = new Ledger(), rates = new RateTable();
	const server = createServer(async (req, res) => {
		const reply = (status, value) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(value));
		};
		try {
			const { pathname, searchParams } = new URL(req.url, "http://localhost");
			const query = { ...Object.fromEntries(searchParams), rates };
			const [, resource, rawId, action] = pathname.split("/");
			const id = decodeURIComponent(rawId || "");
			if (req.method === "POST") {
				let text = "";
				req.setEncoding("utf8");
				for await (const chunk of req) text += chunk;
				if (pathname === "/import") return reply(200, importCsv(ledger, text));
				let body;
				try { body = JSON.parse(text || "{}"); } catch { throw new LedgerError("INVALID_JSON"); }
				if (pathname === "/accounts") return reply(201, ledger.openAccount(body));
				if (pathname === "/transactions") {
					const tx = ledger.post(body);
					return reply(tx.created ? 201 : 200, tx);
				}
				if (resource === "transactions" && action === "reverse") return reply(201, ledger.reverse(id, body));
				if (pathname === "/rates") {
					rates.add(body.date, body.from, body.to, body.rate);
					return reply(201, { ok: true });
				}
			} else if (req.method === "GET") {
				if (resource === "accounts" && action === "balance") {
					const balance = ledger.balance(id, query);
					return reply(200, { account: id, balance, formatted: formatAmount(balance, ledger.account(id).currency) });
				}
				if (pathname === "/reports/trial-balance") return reply(200, trialBalance(ledger, query));
				if (pathname === "/reports/income-statement") return reply(200, incomeStatement(ledger, query));
			}
			throw new LedgerError("NOT_FOUND");
		} catch ({ code, message }) {
			const statuses = { NOT_FOUND: 404, UNKNOWN_ACCOUNT: 404, UNKNOWN_TRANSACTION: 404, DUPLICATE_ACCOUNT: 409,
				IDEMPOTENCY_CONFLICT: 409, ALREADY_REVERSED: 409, NO_RATE: 422 };
			reply(statuses[code] ?? 400, { error: { code, message } });
		}
	});
	server.listen(port, host);
	await once(server, "listening");
	return { ledger, rates, url: "http://" + host + ":" + server.address().port, close: () => new Promise(resolve => server.close(resolve)) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const api = await createLedgerServer({ port: Number(process.env.PORT || 0) });
	console.log("READY " + api.url);
	for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => api.close());
}
