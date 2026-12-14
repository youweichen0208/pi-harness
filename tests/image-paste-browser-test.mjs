// Paste, drop, file picker and removal, followed by an image-only OMP prompt.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("image-paste-browser", async c => {
	c.reply = () => "Received both images";
	const wire = await c.start({ vision: true });
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	const add = async (drop, width) => input.evaluate(async (ta, { drop, width }) => {
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = width * .75;
		const cx = canvas.getContext("2d");
		const gradient = cx.createLinearGradient(0, 0, width, canvas.height);
		gradient.addColorStop(0, "#f00");
		gradient.addColorStop(1, "#00f");
		cx.fillStyle = gradient;
		cx.fillRect(0, 0, width, canvas.height);
		const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
		const dt = new DataTransfer();
		dt.items.add(new File([png], drop ? "drop-big.png" : "pasted.png", { type: "image/png" }));
		if (drop) ta.closest(".inputbar").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
		else ta.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
		return canvas.toDataURL().split(",")[1];
	}, { drop, width });
	const chips = page.locator(".attach-chip.image");
	const small = await add(false, 32);
	await chips.first().waitFor();
	await add(true, 4000);
	await chips.nth(1).waitFor();
	await page.locator('.inputbar input[type="file"]').first().setInputFiles({
		name: "upload-me.png", mimeType: "image/png", buffer: Buffer.from(small, "base64"),
	});
	await chips.nth(2).waitFor();
	await chips.first().locator(".attach-remove").click();
	assert.equal(await chips.count(), 2);
	assert.equal((await input.inputValue()).trim(), "");
	await page.locator(".composer-action.send").click();
	await c.browser.answerVisible("Received both images");
	await wire.wait(() => !wire.state.isStreaming && wire.activity.events.some(e => e.name === "session_settled"), "image prompt settlement");
	assert.equal(await chips.count(), 0);
	const images = c.requests[0].messages.at(-1).content.filter(b => b.type === "image");
	assert.equal(images.length, 2);
	const sent = wire.sent.find(m => m.type === "prompt").attachments;
	assert.deepEqual(sent.map(a => a.name), ["drop-big.png", "upload-me.png"]);
	const widths = await page.evaluate(async urls => Promise.all(urls.map(async url => {
		const image = new Image();
		image.src = url;
		await image.decode();
		return image.naturalWidth;
	})), [
		...sent.map(a => "data:" + a.mimeType + ";base64," + a.imageData),
		...images.map(b => "data:" + b.source.media_type + ";base64," + b.source.data),
	]);
	// Check client downsampling on the actual WebSocket payload. OMP can
	// independently upscale very small inputs ahead of the provider request.
	assert.deepEqual(widths.slice(0, 2), [1568, 32]);
	assert(widths[2] > widths[3] && widths[2] <= 1568 && widths[3] > 0);
	const preview = page.locator(".msg-user img");
	await preview.first().waitFor();
	assert((await preview.count()) >= 2);
	c.evidence.push("clipboard, drop, picker, removal, image-only send, decoded provider images and visible previews");
}, { browser: true });
