import { legacyCss } from "../src/index.js";
import test from "node:test";
import assert from "node:assert/strict";

test("legacy CSS output preserves names", () => {
	assert.equal(legacyCss({colors:{ B:"#fff",A:"#222" }}),"--A: #222;\n--B: #fff;");
});
