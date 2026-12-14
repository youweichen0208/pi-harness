import type { OmpPanel, OmpPlanChoice, OmpPlanReview } from "../protocol.js";
import { isRecord } from "./framing.js";
import type { OmpSurface, Properties, SurfaceNode, TspHost } from "./tsp.js";

function label(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value.filter(isRecord).map(span => typeof span.t === "string" ? span.t : "").join("");
	return "";
}
function rows(value: unknown) { return Array.isArray(value) ? value.filter(isRecord) : []; }
function click(node: SurfaceNode) { return isRecord(node.props.actions) ? node.props.actions.click : undefined; }

export function planControls(surface: OmpSurface) {
	const layer = [...surface.walk("layer")];
	const overlay = layer.findLast(n => n.kind === "overlay" && n.props.role === "omp.overlay.planReview");
	if (!overlay) return;
	const nodes = [...surface.walk(overlay.id)];
	const doc = nodes.find(n => n.kind === "doc" && n.props.role === "omp.plan.doc");
	if (!doc) return;
	return { overlay, doc, model: nodes.find(n => n.props.role === "omp.plan.model"),
		button: (act: string) => nodes.find(n => n.kind === "button" && click(n) === act && !n.props.disabled) };
}

export function planProjection(surface: OmpSurface, review: Properties): Omit<OmpPlanReview, "revision"> | undefined {
	const controls = planControls(surface);
	if (!controls || typeof review.id !== "string") return;
	const { doc, overlay, model } = controls;
	const tiers = rows(review.tiers).flatMap(t => typeof t.role === "string" && typeof t.provider === "string" && typeof t.model === "string"
		? [{ role: t.role, provider: t.provider, model: t.model, thinkingLevel: label(t.thinkingLevel) || undefined }] : []);
	const selected = rows(model?.props.items).findIndex(item => item.checked);
	return {
		id: review.id, title: label(overlay.props.head) || label(review.title), text: label(doc.props.text),
		editable: doc.props.edit === true, commentable: doc.props.comment === true,
		comments: rows(doc.props.comments).flatMap(c => typeof c.id === "string" ? [{
			id: c.id, quote: label(c.quote), note: label(c.note), at: typeof c.at === "number" ? c.at : undefined,
		}] : []),
		options: rows(review.options).map(row => ({ id: row.id as OmpPlanChoice, label: label(row.label), disabled: !!row.disabled })),
		tiers, selectedTier: tiers[selected]?.role,
	};
}

type Handler = (value?: string) => void;
export interface PanelProjection {
	view: Omit<OmpPanel, "revision">;
	target: SurfaceNode;
	handlers: Map<string, Handler>;
}

/** The client gets descriptions and short, revision-scoped control ids.
 * All actual node ids, actions, option ids and edit lengths stay here. */
