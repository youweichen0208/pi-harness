import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

export async function verify(repoDir) {
	const checks = [];
	const runCheck = async (name, fn) => {
		try {
			await fn();
			checks.push({ name, ok: true });
		} catch (error) {
			checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
		}
	};

	await runCheck("repo_tests_pass", () => {
		execFileSync(process.execPath, ["--test", "tests/basic.test.js"], { cwd: repoDir, encoding: "utf8", timeout: 15000 });
	});

	const modUrl = pathToFileURL(join(repoDir, "src/kv-line.js")).href + `?v=${Date.now()}`;
	const fmtUrl = pathToFileURL(join(repoDir, "src/format.js")).href + `?v=${Date.now()}`;
	const { parseKvLine } = await import(modUrl);
	const { formatKvLine } = await import(fmtUrl);

	await runCheck("trailing_empty_value", () => {
		assert.deepEqual(parseKvLine("user=alice note="), { user: "alice", note: "" });
	});

	await runCheck("mid_line_and_trailing_empty", () => {
		assert.deepEqual(parseKvLine("a= b=1 c="), { a: "", b: "1", c: "" });
	});

	await runCheck("escaped_quotes_inside_quoted", () => {
		assert.deepEqual(parseKvLine('msg="say \\"hi\\"" ok=1'), { msg: 'say "hi"', ok: "1" });
	});

	await runCheck("escaped_backslash_and_quote_combo", () => {
		assert.deepEqual(parseKvLine('msg="say \\"hi\\" \\\\ path=C:\\\\tmp" ok=1'), {
			msg: 'say "hi" \\ path=C:\\tmp',
			ok: "1",
		});
	});

	await runCheck("trailing_escaped_backslash_before_closing_quote", () => {
		assert.deepEqual(parseKvLine('dir="C:\\\\work\\\\" next=ok'), {
			dir: "C:\\work\\",
			next: "ok",
		});
	});

	await runCheck("empty_quoted_value", () => {
		assert.deepEqual(parseKvLine('a="" b="x"'), { a: "", b: "x" });
	});

	await runCheck("format_parse_roundtrip_special_chars", () => {
		const sample = {
			empty: "",
			quote: 'a "quoted" word',
			slash: "C:\\Users\\demo\\",
			combo: 'end with \\" and \\\\',
			plain: "simple",
		};
		assert.deepEqual(parseKvLine(formatKvLine(sample)), sample);
	});

	const passed = checks.filter(c => c.ok).length;
	return { passed, total: checks.length, ok: passed === checks.length, checks };
}
