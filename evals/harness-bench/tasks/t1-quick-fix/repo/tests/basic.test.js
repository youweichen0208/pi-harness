import test from "node:test";
import assert from "node:assert/strict";
import { parseKvLine } from "../src/kv-line.js";
import { formatKvLine } from "../src/format.js";

test("parses simple key=value pairs", () => {
	assert.deepEqual(parseKvLine("level=info service=auth code=200"), {
		level: "info",
		service: "auth",
		code: "200",
	});
});

test("parses quoted values with spaces", () => {
	assert.deepEqual(parseKvLine('level=warn msg="slow query detected" ms=42'), {
		level: "warn",
		msg: "slow query detected",
		ms: "42",
	});
});

test("round-trips simple objects through formatKvLine", () => {
	const input = { level: "info", msg: "hello world", user: "alice" };
	assert.deepEqual(parseKvLine(formatKvLine(input)), input);
});
