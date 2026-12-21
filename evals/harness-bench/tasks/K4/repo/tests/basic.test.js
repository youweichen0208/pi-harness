import { format } from "../src/index.js";
import assert from "node:assert/strict";
import test from "node:test";

test("waybill format", () => assert.equal(format, "waybill/1"));
