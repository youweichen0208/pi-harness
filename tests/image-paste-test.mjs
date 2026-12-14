// A real, local vision-capable fixture observes exactly one accepted image.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("image-paste", async c => {
	c.reply = () => "image received";
	const wire = await c.start({ vision: true });
	const png = await readFile(new URL("../build/icon.png", import.meta.url));
	const image = (name, imageData) => ({ path: "", name, imageData, mimeType: "image/png" });
	const attachments = [image("粘贴测试.png", png.toString("base64")), image("超大.png", "A".repeat(3 * 1024 * 1024))];
	assert.equal(await wire.turn("描述这张图片", { attachments }), "image received");
	const warnings = wire.events.filter(e => e.type === "notice" && e.level === "warning" && e.text.includes("超大.png"));
	assert.equal(warnings.length, 1);
	assert.match(warnings[0].text, /2MB/);
	const images = wire.messages.find(m => m.role === "user").content.filter(b => b.type === "image");
	assert.equal(images.length, 1);
	assert.match(images[0].dataUrl, /^data:image\/(?:png|jpeg|webp);base64,/);
	assert.equal(c.requests.length, 1);
	const parts = c.requests[0].messages.findLast(m => m.role === "user").content;
	const inputs = parts.filter(p => p.type === "image");
	assert.equal(inputs.length, 1);
	assert.equal(inputs[0].source.type, "base64");
	assert.match(inputs[0].source.media_type, /^image\//);
	assert(Buffer.from(inputs[0].source.data, "base64").length > 100);
	assert(!parts.some(p => p.text?.includes("超大.png")));
});