export function nativePanel(host: TspHost, command = ""): PanelProjection | undefined {
	const surface = host.current;
	if (!surface || surface.suspended) return;
	const root = surface.nodes.get(surface.role === "omp.session" ? "layer" : surface.id);
	const main = surface.nodes.get("main");
	const question = main?.children.map(id => surface.nodes.get(id)).findLast(n => n?.props.role === "omp.ask.card" && !n.props.hidden);
	// An approval is mounted alongside the editor, which may remain sendable
	// while the tool waits. Only the native dialog can resolve this call.
	const dock = [...surface.walk("dock/composer")].find(n => !n.props.hidden &&
		["omp.editor.ask.approval","omp.overlay.hook-input","omp.overlay.hook-editor"].includes(label(n.props.role)));
	const target = root?.children.map(id => surface.nodes.get(id)).findLast(n => n && !n.props.hidden &&
		["overlay","picker","prefs","col"].includes(n.kind)) ?? dock ?? question;
	if (!target || target.props.role === "omp.overlay.planReview") return;
	const controls: OmpPanel["controls"] = [];
	const handlers = new Map<string, Handler>();
	const lines: string[] = [];
	const add = (control: Omit<OmpPanel["controls"][number], "id">, handler: Handler) => {
		if (!control.label || controls.length >= 500) return;
		const id = String(controls.length);
		controls.push({ ...control, id });
		if (!control.disabled) handlers.set(id, handler);
	};
	let title = label(target.props.head) || label(target.props.title) || (target === question ? "Ask" : "");
	if (command === "modelpreset" && target.kind === "picker" && title === "Switch to model preset" &&
		rows(target.props.actions).some(action => action.id === "close")) {
		const items = rows(target.props.items).filter(item => typeof item.id === "string" && label(item.label));
		// OMP only offers this entry when a preset is in use. Otherwise the
		// selected item is just the initial keyboard cursor.
		const clear = items.find(item => item.label === "(no preset: configured role models)");
		const presets: NonNullable<OmpPanel["presets"]> = { close: "close" };
		controls.push({ kind: "button", label: "Close", id: presets.close });
		handlers.set(presets.close, () => host.event(target, { ev: "action", act: "close" }));
		for (const item of items) {
			const id = String(controls.length);
			if (item === clear) presets.clear = id;
			controls.push({ id, label: label(item.label), kind: "item", disabled: !!item.disabled,
				selected: !!clear && item !== clear && target.props.selected === item.id });
			// select only moves the cursor. activate commits the specific choice in one event.
			if (!item.disabled) handlers.set(id, () => host.event(target, { ev: "activate", item: item.id }));
		}
		return { target, view: { title, text: "", controls, presets }, handlers };
	}
	const visit = (node: SurfaceNode, depth: number) => {
		const p = node.props;
		if (depth > 60 || p.hidden || p.secret || p.masked || p.password) return;
		const event = (data: Properties) => host.event(node, data);
		const text = label(p.text) || label(p.spans) || label(p.label);
		const action = click(node);
		if (p.role === "omp.approval.title" || p.role === "omp.hook-input.title" || p.role === "omp.hook-editor.title") { title = text; return; }
		// Offer per-call actions only. OMP also renders a list duplicating
		// these buttons with broader grants, which the chat does not need.
		if (p.role === "omp.approval.choices") return;
		if (p.role === "omp.ask.card.tag") return;
		if (p.role === "omp.ask.fold" && typeof action === "string") {
			const children = [...surface.walk(node.id)];
			const question = children.find(n => n.props.role === "omp.ask.fold.question");
			const summary = children.find(n => n.props.role === "omp.ask.fold.well");
			const name = [label(question?.props.spans), label(summary?.props.spans)].filter(Boolean).join(" · ");
			add({ kind: "item", label: name || label(p.title) }, () => event({ ev: "action", act: action }));
			return;
		}
		if (node.kind === "button" && typeof action === "string") {
			if (action === "external") return;
			add({ kind: "button", label: text || label(p.title), disabled: !!p.disabled,
				guarded: target.props.role === "omp.editor.ask.approval" && action === "approve" || undefined }, () => event({ ev: "action", act: action }));
		} else if (node.kind === "picker") {
			title ||= label(p.title);
			if (p.subtitle) lines.push(label(p.subtitle));
			if (p.message) lines.push(label(p.message));
			const options = rows(p.items);
			const byId = new Map(options.map(item => [item.id, item]));
			const internal = (item?: Properties) => !!item && [item.id, item.label, item.detail].some(v => label(v).includes("omp-chat-extension"));
			const internalSelection = internal(byId.get(p.selected));
			const ordered = Array.isArray(p.order) ? p.order.map(id => byId.get(id)).filter(isRecord) : options;
			if (!ordered.length && p.empty) lines.push(label(p.empty));
			const confirm = isRecord(p.confirm) ? p.confirm : undefined;
			if (confirm) {
				lines.push(label(confirm.text));
				add({ kind: "button", label: label(confirm.label) || "Confirm" }, () => event({ ev: "action", act: confirm.act }));
			}
			for (const item of rows(p.actions)) {
				if (internalSelection && item.id !== "close") continue;
				if (typeof item.id !== "string" || ["open-editor","edit-external","shell","restart","new"].includes(item.id)) continue;
				add({ kind: "button", label: label(item.label), disabled: !!item.disabled || !!confirm && item.id !== "close" },
					() => event({ ev: "action", act: item.id }));
			}
			if (typeof p.query === "string") {
				const len = p.query.length;
				add({ kind: "input", label: label(p.placeholder) || "Search", value: p.query },
					(value = "") => event({ ev: "edit", from: 0, to: len, cursor: value.length, text: value, len }));
			}
			const strip = isRecord(p.strip) ? p.strip : undefined;
			const level = isRecord(p.level) ? p.level : undefined;
			if (strip?.label) lines.push(label(strip.label));
			const tabs = (act: string, entries: unknown, selected: unknown) => {
				for (const item of rows(entries)) {
					if (typeof item.id !== "string") continue;
					add({ kind: "item", label: label(item.label), selected: item.on === true || selected === item.id,
						disabled: !!item.disabled || !!confirm }, () => event({ ev: "action", act, value: item.id }));
				}
			};
			tabs("scope", p.scopes, p.scope);
			tabs("tab", p.tabs, p.tab);
			tabs("strip", strip?.items, strip?.selected);
			tabs("level", level?.steps, level?.selected);
			for (const item of ordered) {
				if (typeof item.id !== "string") continue;
				const name = [label(item.label), label(item.detail)].filter(Boolean).join(" · ");
				if (internal(item)) continue;
				add({ kind: "item", label: name, selected: p.selected === item.id, disabled: !!item.disabled || !!confirm || !!strip },
					() => event({ ev: "select", item: item.id }));
			}
		} else if (node.kind === "menu") {
			for (const item of rows(p.items)) if (typeof item.id === "string" && !item.items)
				add({ kind: "item", label: label(item.label), selected: !!item.checked, disabled: !!item.disabled },
					() => event({ ev: "action", act: item.id }));
		} else if (node.kind === "tabs" || node.kind === "list" && node.children.some(id => surface.nodes.get(id)?.kind === "item")) {
			const ask = target === question && p.role === "omp.ask.options";
			for (const id of node.children) {
				const item = surface.nodes.get(id);
				if (!item || item.props.hidden) continue;
				const multi = ask && (item.props.role === "omp.ask.check" || item.props.role === "omp.ask.other.check");
				// Ask's selected row is the keyboard cursor. Only the tone/check
				// marks an answer, and OMP toggles a checkbox on select, once.
				const selected = item.props.icon === "check" || (ask ? item.props.tone === "accent" : p.selected === id);
				add({ kind: multi ? "toggle" : "item", label: label(item.props.label) || label(item.props.text), selected,
					value: ask ? label(item.props.detail).trim() || undefined : undefined,
					disabled: !!item.props.disabled }, () => event({ ev: multi ? "select" : "activate", item: id }));
			}
			return;
		} else if (["input", "editor"].includes(node.kind)) {
			const len = text.length;
			const field = surface.nodes.get(node.parent);
			const labelNode = field?.children.map(id => surface.nodes.get(id)).find(n => n?.props.role === "omp.ask.label");
			const prompt = label(labelNode?.props.spans) || label(p.placeholder) || label(p.prompt);
			add({ kind: "input", label: prompt || title || "Input", value: text },
				(value = "") => event({ ev: "edit", from: 0, to: len, cursor: value.length, text: value, len }));
		} else if (text && ["md","text","code","badge","doc"].includes(node.kind)) lines.push(text);
		for (const id of node.children) {
			const child = surface.nodes.get(id);
			if (child) visit(child, depth + 1);
		}
	};
	visit(target, 0);
	if (!controls.length && (!lines.length && !title || target === question)) return;
	return { target, view: { title: title || "OMP", text: lines.join("\n").slice(0, 64000), controls }, handlers };
}

