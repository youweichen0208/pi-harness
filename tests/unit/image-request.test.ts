import { expect, test } from "vitest";
import { imageModelKey, imageRequestText } from "../../web/src/image-request.js";
const model = { provider: "fixture", id: "shared", name: "Picture" };
test("image intent identifies provider and model, omits default option values and preserves the description", () => {
	const request = imageRequestText("  A blue bird  ", model, "", "", true);
	expect(request).toContain('"provider":"fixture","id":"shared"');
	expect(request).not.toContain('"aspectRatio":');
	expect(request).not.toContain('"size":');
	expect(request).toContain("Description: A blue bird");
	expect(imageRequestText("鸟", model, "16:9", "2K", false)).toContain('"aspectRatio":"16:9","size":"2K"');
	expect(imageModelKey(model)).not.toBe(imageModelKey({ ...model, provider: "other" }));
});
