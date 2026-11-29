import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { beforeEach, expect, it, vi } from "vitest";
import { builtinExtensionsState } from "../../server/builtin-extensions.js";

const settings = { backgroundEnabled: true, browserGlobalEnabled: false, desktopDefaultEnabled: true };
vi.mock("../../server/document-extension-settings.js", () => ({
	getDocumentSettings: () => settings,
	updateDocumentSettings: () => {},
}));
vi.mock("../../server/desktop-control.js", () => ({
	desktopGrant: () => ({}), desktopSupported: () => false, refreshDesktopDefaults: () => {},
}));

const source = "<inline:pi-harness-browser>";
let extension: unknown, tool: unknown, errors: unknown[], callable: boolean;
function state() {
	const session = {
		resourceLoader: { getExtensions: () => ({ extensions: extension ? [extension] : [], errors }) },
		getAllTools: () => tool ? [tool] : [],
		getCallableToolNames: () => callable ? ["embedded_browser"] : [],
		getActiveToolNames: () => [],
	} as unknown as AgentSession;
	return builtinExtensionsState(session, "conversation", true, false, true).items.find(item => item.id === "embedded-browser");
}
beforeEach(() => {
	settings.browserGlobalEnabled = false;
	extension = { path: source, commands: new Map(), tools: new Map() };
	tool = { name: "embedded_browser", sourceInfo: { path: source } };
	errors = [];
	callable = true;
});
it("reports actually loaded browser resources even when global authorization is off", () => {
	expect(state()).toMatchObject({ enabled: false, status: "loaded", tools: ["embedded_browser"] });
});
it("reports a conflicting browser tool instead of claiming the built-in resource is active", () => {
	tool = { name: "embedded_browser", sourceInfo: { path: "/tmp/user-browser.ts" } };
	expect(state()).toMatchObject({ status: "unavailable", reason: "conflict", tools: [] });
});
it("reports filtered browser resources separately from the authorization switch", () => {
	callable = false;
	expect(state()).toMatchObject({ status: "disabled", reason: "filtered" });
});
it("surfaces browser resource errors and missing registrations", () => {
	errors = [{ path: source, error: "fixture failed" }];
	expect(state()).toMatchObject({ status: "error", error: "fixture failed" });
	errors = [];
	extension = undefined;
	expect(state()).toMatchObject({ status: "unavailable", reason: "missing" });
	extension = { path: source, commands: new Map(), tools: new Map() };
	tool = undefined;
	expect(state()).toMatchObject({ status: "unavailable", reason: "missing" });
});
