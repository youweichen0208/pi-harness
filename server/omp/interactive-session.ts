import { randomUUID } from "node:crypto";
import type { OmpInteraction, OmpInteractiveState, OmpMode } from "../protocol.js";
import type { openManagedSession } from "./managed-session.js";
import { InteractiveChannel } from "./interactive-channel.js";
import { nativePanel, planControls, planProjection, surfaceStatus, type PanelProjection } from "./interactive-panels.js";
import { TspHost, type Properties } from "./tsp.js";
import { isRecord } from "./framing.js";
import { OmpCommandRejectedError, type OmpFrame } from "./transport.js";

type ManagedSession = Awaited<ReturnType<typeof openManagedSession>>;
type ReviewAction = Extract<OmpInteraction, { kind: "review" }>;
type PresetChange = { name: string } | { clear: true };
interface Callbacks {
	started(): void;
	event(frame: OmpFrame): void;
	changed(view: OmpInteractiveState, busy: boolean, state?: Properties): void;
	adopt(id: string, file: string, leaf?: string): void;
	returned(error?: Error, preset?: PresetChange): Promise<void>;
}

const modes: OmpMode[] = ["plan", "precise", "vibe", "goal", "loop"];
const permitted = new Set(["message_start","message_update","message_end","agent_start","agent_end",
	"tool_execution_start","tool_execution_update","tool_execution_end","auto_compaction_start","auto_compaction_end",
	"auto_retry_start","auto_retry_end","goal_updated"]);
function reject(reason: string): never { throw new OmpCommandRejectedError(reason); }

/** One interactive child per conversation. Native commands are submitted to its
 * live composer, while session control and transcript events use the extension. */
export class InteractiveSession {
	readonly generation = randomUUID();
	readonly view: OmpInteractiveState = { generation: this.generation, phase: "opening", modes: {} };
	private readonly channel: InteractiveChannel;
	private readonly host: TspHost;
	private readonly waiters = new Set<() => void>();
	private native?: Properties;
	private panel?: PanelProjection;
	private lastPanel?: string;
	private lastReview?: string;
	private revision = 0;
	private started = false;
	private closed = false;
	private acting = false;
	private running = false;
	private compacting = false;
	private retrying = false;
	private executing = false;
	private executionStarted = false;
	private approval?: { leaf?: string; expires: number };
	private readonly background = new Set<string>();
	private lastCommand = "";
	private standalonePreset = false;
	private confirmedPreset?: PresetChange;
	private auto?: NodeJS.Timeout;
	private failure?: Error;
	private handoff?: Promise<void>;
	private previousStatus?: ReturnType<typeof surfaceStatus>;
	private presented?: string;

