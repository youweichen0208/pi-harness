import test from "node:test";
import assert from "node:assert/strict";
import { fileLabel } from "../src/library.js";

test("file rows keep their units", () => {
	assert.equal(fileLabel({ name: "cover.png", size: 42 }), "cover.png · 42 B");
});
