import { expect, it } from "vitest";
import { modelEndpoint, modelIdList, modelTemplate, type ModelApi } from "../../web/src/model-setup.js";

it("splits pasted model lists, preserving the first spelling and order of case-sensitive IDs", () => {
	expect(modelIdList([" qwen3.6-plus\r\ncompany/model:1, qwen3.6-plus，small", "small\tSmall", "  "]))
		.toEqual(["qwen3.6-plus", "company/model:1", "small", "Small"]);
	expect(modelIdList(["", " , ，\t\n"])).toEqual([]);
});

it("keeps Bailian provider ids distinct and uses the SDK's base URL for each API", () => {
	const names = new Set();
	for (const [api, route] of [
		["anthropic-messages", "/apps/anthropic/v1/messages"],
		["openai-completions", "/compatible-mode/v1/chat/completions"],
		["openai-responses", "/compatible-mode/v1/responses"],
	] as const) {
		const { provider, baseUrl, modelId } = modelTemplate("bailian", api);
		names.add(provider);
		expect(modelId).toBe("qwen3.6-plus");
		const requestUrl = "https://dashscope.aliyuncs.com" + route;
		for (const input of [baseUrl, baseUrl + "/", requestUrl, requestUrl + "/"]) {
			expect(modelEndpoint(input, api)).toEqual({ baseUrl, requestUrl });
		}
	}
	expect(names.size).toBe(3);
});

it("keeps custom gateway paths and rejects remote HTTP, credentials and mismatched routes", () => {
	const api: ModelApi = "openai-completions";
	for (const baseUrl of ["https://api.example.org/team/v1", "http://localhost:8800", "http://127.0.0.1:8800", "http://[::1]:8800"]) {
		expect(modelEndpoint(baseUrl, api)?.requestUrl).toBe(baseUrl + "/chat/completions");
	}
	for (const url of ["", "http://remote.example.org", "https://test@example.org", "https://example.org?key=secret", "https://example.org/#", "https://example.org/v1/messages", "https://example.org/v1/responses"]) {
		expect(modelEndpoint(url, api)).toBeNull();
	}
});