	constructor(private runtime: ManagedSession, private sessionId: string, private callbacks: Callbacks) {
		this.channel = new InteractiveChannel(sessionId, value => this.onMessage(value), error => this.fail(error));
		this.host = new TspHost(data => this.runtime.tuiInput(data), () => this.refresh());
	}
	private waitFor(check: () => boolean, reason: string, timeout = 5000) {
		return new Promise<void>((resolve, rejectPromise) => {
			const wake = () => {
				if (!this.closed && !this.failure && !check()) return;
				finish(this.failure ?? (this.closed ? Error("OMP interactive session ended") : undefined));
			};
			const finish = (error?: Error) => {
				clearTimeout(timer);
				this.waiters.delete(wake);
				if (error) rejectPromise(error); else resolve();
			};
			const timer = setTimeout(() => finish(Error(reason)), timeout);
			this.waiters.add(wake);
			wake();
		});
	}
	private fail(error: Error) {
		if (this.closed || this.view.phase === "returning" || this.failure) return;
		this.failure = error;
		for (const wake of this.waiters) wake();
		if (this.started) this.runtime.stopInteractive();
	}
	private stopped() {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.auto);
		this.channel.close();
		if (this.view.phase !== "returning") this.failure ??= Error("OMP interactive session was interrupted");
		this.view.phase = "returning";
		delete this.view.review;
		delete this.view.panel;
		this.callbacks.changed(this.view, false);
		for (const wake of this.waiters) wake();
	}
	async start() {
		try {
			await this.channel.listen();
			this.handoff = this.runtime.handoff(132, 42, data => {
				try { this.host.reader.push(data); }
				catch { this.fail(Error("OMP could not deliver a structured interface")); }
			}, pid => {
				this.started = true;
				this.channel.pid = pid;
				this.callbacks.started();
			}, { extension: this.channel.extension, env: this.channel.env, stopped: () => this.stopped() })
				.catch(error => { this.failure ??= error; })
				.then(async () => { this.stopped(); await this.callbacks.returned(this.failure, this.failure ? undefined : this.confirmedPreset); });
			await this.waitFor(() => !!this.native && !!(this.host.editor || this.view.panel || this.view.review),
				"OMP did not open its interactive interface. Check the model profile and extensions.", 20000);
			this.view.phase = "ready";
			this.refresh();
		} catch (error) {
			this.fail(error as Error);
			if (!this.handoff) { this.stopped(); await this.callbacks.returned(error as Error); }
			else await this.handoff;
			throw error;
		}
	}
	private onMessage(message: Properties) {
		if (this.closed) return;
		if (message.type === "failure") {
			this.running = false;
			this.callbacks.event({ type: "notice", level: "error", message: "OMP could not submit the message" });
		}
		if (message.type === "state" && isRecord(message.state)) {
			const state = message.state;
			if (typeof state.sessionId !== "string" || !isRecord(state.modes)) throw Error("Invalid OMP state");
			if (state.sessionId !== this.sessionId) {
				if (!this.approval || this.approval.expires < Date.now() || typeof state.file !== "string") throw Error("Unexpected OMP session change");
				this.callbacks.adopt(state.sessionId, state.file, this.approval.leaf);
				this.approval = undefined;
				this.sessionId = state.sessionId;
			}
			this.native = state;
			this.view.modes = {};
			for (const mode of modes) {
				const item = state.modes[mode];
				if (isRecord(item) && (item.status === "active" || item.status === "paused")) this.view.modes[mode] = item.status;
			}
		}
		if (message.type === "event" && isRecord(message.frame)) {
			const frame = message.frame;
			if (typeof frame.type !== "string" || !permitted.has(frame.type)) return;
			if (frame.type === "agent_start") {
				this.running = true;
				this.executionStarted ||= this.executing;
			}
			if (frame.type === "agent_end") this.running = false;
			if (frame.type === "auto_compaction_start") this.compacting = true;
			if (frame.type === "auto_compaction_end") this.compacting = false;
			if (frame.type === "auto_retry_start") this.retrying = true;
			if (frame.type === "auto_retry_end") this.retrying = false;
			this.callbacks.event(frame as OmpFrame);
			if (frame.type.startsWith("message_") || frame.type.startsWith("tool_execution_")) return;
		}
		this.refresh(message.type === "state");
	}
	private refresh(updateState = false) {
		if (this.closed) return;
		const surface = this.host.current;
		const review = surface && isRecord(this.native?.review) ? planProjection(surface, this.native.review) : undefined;
		const key = JSON.stringify(review);
		if (key !== this.lastReview) {
			this.lastReview = key;
			this.view.review = review && { ...review, revision: ++this.revision };
		}
		const panel = nativePanel(this.host, this.lastCommand);
		const panelKey = JSON.stringify(panel?.view);
		const replaced = this.panel?.target !== panel?.target;
		this.panel = panel;
		if (replaced || panelKey !== this.lastPanel) {
			this.lastPanel = panelKey;
			this.view.panel = panel && { ...panel.view, revision: ++this.revision };
		}
		const status = surface && surfaceStatus(surface, this.lastCommand);
		if (status?.text && (this.previousStatus?.root !== status.root || this.previousStatus.text !== status.text)) {
			this.previousStatus = status;
			this.view.status = status.text.replace(/\u{f12b7}/gu, "Esc").replace(/\p{Private_Use}/gu, "").trim();
		}
		const busy = this.running || this.retrying || this.compacting || this.native?.idle === false;
		this.view.canReturn = !busy && !this.native?.review && !panel && !this.acting && !this.approval &&
			!Object.keys(this.view.modes).length && this.view.phase === "ready";
		this.view.keepOpen = this.background.size > 0 || undefined;
		const presented = JSON.stringify([this.view.phase, this.view.modes, this.view.canReturn, this.view.keepOpen, this.view.status,
			this.view.panel?.revision, this.view.review?.revision, busy]);
		if (updateState || this.presented !== presented) {
			this.presented = presented;
			this.callbacks.changed(this.view, busy, updateState ? this.native : undefined);
		}
		for (const wake of this.waiters) wake();
		if (this.view.canReturn && this.executing && this.executionStarted && !this.view.keepOpen && !this.auto) {
			this.auto = setTimeout(() => {
				this.auto = undefined;
				if (this.view.canReturn && !this.closed) void this.returnToRpc().catch(() => {});
			}, 1200);
		}
	}
	private request(op: string, payload: Properties = {}) {
		return this.channel.request(this.sessionId, op, payload);
	}
	async returnToRpc(preset?: PresetChange) {
		if (!this.view.canReturn || this.acting || this.view.phase !== "ready") return reject("Finish the current OMP action before returning");
		this.view.phase = "returning";
		this.refresh();
		try {
			await this.request("shutdown");
			// A lost handoff must never reissue a selection on a future connection.
			this.confirmedPreset = preset;
		}
		catch (error) {
			if (!this.closed) { this.view.phase = "ready"; this.refresh(); throw error; }
		}
		await this.handoff;
	}
	async abort() { if (this.started && !this.closed) await this.request("abort"); }
	async configure(op: "model" | "thinking" | "mode", payload: Properties) {
		await this.act(async () => {
			if (this.view.panel || this.native?.review) reject("Finish this OMP action before changing settings");
			await this.request(op, payload);
		});
	}
	private async act(run: () => Promise<void>) {
		if (this.view.phase !== "ready" || this.acting || this.closed) reject("OMP is handling another action");
		this.acting = true;
		clearTimeout(this.auto);
		this.auto = undefined;
		try { await run(); }
		finally { this.acting = false; this.refresh(); }
	}
	private async resolve(action: ReviewAction) {
		const current = this.view.review;
		const surface = this.host.current;
		const nodes = surface && planControls(surface);
		if (!current || !nodes || this.view.panel || current.id !== action.reviewId || current.revision !== action.revision) reject("This plan has changed. Review the latest version.");
		const text = action.text;
		if (text !== undefined && (typeof text !== "string" || !text.trim() || text.length > 1_000_000)) reject("Invalid plan text");
		const changed = () => this.waitFor(() => this.view.review?.revision !== current.revision, "OMP did not acknowledge this plan change");
		const button = (act: string) => {
			const node = nodes.button(act);
			if (!node) return reject("This plan action is unavailable");
			this.host.event(node, { ev: "action", act });
		};
		switch (action.action) {
			case "edit":
				if (!current.editable || !text || text === current.text) reject("Enter a change to the plan");
				this.host.event(nodes.doc, { ev: "change", text });
				return changed();
			case "comment": {
				if (!current.commentable || !text || text.length > 16000) reject("Enter a comment");
				const { at, quote } = action;
				if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || typeof quote !== "string" || !quote.trim() ||
					current.text.slice(at, at + quote.length) !== quote) reject("Select text from the current plan");
				this.host.event(nodes.doc, { ev: "comment", quote, at, note: text });
				return changed();
			}
			case "uncomment":
				if (!current.comments.some(c => c.id === action.commentId)) reject("This comment no longer exists");
				this.host.event(nodes.doc, { ev: "uncomment", comment: action.commentId });
				return changed();
			case "tier": {
				const index = current.tiers.findIndex(t => t.role === action.role);
				if (index < 0 || !nodes.model) reject("Execution model unavailable");
				if (current.selectedTier === action.role) return;
				this.host.event(nodes.model, { ev: "action", act: "tier:" + index });
				return changed();
			}
			case "cancel": button("cancel"); return changed();
			case "refine":
				if (!text && !current.comments.length) reject("Enter feedback before requesting changes");
				if (text && current.comments.length) reject("Submit the inline comments before adding more feedback");
				if (!text) button("refine");
				else await this.request("resolve", { review: current.id, choice: "refine", feedback: text });
				return changed();
			case "save":
				await this.request("resolve", { review: current.id, choice: "save" });
				return;
			case "execute": case "compact": case "keep": {
				if (current.comments.length || !current.options.some(opt => opt.id === action.action && !opt.disabled)) reject("Resolve the comments or select an available approval");
				if (action.role !== undefined && !current.tiers.some(t => t.role === action.role)) reject("Execution model unavailable");
				this.executing = true;
				this.executionStarted = false;
				delete this.view.status;
				if (action.action === "execute") this.approval = { leaf: typeof this.native?.leaf === "string" ? this.native.leaf : undefined, expires: Date.now() + 30000 };
				try {
					await this.request("resolve", { review: current.id, choice: action.action, role: action.role });
					await changed();
				} catch (error) {
					if (error instanceof OmpCommandRejectedError) { this.approval = undefined; this.executing = false; }
					throw error;
				}
				return;
			}
			default: reject("Unknown plan action");
		}
	}
	async interact(action: OmpInteraction) {
		if (action.kind === "return") return this.returnToRpc();
		let preset: PresetChange | undefined;
		await this.act(async () => {
			if (action.kind === "review") return this.resolve(action);
			if (action.kind === "control") {
				const handler = this.panel?.handlers.get(action.id);
				if (!handler || this.view.panel?.revision !== action.revision || action.value !== undefined &&
					(typeof action.value !== "string" || action.value.length > 16000)) reject("This OMP panel is no longer active");
				const control = this.view.panel.controls.find(c => c.id === action.id);
				if (!control || (control.kind === "input") !== (action.value !== undefined)) reject("Invalid OMP control value");
				if (control.kind === "input" && control.value === action.value) return;
				const picker = this.view.panel.presets;
				if (this.standalonePreset && picker && control.kind === "item" && !this.view.keepOpen && !Object.keys(this.view.modes).length) {
					// In 19.6.1 the picker disappears before the effort change lands.
					// Dismiss without activation. The returning RPC writer applies
					// this exact native row once and acknowledges the whole change.
					const close = this.panel?.handlers.get(picker.close);
					if (!close || /[\r\n]/.test(control.label)) reject("Invalid OMP preset");
					preset = action.id === picker.clear ? { clear: true } : { name: control.label };
					close();
					await this.waitFor(() => !this.view.panel, "OMP did not close the model preset selector");
					return;
				}
				handler(action.value);
				// A double-click cannot target the next dialog, even when it has the same labels.
				await this.waitFor(() => this.view.panel?.revision !== action.revision, "OMP panel is unchanged", 800).catch(error => {
					if (this.failure || this.closed) throw error;
					if (this.view.panel?.revision === action.revision) {
						this.view.panel = { ...this.view.panel, revision: ++this.revision };
						if (control.guarded) reject("OMP is still waiting for a decision on this tool.");
					}
				});
				return;
			}
			if (action.kind !== "mode" || !["enter","exit"].includes(action.action) || !["plan","precise","vibe","loop"].includes(action.mode) ||
				this.view.panel || this.native?.review) reject("Finish the current action before changing mode");
			await this.request("mode", { request: { mode: action.mode, action: action.action } });
		});
		const exited = action.kind === "mode" && action.action === "exit";
		const presetClosed = action.kind === "control" && this.standalonePreset && !this.view.panel;
		if (presetClosed) this.standalonePreset = false;
		if ((exited || presetClosed) && this.view.canReturn && !this.view.keepOpen) await this.returnToRpc(preset);
		else if (preset) reject("OMP is busy. The model preset was not changed.");
	}
	async command(name: string, args: string, admit: () => void, standalonePreset = false) {
		if (name === "plan-review" && this.view.review) return;
		if (this.view.panel || this.native?.review) reject("Finish the current OMP panel or plan review first");
		if (name === "plan" || name === "precise" || name === "vibe") {
			if (/^[!/]/.test(args) && !/^\/skill:[^\s]+/.test(args)) reject("Enter a task after the mode name");
			const active = !!this.view.modes[name];
			admit();
			if (!active || !args) await this.interact({ kind: "mode", mode: name, action: active ? "exit" : "enter" });
			if (args) {
				if (!this.view.modes[name]) reject("OMP did not enter the requested mode");
				await this.submit(args, [], false);
			}
			return;
		}
		await this.act(async () => {
			if (name === "plan-review") {
				if (args || !this.view.modes.plan) reject("Enter Plan mode before opening a review");
				admit();
				await this.request("review");
				return;
			}
			if (!this.host.editor) reject("OMP is waiting for another action");
			admit();
			this.lastCommand = name;
			this.standalonePreset = standalonePreset;
			delete this.view.status;
			this.host.send("/" + name + (args ? " " + args : ""));
			// A selector opened from Normal borrows the interactive process. Wait
			// for OMP to present a picker or its empty-state instructions before
			// deciding whether this conversation can return to its RPC writer.
			if (standalonePreset) await this.waitFor(() => !!this.view.panel || !!this.view.status?.includes("/modelpreset save"),
				"OMP did not open the model preset selector");
			if (name === "collab" && !/^(list|status|stop)(\s|$)/.test(args) || name === "join") this.background.add("collab");
			if (name === "leave" || name === "collab" && args === "stop") this.background.delete("collab");
			if (name === "schedule" && args && !/^(list|cancel)(\s|$)/.test(args)) this.background.add("schedule");
			if (name === "schedule" && args === "cancel all") this.background.delete("schedule");
			if (name === "tan" && args) this.background.add("tan");
		});
		if (standalonePreset && !this.view.panel && this.view.status && this.view.canReturn && !this.view.keepOpen) {
			this.callbacks.event({ type: "notice", level: "info", message: this.view.status });
			await this.returnToRpc();
		}
	}
	async submit(text: string, images: { type: "image"; data: string; mimeType: string }[], queue: boolean, literal = false) {
		await this.act(async () => {
			if (this.view.panel || this.native?.review) reject("Finish the current OMP panel or plan review first");
			if (!this.host.editor) reject("Wait for the OMP composer to become ready");
			this.lastCommand = "";
			delete this.view.status;
			if (literal || images.length || queue) {
				if (!literal && /^[!/]/.test(text.trimStart())) reject("Use a regular message with attachments");
				await this.request("message", { content: [{ type: "text", text }, ...images], queue });
			} else this.host.send(text);
		});
	}
}
