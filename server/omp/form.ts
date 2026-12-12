import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { runInNewContext } from "node:vm";
import type { OmpForm, OmpFormData, OmpFormField } from "../protocol.js";
import { isRecord } from "./framing.js";

type Node = DefaultTreeAdapterMap["childNode"];
type Element = DefaultTreeAdapterMap["element"];
const ignored = new Set(["script","style","template","iframe","svg","math","object","embed","noscript","button","img","audio","video","link"]);
const attrs = (e: Element) => Object.fromEntries(e.attrs.map(({name,value}) => [name, value]));
const textOf = (n: Node): string => "value" in n ? n.value : "tagName" in n && !ignored.has(n.tagName) ? n.childNodes.map(textOf).join(" ") : "";
const plain = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 8000);

/** Parse inert markup in Node. The browser receives field data and text, never HTML or resource URLs. */
export function parseOmpForm(html: unknown): OmpForm {
	if (typeof html !== "string" || Buffer.byteLength(html) > 128_000) throw Error("Invalid OMP form");
	const nodes: Element[] = [];
	const labels = new Map<string,string>();
	function walk(n: Node, depth: number) {
		if (depth > 80 || nodes.length > 4000) throw Error("OMP form too large");
		if (!("tagName" in n) || ignored.has(n.tagName)) return;
		nodes.push(n);
		if (n.tagName === "label" && attrs(n).for) labels.set(attrs(n).for, plain(textOf(n)));
		for (const child of n.childNodes) walk(child, depth + 1);
	}
	parseFragment(html).childNodes.forEach(node => walk(node, 0));
	const fields = new Map<string, OmpFormField>(), context: string[] = [];
	let prompt = "";
	for (const node of nodes) {
		if (/^(p|legend|h[1-6]|figcaption|li)$/.test(node.tagName)) {
			prompt = plain(textOf(node)); if (prompt) context.push(prompt); continue;
		}
		if (!["input","select","textarea"].includes(node.tagName)) continue;
		const a = attrs(node), name = a.name;
		if (!name || name.length > 200 || ["__proto__","constructor","prototype"].includes(name)) continue;
		const type = a.type?.toLowerCase() || "text";
		if (node.tagName === "input" && ["button","file","submit","reset","image"].includes(type)) continue;
		let wrapper = node.parentNode;
		while (wrapper && "tagName" in wrapper && wrapper.tagName !== "label") wrapper = wrapper.parentNode;
		const label = labels.get(a.id) || (wrapper && "tagName" in wrapper && plain(textOf(wrapper))) || a["aria-label"] || a.placeholder || "";
		const choice = type === "radio" || type === "checkbox" || node.tagName === "select";
		const groupKey = JSON.stringify([name, type]);
		const field: OmpFormField = { name, kind: choice ? "choice" : node.tagName === "textarea" ? "textarea" : type === "range" ? "number" : ["hidden","number","password","email","url"].includes(type) ? type as OmpFormField["kind"] : "text", label: label || prompt || name,
			value: node.tagName === "textarea" ? textOf(node) : a.value ?? "", required: "required" in a };
		if (choice) {
			if (node.tagName === "select") {
				if ("disabled" in a) continue;
				field.multiple = "multiple" in a;
				field.options = nodes.filter(option => {
					if (option.tagName !== "option") return false;
					let parent = option.parentNode;
					while (parent && "tagName" in parent && parent.tagName === "optgroup") parent = parent.parentNode;
					return parent === node;
				}).map(o => { const p = attrs(o), label = plain(textOf(o)); return { value: p.value ?? label, label, selected: "selected" in p, disabled: "disabled" in p }; });
			} else {
				const group = fields.get(groupKey) ?? { ...field, label: prompt || name, multiple: type === "checkbox", options: [] };
				if (group.kind !== "choice" || group.multiple !== (type === "checkbox")) throw Error("Inconsistent OMP form group");
				const value = a.value ?? "on";
				group.options!.push({ value, label: label || value, selected: "checked" in a, disabled: "disabled" in a });
				group.required ||= field.required;
				group.other = group.options!.length >= 2 && !group.options!.some(o => /^other$/i.test(o.label));
				fields.set(groupKey, group); continue;
			}
		} else if ("disabled" in a) continue;
		for (const [attr, key] of [["min","min"],["max","max"],["minlength","minLength"],["maxlength","maxLength"]] as const)
			if (a[attr] !== undefined && Number.isFinite(Number(a[attr]))) field[key] = Number(a[attr]);
		if (a.pattern && a.pattern.length <= 512) field.pattern = a.pattern;
		fields.set(String(nodes.indexOf(node)), field);
	}
	if (fields.size > 256) throw Error("OMP form has too many fields");
	for (const field of fields.values()) if (field.options?.length === 1) field.multiple = false;
	return { context, fields: [...fields.values()] };
}

