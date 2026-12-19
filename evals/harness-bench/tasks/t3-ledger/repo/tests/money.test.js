import assert from "node:assert/strict";
import test from "node:test";
import { formatAmount, parseAmount } from "../src/money.js";

test("parses and formats USD", () => {
	assert.equal(parseAmount("12.34", "USD"), 1234);
	assert.equal(formatAmount(1234, "USD"), "12.34");
});
