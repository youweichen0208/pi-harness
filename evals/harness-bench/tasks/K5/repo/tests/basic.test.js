import test from "node:test";
import assert from "node:assert/strict";
import { healthy } from "../src/server.js";
test("health", () => assert.deepEqual(healthy(), { ok:true }));
