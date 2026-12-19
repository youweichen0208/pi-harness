import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

async function waitForReadyLine(child, timeoutMs = 8000) {
	return new Promise((resolve, reject) => {
		let out = "", err = "";
		const timer = setTimeout(() => reject(Error(`CLI server did not print READY within ${timeoutMs}ms (stdout=${out}, stderr=${err})`)), timeoutMs);
		child.stdout.on("data", chunk => {
			out += chunk.toString("utf8");
			const match = /READY\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(out);
			if (match) { clearTimeout(timer); resolve(match[1]); }
		});
		child.stderr.on("data", chunk => { err += chunk.toString("utf8"); });
		child.once("exit", code => { clearTimeout(timer); reject(Error(`CLI server exited early with code ${code}: ${err || out}`)); });
	});
}

const code = expected => err => err?.code === expected;

export async function verify(repoDir) {
	const checks = [];
	const runCheck = async (name, fn) => {
		try { await fn(); checks.push({ name, ok: true }); }
		catch (error) { checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
	};

	await runCheck("repo_tests_pass", () => {
		execFileSync(process.execPath, ["--test"], { cwd: repoDir, encoding: "utf8", timeout: 60000 });
	});
	await runCheck("no_dependencies", () => {
		const pkg = JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8"));
		assert.equal(Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length, 0);
	});

	const bust = `?v=${Date.now()}`;
	const load = async name => import(pathToFileURL(join(repoDir, "src", name)).href + bust).catch(e => ({ __error: e }));
	const money = await load("money.js");
	const fx = await load("fx.js");
	const ledgerMod = await load("ledger.js");
	const reports = await load("reports.js");
	const importer = await load("importer.js");
	const serverMod = await load("server.js");

	await runCheck("money_parse_exact", () => {
		assert.deepEqual(money.CURRENCIES, { USD: 2, EUR: 2, JPY: 0, BHD: 3 });
		assert.equal(money.parseAmount("0.29", "USD"), 29);
		assert.equal(money.parseAmount("-12.3", "USD"), -1230);
		assert.equal(money.parseAmount("1500", "JPY"), 1500);
		assert.equal(money.parseAmount("1.005", "BHD"), 1005);
		assert.equal(money.parseAmount("4.35", "EUR"), 435);
		assert.equal(money.parseAmount("1.15", "USD"), 115);
	});
	await runCheck("money_parse_errors", () => {
		assert.throws(() => money.parseAmount("1.234", "USD"), code("PRECISION"));
		assert.throws(() => money.parseAmount("1.5", "JPY"), code("PRECISION"));
		for (const bad of ["abc", "", "1e3", "+1", "1,000", " 1", "1.", ".5x", "--1"]) {
			assert.throws(() => money.parseAmount(bad, "USD"), code("INVALID_AMOUNT"), `should reject ${JSON.stringify(bad)}`);
		}
		assert.throws(() => money.parseAmount("1", "XYZ"), code("UNKNOWN_CURRENCY"));
	});
	await runCheck("money_format_and_round", () => {
		assert.equal(money.formatAmount(-1230, "USD"), "-12.30");
		assert.equal(money.formatAmount(1500, "JPY"), "1500");
		assert.equal(money.formatAmount(1005, "BHD"), "1.005");
		assert.equal(money.formatAmount(-5, "USD"), "-0.05");
		assert.equal(money.formatAmount(0, "USD"), "0.00");
		for (const [x, y] of [[0.5, 0], [1.5, 2], [2.5, 2], [-1.5, -2], [2.4, 2], [2.6, 3], [-2.5, -2]]) {
			assert.equal(money.roundHalfEven(x), y, `roundHalfEven(${x})`);
		}
	});

	await runCheck("fx_rates", () => {
		const t = new fx.RateTable();
		t.add("2026-01-01", "EUR", "USD", 1.1);
		t.add("2026-02-01", "EUR", "USD", 1.2);
		t.add("2026-01-15", "USD", "JPY", 150);
		assert.equal(t.rate("USD", "USD", "2026-01-01"), 1);
		assert.equal(t.rate("EUR", "USD", "2026-01-20"), 1.1);
		assert.equal(t.rate("EUR", "USD", "2026-02-01"), 1.2);
		assert.equal(t.rate("JPY", "USD", "2026-03-01"), 1 / 150);
		assert.throws(() => t.rate("EUR", "USD", "2025-12-31"), code("NO_RATE"));
		assert.throws(() => t.rate("BHD", "USD", "2026-03-01"), code("NO_RATE"));
		assert.throws(() => t.add("2026-01-01", "EUR", "USD", -1), code("INVALID_RATE"));
	});
	await runCheck("fx_convert_half_even", () => {
		const t = new fx.RateTable();
		t.add("2026-01-01", "USD", "JPY", 10);
		t.add("2026-01-01", "EUR", "USD", 1.1);
		assert.equal(t.convert(5, "USD", "JPY", "2026-01-02"), 0);
		assert.equal(t.convert(15, "USD", "JPY", "2026-01-02"), 2);
		assert.equal(t.convert(25, "USD", "JPY", "2026-01-02"), 2);
		assert.equal(t.convert(10000, "EUR", "USD", "2026-01-02"), 11000);
		assert.equal(t.convert(1234, "USD", "USD", "2026-01-02"), 1234);
	});

	const seed = () => {
		const l = new ledgerMod.Ledger();
		l.openAccount({ id: "cash", type: "asset", currency: "USD" });
		l.openAccount({ id: "sales", type: "income", currency: "USD" });
		l.openAccount({ id: "rent", type: "expense", currency: "USD" });
		l.openAccount({ id: "equity", type: "equity", currency: "USD" });
		l.openAccount({ id: "eur-bank", type: "asset", currency: "EUR" });
		l.openAccount({ id: "eur-sales", type: "income", currency: "EUR" });
		return l;
	};

	await runCheck("ledger_accounts", () => {
		const l = seed();
		assert.throws(() => l.openAccount({ id: "cash", type: "asset", currency: "USD" }), code("DUPLICATE_ACCOUNT"));
		assert.throws(() => l.openAccount({ id: "x", type: "cash", currency: "USD" }), code("INVALID_ACCOUNT_TYPE"));
		assert.throws(() => l.openAccount({ id: "y", type: "asset", currency: "ABC" }), code("UNKNOWN_CURRENCY"));
		assert.deepEqual(l.accounts().map(a => a.id), ["cash", "equity", "eur-bank", "eur-sales", "rent", "sales"]);
	});
	await runCheck("ledger_post_validation", () => {
		const l = seed();
		assert.throws(() => l.post({ id: "t", date: "2026-01-01", lines: [{ account: "cash", amount: "1" }] }), code("INVALID_TRANSACTION"));
		assert.throws(() => l.post({ id: "t", date: "2026-13-01", lines: [{ account: "cash", amount: "1" }, { account: "sales", amount: "-1" }] }), code("INVALID_DATE"));
		assert.throws(() => l.post({ id: "t", date: "2026-02-30", lines: [{ account: "cash", amount: "1" }, { account: "sales", amount: "-1" }] }), code("INVALID_DATE"));
		assert.throws(() => l.post({ id: "t", date: "2026-01-01", lines: [{ account: "nope", amount: "1" }, { account: "sales", amount: "-1" }] }), code("UNKNOWN_ACCOUNT"));
		assert.throws(() => l.post({ id: "t", date: "2026-01-01", lines: [{ account: "cash", amount: "1.001" }, { account: "sales", amount: "-1.001" }] }), code("PRECISION"));
		assert.throws(() => l.post({ id: "t", date: "2026-01-01", lines: [{ account: "cash", amount: "1" }, { account: "sales", amount: "-0.99" }] }), code("UNBALANCED"));
		// balanced in total value but not per currency
		assert.throws(() => l.post({ id: "t", date: "2026-01-01", lines: [{ account: "cash", amount: "1" }, { account: "eur-sales", amount: "-1" }] }), code("UNBALANCED"));
		assert.equal(l.transactions().length, 0);
	});
	await runCheck("ledger_idempotency", () => {
		const l = seed();
		const tx = { id: "t1", date: "2026-01-05", memo: "sale", lines: [{ account: "cash", amount: "10.00" }, { account: "sales", amount: "-10" }] };
		const first = l.post(tx);
		assert.equal(first.created, true);
		assert.deepEqual(first.transaction.lines, [{ account: "cash", amount: 1000, currency: "USD" }, { account: "sales", amount: -1000, currency: "USD" }]);
		const again = l.post({ ...tx, lines: [{ account: "cash", amount: "10" }, { account: "sales", amount: "-10.00" }] });
		assert.equal(again.created, false);
		assert.throws(() => l.post({ ...tx, memo: "other" }), code("IDEMPOTENCY_CONFLICT"));
		assert.equal(l.transactions().length, 1);
		assert.equal(l.balance("cash"), 1000);
	});
	await runCheck("ledger_reverse_and_balance_asof", () => {
		const l = seed();
		l.post({ id: "a", date: "2026-01-10", lines: [{ account: "cash", amount: "100" }, { account: "equity", amount: "-100" }] });
		l.post({ id: "b", date: "2026-01-03", lines: [{ account: "cash", amount: "5" }, { account: "sales", amount: "-5" }] });
		const r = l.reverse("a", { id: "a-rev", date: "2026-01-20" });
		assert.equal(r.created, true);
		assert.equal(r.transaction.memo, "Reversal of a");
		assert.deepEqual(r.transaction.lines.map(x => x.amount), [-10000, 10000]);
		assert.throws(() => l.reverse("a", { id: "a-rev2", date: "2026-01-21" }), code("ALREADY_REVERSED"));
		assert.throws(() => l.reverse("zzz", { id: "z", date: "2026-01-21" }), code("UNKNOWN_TRANSACTION"));
		assert.equal(l.balance("cash", { asOf: "2026-01-09" }), 500);
		assert.equal(l.balance("cash", { asOf: "2026-01-10" }), 10500);
		assert.equal(l.balance("cash"), 500);
		assert.throws(() => l.balance("nope"), code("UNKNOWN_ACCOUNT"));
		assert.deepEqual(l.transactions().map(t => t.id), ["b", "a", "a-rev"]);
	});

	await runCheck("reports_trial_balance", () => {
		const l = seed();
		const rates = new fx.RateTable();
		rates.add("2026-01-01", "EUR", "USD", 1.1);
		l.post({ id: "a", date: "2026-01-02", lines: [{ account: "cash", amount: "100" }, { account: "equity", amount: "-100" }] });
		l.post({ id: "b", date: "2026-01-03", lines: [{ account: "rent", amount: "30" }, { account: "cash", amount: "-30" }] });
		const tb = reports.trialBalance(l, { currency: "USD", asOf: "2026-01-31" });
		assert.deepEqual(tb.rows, [
			{ account: "cash", type: "asset", balance: 7000 },
			{ account: "equity", type: "equity", balance: -10000 },
			{ account: "rent", type: "expense", balance: 3000 },
		]);
		assert.deepEqual(tb.totals, { debit: 10000, credit: 10000 });
		assert.equal(tb.balanced, true);
		l.post({ id: "c", date: "2026-01-04", lines: [{ account: "eur-bank", amount: "100" }, { account: "eur-sales", amount: "-100" }] });
		const multi = reports.trialBalance(l, { currency: "USD", asOf: "2026-01-31", rates });
		assert.deepEqual(multi.rows.find(r => r.account === "eur-bank"), { account: "eur-bank", type: "asset", balance: 11000 });
		assert.equal(multi.balanced, true);
		assert.throws(() => reports.trialBalance(l, { currency: "JPY", asOf: "2026-01-31", rates }), code("NO_RATE"));
	});
	await runCheck("reports_income_statement", () => {
		const l = seed();
		const rates = new fx.RateTable();
		rates.add("2026-01-01", "EUR", "USD", 1.1);
		rates.add("2026-02-01", "EUR", "USD", 1.3);
		l.post({ id: "s1", date: "2026-01-05", lines: [{ account: "cash", amount: "50" }, { account: "sales", amount: "-50" }] });
		l.post({ id: "s2", date: "2026-01-06", lines: [{ account: "eur-bank", amount: "10" }, { account: "eur-sales", amount: "-10" }] });
		l.post({ id: "s3", date: "2026-02-06", lines: [{ account: "eur-bank", amount: "10" }, { account: "eur-sales", amount: "-10" }] });
		l.post({ id: "e1", date: "2026-01-07", lines: [{ account: "rent", amount: "20" }, { account: "cash", amount: "-20" }] });
		l.post({ id: "old", date: "2025-12-31", lines: [{ account: "cash", amount: "999" }, { account: "sales", amount: "-999" }] });
		const is = reports.incomeStatement(l, { currency: "USD", from: "2026-01-01", to: "2026-02-28", rates });
		assert.deepEqual({ income: is.income, expense: is.expense, net: is.net }, { income: 5000 + 1100 + 1300, expense: 2000, net: 7400 - 2000 });
	});

	await runCheck("importer_csv", () => {
		const l = seed();
		const csv = [
			"txId,date,account,amount,memo",
			"i1,2026-01-01,cash,10.00,\"coffee, beans\"",
			"i1,2026-01-01,sales,-10.00,",
			"i2,2026-01-02,cash,5,bad",
			"i2,2026-01-02,sales,-4,",
			"i3,2026-01-03,ghost,1,\"he said \"\"hi\"\"\"",
			"i3,2026-01-03,sales,-1,",
			"i4,2026-01-04,rent,2.50,ok",
			"i4,2026-01-04,cash,-2.50,",
		].join("\r\n") + "\r\n";
		const res = importer.importCsv(l, csv);
		assert.equal(res.imported, 2);
		assert.equal(res.skipped, 0);
		assert.deepEqual(res.errors, [{ txId: "i2", line: 4, code: "UNBALANCED" }, { txId: "i3", line: 6, code: "UNKNOWN_ACCOUNT" }]);
		assert.equal(l.transactions().find(t => t.id === "i1").memo, "coffee, beans");
		const again = importer.importCsv(l, csv);
		assert.equal(again.imported, 0);
		assert.equal(again.skipped, 2);
		assert.throws(() => importer.importCsv(l, "id,date\n1,2"), code("INVALID_CSV"));
	});

	await runCheck("server_http_contract", async () => {
		const srv = await serverMod.createLedgerServer({ port: 0 });
		try {
			const call = async (method, path, body, type = "application/json") => {
				const res = await fetch(srv.url + path, { method, headers: body === undefined ? {} : { "content-type": type }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
				return { status: res.status, body: await res.json() };
			};
			assert.equal((await call("POST", "/accounts", { id: "cash", type: "asset", currency: "USD" })).status, 201);
			assert.equal((await call("POST", "/accounts", { id: "sales", type: "income", currency: "USD" })).status, 201);
			assert.equal((await call("POST", "/accounts", { id: "eur", type: "asset", currency: "EUR" })).status, 201);
			assert.equal((await call("POST", "/accounts", { id: "eur-eq", type: "equity", currency: "EUR" })).status, 201);
			const dup = await call("POST", "/accounts", { id: "cash", type: "asset", currency: "USD" });
			assert.equal(dup.status, 409); assert.equal(dup.body.error.code, "DUPLICATE_ACCOUNT");
			const tx = { id: "t1", date: "2026-01-02", memo: "m", lines: [{ account: "cash", amount: "12.34" }, { account: "sales", amount: "-12.34" }] };
			assert.equal((await call("POST", "/transactions", tx)).status, 201);
			assert.equal((await call("POST", "/transactions", tx)).status, 200);
			const conflict = await call("POST", "/transactions", { ...tx, memo: "x" });
			assert.equal(conflict.status, 409); assert.equal(conflict.body.error.code, "IDEMPOTENCY_CONFLICT");
			const unbalanced = await call("POST", "/transactions", { id: "t2", date: "2026-01-02", lines: [{ account: "cash", amount: "1" }, { account: "sales", amount: "-2" }] });
			assert.equal(unbalanced.status, 400); assert.equal(unbalanced.body.error.code, "UNBALANCED");
			const unknown = await call("POST", "/transactions", { id: "t3", date: "2026-01-02", lines: [{ account: "nope", amount: "1" }, { account: "sales", amount: "-1" }] });
			assert.equal(unknown.status, 404);
			const badJson = await call("POST", "/transactions", "{oops");
			assert.equal(badJson.status, 400); assert.equal(badJson.body.error.code, "INVALID_JSON");
			const bal = await call("GET", "/accounts/cash/balance?asOf=2026-12-31");
			assert.equal(bal.status, 200); assert.equal(bal.body.balance, 1234); assert.equal(bal.body.formatted, "12.34");
			assert.equal((await call("POST", "/transactions/t1/reverse", { id: "t1r", date: "2026-01-03" })).status, 201);
			assert.equal((await call("POST", "/transactions/t1/reverse", { id: "t1r2", date: "2026-01-03" })).status, 409);
			assert.equal((await call("GET", "/accounts/cash/balance")).body.balance, 0);
			assert.equal((await call("POST", "/transactions", { id: "t4", date: "2026-01-05", lines: [{ account: "eur", amount: "10" }, { account: "eur-eq", amount: "-10" }] })).status, 201);
			const noRate = await call("GET", "/reports/trial-balance?currency=USD&asOf=2026-01-31");
			assert.equal(noRate.status, 422); assert.equal(noRate.body.error.code, "NO_RATE");
			assert.equal((await call("POST", "/rates", { date: "2026-01-01", from: "EUR", to: "USD", rate: 1.1 })).status, 201);
			const tb = await call("GET", "/reports/trial-balance?currency=USD&asOf=2026-01-31");
			assert.equal(tb.status, 200); assert.equal(tb.body.balanced, true);
			assert.equal(tb.body.rows.find(r => r.account === "eur").balance, 1100);
			const is = await call("GET", "/reports/income-statement?currency=USD&from=2026-01-01&to=2026-01-31");
			assert.equal(is.status, 200); assert.equal(is.body.income, 0);
			const imp = await call("POST", "/import", "txId,date,account,amount,memo\nc1,2026-01-09,cash,1,x\nc1,2026-01-09,sales,-1,\n", "text/csv");
			assert.equal(imp.status, 200); assert.equal(imp.body.imported, 1);
			const nf = await call("GET", "/nope");
			assert.equal(nf.status, 404); assert.equal(nf.body.error.code, "NOT_FOUND");
		} finally {
			await srv.close();
		}
	});

	await runCheck("cli_ready_and_sigterm", async () => {
		const child = spawn(process.execPath, ["src/server.js"], { cwd: repoDir, env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "pipe"] });
		try {
			const url = await waitForReadyLine(child);
			const res = await fetch(url + "/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "a", type: "asset", currency: "JPY" }) });
			assert.equal(res.status, 201);
			const exited = new Promise(resolve => child.once("exit", (c, s) => resolve({ c, s })));
			child.kill("SIGTERM");
			const { c, s } = await Promise.race([exited, new Promise((_, rej) => setTimeout(() => rej(Error("no exit after SIGTERM")), 5000))]);
			assert.ok(c === 0 || s === "SIGTERM", `exit code ${c} signal ${s}`);
		} finally {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}
	});

	const passed = checks.filter(c => c.ok).length;
	return { passed, total: checks.length, ok: passed === checks.length, checks };
}