function matches(field: OmpFormField, value: unknown, hidden?: string): string | string[] | number | undefined {
	if (field.kind === "choice") {
		if (field.multiple ? !Array.isArray(value) : typeof value !== "string") return;
		let values: unknown[] = Array.isArray(value) ? value : [value];
		if (values.length > 256) return;
		const options = field.options ?? [];
		if (hidden !== undefined && field.multiple && !options.some(o => o.value === hidden)) {
			const at = values.indexOf(hidden);
			if (at >= 0) values = values.filter((_, i) => i !== at);
		}
		let other = 0;
		for (const v of values) {
			if (typeof v !== "string" || !v.trim() || v.length > 8192) return;
			if (options.some(o => o.value === v && !o.disabled)) continue;
			if (options.some(o => o.value === v) || !field.other || ++other > 1) return;
		}
		if (!values.length || new Set(values).size !== values.length) return;
		return field.multiple ? values as string[] : values[0] as string;
	}
	if (field.kind === "number") {
		if (typeof value === "number" && Number.isFinite(value) && (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max)) return value;
		return;
	}
	if (typeof value !== "string" || !value.trim() && field.required || value.length > Math.min(field.maxLength ?? 64000, 64000) || value.length < (field.minLength ?? 0)) return;
	if (field.kind === "email" && !/^[^\s@]+@[^\s@]+$/.test(value)) return;
	if (field.kind === "url" && !URL.canParse(value)) return;
	if (field.pattern && !runInNewContext('try { new RegExp("^(?:" + pattern + ")$", "u").test(value) } catch (e) { if (e.name !== "SyntaxError") throw e; true }',
		{ pattern: field.pattern, value }, { timeout: 30 })) return;
	return value;
}

export function validateForm(form: OmpForm | undefined, input: unknown): OmpFormData {
	if (!form || !isRecord(input) || Object.keys(input).some(k => !form.fields.some(f => f.name === k))) throw Error("Invalid OMP form data");
	const result: OmpFormData = Object.create(null);
	for (const name of new Set(form.fields.map(f => f.name))) {
		const fields = form.fields.filter(f => f.name === name), hidden = fields.find(f => f.kind === "hidden")?.value;
		const raw = Object.hasOwn(input, name) ? input[name] : undefined;
		const absent = raw === undefined || raw === "" || Array.isArray(raw) && raw.length === 0;
		let answer: string | number | string[] | undefined;
		for (const field of fields) {
			if (field.kind === "hidden") continue;
			const valid = absent ? undefined : matches(field, raw, hidden);
			if (valid !== undefined) answer = valid;
			else if (field.required || field.minLength && absent) throw Error("Invalid or missing field: " + field.label);
		}
		if (answer !== undefined) result[name] = answer;
		else if (hidden !== undefined && (absent || raw === hidden || fields.every(f => f.kind === "hidden"))) result[name] = hidden;
		else if (!absent) throw Error("Invalid form field: " + name);
	}
	return result;
}
