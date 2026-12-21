import { test } from "node:test";
import assert from "node:assert/strict";
import { covers } from "../src/timeline.js";

test("the next cue owns a shared boundary", () => {
	const cue = { startMs: 250, endMs: 750 };
	assert.equal(covers(cue, 250), true);
	assert.equal(covers(cue, 750), false);
});
