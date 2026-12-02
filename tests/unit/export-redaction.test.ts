import { describe, expect, it } from "vitest";
import { redactExport } from "../../server/export-redaction.js";

describe("export copy redaction", () => {
	it("recognizes named service and environment credentials", () => {
		const source = { CODEHUB_TOKEN: "fake-codehub", WEKNORA_PASSWORD: "fake-weknora", text: "WELINK_TOKEN=fake-welink\nexport PORTAL_ADMIN_PASSWORD='fake-admin'\nRepeated fake-codehub fake-weknora fake-welink fake-admin" };
		const safe = JSON.stringify(redactExport(source).value);
		for (const secret of ["fake-codehub", "fake-weknora", "fake-welink", "fake-admin"]) expect(safe).not.toContain(secret);
	});
	it("scans all branches and replaces repeated secrets without changing the source", () => {
		const input = { systemPrompt: "password=example-password", branches: [{ token: "example-token" }], tools: [{ description: "Bearer example-bearer" }], renderedTools: "example-password example-token example-bearer", connection: "postgres://user:pass@localhost/db" };
		const original = JSON.stringify(input);
		const { value, summary } = redactExport(input);
		expect(JSON.stringify(input)).toBe(original);
		for (const secret of ["example-password", "example-token", "example-bearer", "postgres://user:pass@localhost/db"]) expect(JSON.stringify(value)).not.toContain(secret);
		expect(summary.counts).toEqual({ password: 1, token: 1, bearer: 1, connection: 1 });
		expect(summary.replacements).toBe(7);
	});
	it("handles private keys, serialized arguments and escaped rendered copies", () => {
		const key = "-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----";
		const input = { argumentsText: JSON.stringify({ password: 'fake<&"secret', api_key: "fake-key" }), key, repeated: key, rendered: "fake&lt;&amp;&quot;secret" };
		const { value } = redactExport(input);
		expect(value.key).toBe("[REDACTED]");
		expect(value.repeated).toBe("[REDACTED]");
		expect(value.rendered).toBe("[REDACTED]");
		expect(JSON.parse(value.argumentsText)).toEqual({ password: "[REDACTED]", api_key: "[REDACTED]" });
	});
	it("preserves ordinary data and is idempotent", () => {
		const input = { text: "The token count is unknown", count: 42, empty: null };
		expect(redactExport(input).value).toEqual(input);
		const once = redactExport({ password: "fake-secret" }).value;
		expect(redactExport(once).value).toEqual(once);
	});
});

import { redactNativeHtml, redactNativeJsonl } from "../../server/native-export-redaction.js";
it("decodes the native payload and redacts both payload and shell copies", () => {
	const data = { header: { type: "session" }, entries: [{ password: "fake-native-secret" }], systemPrompt: "fake-native-secret", renderedTools: { resultHtml: "<b>fake-native-secret</b>" } };
	const html = '<title>fake-native-secret</title><script id="session-data" type="application/json">' + Buffer.from(JSON.stringify(data)).toString("base64") + "</script>";
	const result = redactNativeHtml(html).value;
	expect(result).not.toContain("fake-native-secret");
	const payload = JSON.parse(Buffer.from(result.match(/application\/json">([^<]+)/)![1], "base64").toString());
	expect(JSON.stringify(payload)).not.toContain("fake-native-secret");
	expect(payload.entries[0].password).toBe("[REDACTED]");
	expect(() => redactNativeHtml("<html>password=secret</html>")).toThrow();
	expect(() => redactNativeHtml(html + html)).toThrow();
});
it("keeps redacted JSONL parseable", () => {
	const result = redactNativeJsonl('{"password":"fake-jsonl"}\n{"text":"fake-jsonl"}\n').value;
	expect(result.split("\n").filter(Boolean).map(line => JSON.parse(line))).toEqual([{ password: "[REDACTED]" }, { text: "[REDACTED]" }]);
});
