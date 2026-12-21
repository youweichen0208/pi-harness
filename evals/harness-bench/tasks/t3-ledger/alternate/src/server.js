import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { Ledger, LedgerError } from "./ledger.js";
import { RateTable } from "./fx.js";
import { trialBalance, incomeStatement } from "./reports.js";
import { formatAmount } from "./money.js";
import { importCsv } from "./importer.js";

const statuses = { NOT_FOUND:404, UNKNOWN_TRANSACTION:404, UNKNOWN_ACCOUNT:404, DUPLICATE_ACCOUNT:409,
	IDEMPOTENCY_CONFLICT:409,ALREADY_REVERSED:409,NO_RATE:422 };
export async function createLedgerServer({port=0,host="127.0.0.1"}={}) {
	const ledger = new Ledger(), rates = new RateTable();
	function route(method, path, params, data) {
		const options = { ...Object.fromEntries(params),rates };
		if (method==="POST") {
			if (path==="/import") return [200,importCsv(ledger,data)];
			const x = JSON.parse(data);
			if (path==="/rates") { rates.add(x.date,x.from,x.to,x.rate); return [201,{ok:true}]; }
			if (path==="/accounts") return [201,{account: ledger.openAccount(x)}];
			if (path==="/transactions") {
				const {created,transaction} = ledger.post(x);
				return [created ? 201 : 200,{transaction}];
			}
			const reverse = /^\/transactions\/([^/]+)\/reverse$/.exec(path);
			if (reverse) return [201,{transaction:ledger.reverse(decodeURIComponent(reverse[1]),x).transaction}];
		} else if (method==="GET") {
			if (path==="/reports/trial-balance") return [200,trialBalance(ledger,options)];
			if (path==="/reports/income-statement") return [200,incomeStatement(ledger,options)];
			const match = /^\/accounts\/([^/]+)\/balance$/.exec(path);
			if (match) {
				const id=decodeURIComponent(match[1]), balance=ledger.balance(id,options);
				const account = ledger.accounts().find(a=>a.id===id);
				return [200,{account:id,balance,formatted:formatAmount(balance,account.currency)}];
			}
		}
		throw new LedgerError("NOT_FOUND");
	}
	const http = createServer(async (req,res) => {
		res.setHeader("content-type","application/json");
		try {
			const {pathname,searchParams} = new URL(req.url,"http://localhost");
			const buf = [];
			for await (const part of req) buf.push(part);
			const [status,result] = route(req.method,pathname,searchParams,Buffer.concat(buf).toString());
			res.statusCode = status;
			res.end(JSON.stringify(result));
		} catch (e) {
			const code = e.code ?? "INVALID_JSON";
			res.statusCode = statuses[code] ?? 400;
			res.end(JSON.stringify({ error:{code,message:e.message} }));
		}
	});
	http.listen(port,host);
	await once(http,"listening");
	return {url:"http://"+host+":"+http.address().port,ledger,rates,close:()=>new Promise(resolve=>http.close(resolve))};
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
	const api = await createLedgerServer({port:Number(process.env.PORT || 0)});
	console.log("READY "+api.url);
	process.once("SIGTERM",api.close);
	process.once("SIGINT",api.close);
}
