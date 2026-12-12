import { describe, expect, it } from "vitest";
import { parseOmpForm, validateForm } from "../../server/omp/form.js";

describe("OMP form contract", () => {
	it("uses the single option type, preserves hidden defaults and rejects an empty required answer", () => {
		const form = parseOmpForm('<input name="x" type="hidden" value="none"><label><input name="x" type="checkbox" required value="yes">Yes</label>');
		expect(validateForm(form, { x: "yes" })).toEqual({ x: "yes" });
		expect(() => validateForm(form, { x: "none" })).toThrow();
		expect(() => validateForm(form, { x: ["yes"] })).toThrow();
	});
	it("rejects script elements, disabled options and a second custom choice", () => {
		const form = parseOmpForm('<script><input name="secret"></script><input type="checkbox" name="x" value="a"><input type="checkbox" name="x" value="b" disabled>');
		expect(form.fields.map(f => f.name)).toEqual(["x"]);
		expect(validateForm(form, { x: ["a", "custom"] })).toEqual({ x: ["a", "custom"] });
		for (const x of [["b"], ["custom","another"]]) expect(() => validateForm(form, { x })).toThrow();
	});
	it("enforces typed numbers, email, URL and full-value patterns, ignoring an invalid pattern", () => {
		const f = parseOmpForm('<input type="range" min="2" max="4" name="n"><input type="email" name="e"><input type="url" name="u"><input required name="s" pattern="["><input name="p" pattern="ab">');
		expect(validateForm(f, { n: 2, s: "x", p: "ab" })).toEqual({ n: 2, s: "x", p: "ab" });
		for (const v of [{ n: 1 }, { u: "relative" }, { e: "broken" }, { s: " " }, { p: "zab" }]) expect(() => validateForm(f, { s: "x", ...v })).toThrow();
	});
});