// These commands can return a panel, a column of results or a single info
// row (including the empty lists in 19.6.1). Other screens ignore startup news.
const statusCommands = new Set(["debug","skills","schedule","collab","secrets","modelpreset"]);

/** Only include semantic status output. Transcript content is delivered separately. */
export function surfaceStatus(surface: OmpSurface, command: string) {
	const main = surface.nodes.get("main");
	if (!main) return;
	for (let index = main.children.length - 1; index >= 0; index--) {
		const root = surface.nodes.get(main.children[index]);
		if (!root || root.props.hidden || root.props.role === "omp.notice.info" && !statusCommands.has(command) || root.kind === "spacer") continue;
		const content = (node: SurfaceNode) => label(node.props.text) || label(node.props.spans);
		const role = label(root.props.role);
		if (root.kind === "toast") return { root, text: content(root).slice(0, 8000) };
		const note = command === "btw" && role.startsWith("omp.btw.note") || command === "tan" && role.startsWith("omp.tan.note");
		if (note || /^omp\.notice\.(warning|error|info)$/.test(role)) {
			const text = [...surface.walk(root.id)].filter(n => !n.props.hidden && (n.kind === "md" || n.kind === "text"))
				.map(content).filter(Boolean).join("\n").slice(0, 16000);
			return { root, text };
		}
		if (statusCommands.has(command) && root.kind === "col") {
			const node = surface.nodes.get(root.id + "/text");
			if (node) return { root, text: content(node).slice(0, 16000) };
		}
		return;
	}
}
