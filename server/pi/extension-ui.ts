import { randomUUID } from "node:crypto";
import type { ExtensionUIContext, ExtensionUIDialogOptions } from "@earendil-works/pi-coding-agent";
import type { ServerMessage } from "../protocol.js";

export type UiFrame = Extract<ServerMessage, { type: "dialog" | "dialog_closed" | "extension_editor" | "extension_title" |
	"statuses" | "widgets" | "notice" | "extension_ui_reset" }>;
type Dialog = Extract<UiFrame, { type: "dialog" }>;

/** Owned by one bound SDK session. No terminal factories, callbacks or
 * AbortSignals cross the worker channel. */
export class ExtensionUI {
	get waiting() { return this.pending.size > 0; }
	private pending = new Map<string, (answer: unknown) => void>();
	private widgets = new Map<string, string[]>();
	private statuses = new Map<string, string>();
	private editor = "";

	constructor(private conversationId: string, private emit: (frame: UiFrame) => void) {}

	private request<T>(fields: Pick<Dialog, "kind" | "title" | "args" | "questions">, parse: (answer: unknown) => T, opts?: ExtensionUIDialogOptions): Promise<T> {
		const { signal, timeout } = opts ?? {};
		if (signal?.aborted) return Promise.resolve(parse(undefined));
		const id = randomUUID(), conversationId = this.conversationId;
		return new Promise(resolve => {
			let timer: NodeJS.Timeout | undefined;
			const cancel = () => complete(undefined);
			const complete = (answer: unknown) => {
				if (!this.pending.delete(id)) return;
				signal?.removeEventListener("abort", cancel);
				clearTimeout(timer);
				this.emit({ type: "dialog_closed", id, conversationId });
				resolve(parse(answer));
			};
			this.pending.set(id, complete);
			signal?.addEventListener("abort", cancel, { once: true });
			if (timeout !== undefined) timer = setTimeout(cancel, timeout);
			this.emit({ type: "dialog", conversationId, id, ...fields, source: "Pi", timeoutMs: timeout });
		});
	}

	answer(id: string, value: unknown) { this.pending.get(id)?.(value); }

	dispose() {
		for (const complete of this.pending.values()) complete(undefined);
		this.emit({ type: "extension_ui_reset", conversationId: this.conversationId });
	}

	context(native: ExtensionUIContext): ExtensionUIContext {
		const conversationId = this.conversationId;
		const text = (value: unknown) => typeof value === "string" ? value : undefined;
		const setEditorText = (value: string) => {
			this.editor = value;
			this.emit({ type: "extension_editor", conversationId, id: randomUUID(), text: value });
		};
		return {
			...native,
			get theme() { return native.theme; },
			select: (title, options, opts) => this.request({ kind: "select", title, args: [options] },
				answer => typeof answer === "string" && options.includes(answer) ? answer : undefined, opts),
			input: (title, placeholder, opts) => this.request({ kind: "input", title, args: [placeholder] }, text, opts),
			confirm: (title, message, opts) => this.request({ kind: "confirm", title, args: [message] }, answer => answer === true, opts),
			editor: (title, prefill) => this.request({ kind: "editor", title, args: [prefill] }, text),
			notify: (message, level = "info") => this.emit({ type: "notice", conversationId, text: message, level }),
			setTitle: title => this.emit({ type: "extension_title", conversationId, title }),
			setEditorText, getEditorText: () => this.editor, pasteToEditor: value => setEditorText(this.editor + value),
			setStatus: (key, value) => {
				if (value === undefined) this.statuses.delete(key); else this.statuses.set(key, value);
				this.emit({ type: "statuses", conversationId, statuses: Array.from(this.statuses, ([key, text]) => ({ key, text })) });
			},
			setWidget: (key, lines) => {
				if (Array.isArray(lines)) this.widgets.set(key, lines); else this.widgets.delete(key);
				this.emit({ type: "widgets", conversationId, widgets: Array.from(this.widgets, ([key, lines]) => ({ key, lines })) });
			},
		};
	}
}
