import test from "node:test";
import assert from "node:assert/strict";
import { overlap } from "../src/schedule.js";

test("half-open meetings", () => {
	assert.equal(overlap({ start: 0, end: 30 }, { start: 30, end: 40 }), false);
	assert.equal(overlap({ start: 40, end: 60 }, { start: 30, end: 45 }), true);
});
