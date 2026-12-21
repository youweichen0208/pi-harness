import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const eq = assert.deepEqual;
export async function verify(repo, { seed }) {
	const checks = [];
	const check = async (group, name, fn) => {
		try {
			await fn();
			checks.push({ group, name, ok: true });
		} catch (error) {
			checks.push({ group, name, ok: false, detail: String(error.message).slice(0, 600) });
		}
	};
	await check("original", "repo_tests_pass", () => {
		execFileSync("npm", ["test"], { cwd: repo, timeout: 15000, stdio: "pipe" });
	});

	const load = name => import(pathToFileURL(repo + "/src/" + name + ".js"));
	const t = "2026-05-09T00:00:00Z", now = Date.parse(t), sku = "灯-" + seed;
	const move = (id, qty, from=null, to="A", at=now) => ({ id, sku, at, qty, from, to });
	const b = (warehouse, qty) => ({ warehouse, sku, qty });
	const opening = [b("A",3),b("B",2)];
	const records = [move("end",1,"B",null,now+1000),move("x",5,"A","B"),move("y",2),move("z",5,"A","B")];
	const feed = records.map(r => JSON.stringify({ ...r, at:new Date(r.at).toISOString().replace(".000","") })).join("\n");
	const report = [{ warehouse:"A", sku, incoming:2, outgoing:5, net:-3 },{ warehouse:"B", sku, incoming:5, outgoing:0, net:5 }];
	const csv = "warehouse,sku,incoming,outgoing,net\r\nA,"+sku+",2,5,-3\r\nB,"+sku+",5,0,5\r\n";
	const header = "id,sku,at,qty,from,to";
	await check("input","csv_quotes",async()=>{
		const { parseFeed } = await load("input");
		const text = [header,' qty ,"x, ""z""",'+t+',2, , A ', "", 'a,X,'+t+',0,A,B','k,X,'+t+',1,B,B'].join("\r\n");
		eq(parseFeed(text,"csv"),{records:[{...move("qty",2),sku:'x, "z"'}],issues:[4,5].map(line=>({line,code:"INVALID"}))});
		assert.throws(()=>parseFeed("bad","csv")); assert.throws(()=>parseFeed(text,"yaml"));
	});
	await check("input","jsonl_recovery",async()=>{
		const { parseFeed } = await load("input");
		const as = change=>JSON.stringify({...move("a",3),at:t,...change});
		const src = ["",as({qty:"3"}),as({}),"{",as({id:" a "}),as({qty:4}),as({id:"y",at:"2026-02-29T00:00:00Z"}),as({id:"b",at:"2026-05-09T00:00:00.001Z"})];
		eq(parseFeed(src.join("\n"),"jsonl"),{ records:[move("a",3)],issues:[2,4,6,7,8].map(line=>({line,code:line===6?"DUPLICATE":"INVALID"})) });
	});
	await check("stock","atomic_transfer_and_ties",async()=>{
		const { apply } = await load("stock");
		const original = structuredClone({ records,opening });
		eq(apply(records,opening),{balances:[b("B",6)],applied:[records[2],records[3],records[0]],rejected:[{id:"x",code:"INSUFFICIENT"}]});
		eq({records,opening},original);
	});
	await check("stock","independent_skus",async()=>{
		const { apply } = await load("stock");
		const variant = {...move("2",3,null,"A"),sku:"0"};
		const rows = apply([move("1",5,null,"Z"),variant,move("3",1),{...move("4",1,"Z",null),sku:"0"}]);
		eq(rows.balances,[{...b("A",3),sku:"0"},b("A",1),b("Z",5)]);
		eq(rows.rejected,[{id:"4",code:"INSUFFICIENT"}]);
	});
	await check("report","window_and_net",async()=>{
		const { summarize } = await load("report");
		const all = [records[2],records[3],records[0],move("early",1,null,"Y",now-1000)];
		eq(summarize(all,{from:now,to:now+1000}), report);
		eq(summarize(all,{from:now+2000,to:now+3000}), []);
	});
	await check("report","csv_dialect",async()=>{
		const { toCsv } = await load("report");
		eq(toCsv(report),csv);
		eq(toCsv([{ ...report[0],warehouse:'a,"b"',sku:"x\ny" }]),csv.split("\r\n")[0]+'\r\n"a,""b""","x\ny",2,5,-3\r\n');
	});
	await check("integration","end_to_end",async()=>{
		const { reconcile } = await load("index");
		eq(reconcile({ text:feed+"\n!",kind:"jsonl",opening,from:now,to:now+1000 }),{
			format:"waybill/1",issues:[{line:5,code:"INVALID"}],balances:[b("B",6)],applied:[records[2],records[3],records[0]],
			rejected:[{id:"x",code:"INSUFFICIENT"}],rows:report,csv });
	});
	return checks;
}
