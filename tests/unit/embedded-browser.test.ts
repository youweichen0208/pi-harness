import { describe, expect, it } from "vitest";
import { embeddedBrowser } from "../../server/embedded-browser.js";

interface BrowserTool {
	description: string;
	promptGuidelines?: string[];
	parameters: { properties: Record<string, unknown>; required?: string[]; if?: unknown; then?: unknown };
	execute(id: string, args: Record<string, unknown>, signal?: AbortSignal, update?: unknown, ctx?: { model?: { input: string[] } }): Promise<unknown>;
}

function tool(): BrowserTool {
	let registered: BrowserTool | undefined;
	embeddedBrowser("client", () => "owner")({ registerTool: (definition: BrowserTool) => { registered = definition; } } as never);
	if (!registered) throw new Error("embedded_browser was not registered");
	return registered;
}

const ctx = { model: { input: ["text", "image"] } };
/** An aborted signal stops execute at the availability check, so a call that passed argument validation is observable without a live Electron IPC channel. */
const aborted = () => AbortSignal.abort();
const unavailable = "Browser unavailable for this conversation.";

describe("embedded_browser snapshot contract", () => {
	it("keeps snapshot optional in the schema so the SDK validator cannot reject a URL action", () => {
		const { parameters } = tool();
		expect(parameters.if).toBeUndefined();
		expect(parameters.then).toBeUndefined();
		expect(parameters.required ?? []).not.toContain("snapshot");
		expect(parameters.properties.snapshot).toBeDefined();
	});

	it("rejects element and coordinate actions without a snapshot, with recovery guidance", async () => {
		const { execute } = tool();
		for (const action of ["click", "fill", "type", "key", "scroll", "clickAt", "scrollAt"]) {
			await expect(execute("call", { action, element: 1, text: "x", x: 1, y: 1, key: "Enter", direction: "down" }, aborted(), undefined, ctx))
				.rejects.toThrow(/^Missing snapshot\. Required for click, fill, type, key, scroll, clickAt and scrollAt: copy the exact snapshot string from the latest read or view\./);
		}
	});

	it("treats a blank snapshot as missing", async () => {
		const { execute } = tool();
		await expect(execute("call", { action: "click", element: 1, snapshot: "   " }, aborted(), undefined, ctx)).rejects.toThrow(/^Missing snapshot\./);
	});

	it("lets observation and URL-only actions through without a snapshot", async () => {
		const { execute } = tool();
		for (const action of ["read", "view", "find", "tabs", "openTab", "navigate", "selectTab"]) {
			await expect(execute("call", { action, url: "https://example.com" }, aborted(), undefined, ctx)).rejects.toThrow(unavailable);
		}
	});

	it("lets an element action through once a snapshot is supplied", async () => {
		const { execute } = tool();
		await expect(execute("call", { action: "fill", element: 1, text: "x", snapshot: "token" }, aborted(), undefined, ctx)).rejects.toThrow(unavailable);
	});

	it("explains both closed-panel errors and the purpose semantics", () => {
		const { description, promptGuidelines } = tool();
		expect(promptGuidelines?.join(" ")).toMatch(/browser control is inactive or that the Browser panel must be visible, ask the user to open the Browser panel in this conversation, then retry/);
		expect(description).toMatch(/openTab, navigate and selectTab do not/);
		expect(description).toMatch(/purpose is shown to the user when a confirmation is required; it never triggers a confirmation by itself/);
	});
});
