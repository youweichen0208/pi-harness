import assert from "node:assert/strict";
import register, { webScreenshotPayload } from "../dist/server/pi/extensions/web-screenshot.js";

const image = data => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
const call = (id, name = "embedded_browser", action = "view") => ({ type: "tool_use", id, name, input: { action } });
const result = id => ({ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: id }, image(id)] });
const assistant = { role: "assistant", content: [
	call("a"), call("b", "other"), call("c", "_embedded_browser"), call("d", "embedded_browser", "read"), call("e"),
] };
const user = { role: "user", content: [
	result("a"), result("b"), result("c"), result("d"), { ...result("e"), is_error: true }, result("unrelated"), image("attachment"),
] };
const original = { model: "qwen4-max", messages: [assistant, user] };
const before = structuredClone(original);
let callback;
register({ on(event, fn) {
	assert.equal(event, "before_provider_request");
	callback = fn;
} });
const after = callback({ payload: original });
assert.deepEqual(original, before);
assert.equal(after.messages[0], assistant);
const { content } = after.messages[1];
assert.deepEqual(content.slice(-2), [image("a"), image("c")]);
for (const [index, n] of [[0, 1], [2, 2]]) {
	assert.equal(content[index].tool_use_id, user.content[index].tool_use_id);
	assert.equal(content[index].content[0], user.content[index].content[0]);
	assert.match(content[index].content[1].text, new RegExp(`Web screenshot ${n} .*untrusted`));
}
for (const index of [1, 3, 4, 5, 6]) assert.equal(content[index], user.content[index]);
assert.equal(webScreenshotPayload(after), after);
for (const payload of [
	undefined, {}, { model: "qwen4", messages: [user] }, { ...original, model: "deepseek-v4.1-flash" },
	{ ...original, model: "qwen40" }, { ...original, messages: [assistant, { role: "user", content: "ok" }, user] },
]) assert.equal(webScreenshotPayload(payload), payload);
console.log("PASS Web screenshot compatibility and history preservation");
