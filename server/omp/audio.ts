import type { ClientMessage, ServerMessage } from "../protocol.js";
import { isRecord } from "./framing.js";
import { OmpCommandRejectedError, type OmpFrame } from "./transport.js";

type AudioRequest = Extract<ClientMessage, { type: "omp_audio" }>;
type AudioEvent = Extract<ServerMessage, { type: "omp_audio_event" }>;
type Sink = (message: ServerMessage) => void;
type Capture = {
	id: string;
	mode: "live" | "dictation";
	owner: Sink;
	stopping?: boolean;
	detached?: boolean;
	releaseTimer?: ReturnType<typeof setTimeout>;
};
type Command = (name: string, payload?: Record<string, unknown>) => Promise<{ data?: unknown }>;

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 2000);

// Live events do not carry a capture ID. Bind them (and the SDP answer) to
// the originating socket for the lifetime of OMP's single native controller.
export class OmpAudio {
	private capture?: Capture;
	constructor(private readonly conversationId: string, private readonly command: Command) {}
	get active() { return !!this.capture; }

	private send(c: Capture, event: string, extra: Partial<AudioEvent> = {}) {
		if (c.detached) return;
		c.owner({ type: "omp_audio_event", conversationId: this.conversationId, captureId: c.id, event, text: "", ...extra });
	}

	event(frame: OmpFrame) {
		const c = this.capture, type = frame.type;
		if (!c || !type.startsWith(c.mode + "_") || c.mode === "dictation" && frame.captureId !== c.id) return;
		if (type.endsWith("_end")) {
			clearTimeout(c.releaseTimer);
			this.capture = undefined;
		}
		this.send(c, type, {
			text: typeof frame.text === "string" ? frame.text.slice(0, 32000) : "",
			phase: typeof frame.phase === "string" ? frame.phase : typeof frame.state === "string" ? frame.state : undefined,
			error: typeof frame.error === "string" ? frame.error.slice(0, 2000) : undefined,
			...(typeof frame.role === "string" ? { role: frame.role } : {}),
			...(typeof frame.turn === "number" && Number.isInteger(frame.turn) ? { turn: frame.turn } : {}),
			...(typeof frame.final === "boolean" ? { final: frame.final } : {}),
			...(typeof frame.input === "number" && Number.isFinite(frame.input) ? { inputLevel: frame.input } : {}),
			...(typeof frame.output === "number" && Number.isFinite(frame.output) ? { outputLevel: frame.output } : {}),
		});
	}

	closed(error?: unknown) {
		const c = this.capture;
		this.capture = undefined;
		clearTimeout(c?.releaseTimer);
		if (c) this.send(c, c.mode + "_end", error ? { error: reason(error) } : {});
	}

	// A disconnected owner cannot click Stop again. Keep the device reserved
	// until OMP confirms release, even if its first stop was already in flight.
	release(owner?: Sink) {
		const c = this.capture;
		if (!c || c.detached || owner && c.owner !== owner) return;
		c.detached = true;
		void this.stop(c);
	}

	private async stop(c: Capture) {
		if (this.capture !== c || c.stopping) return;
		clearTimeout(c.releaseTimer);
		c.stopping = true;
		try {
			const { data } = await this.command(c.mode + "_stop");
			// Normally the terminal event has arrived already. Both native stop
			// commands also acknowledge a fully stopped or already idle device.
			if (this.capture === c) this.event({ type: c.mode + "_end", captureId: c.id, text: isRecord(data) ? data.text : undefined });
		} catch (error) {
			if (this.capture !== c) return;
			c.stopping = false;
			if (c.detached) {
				// OMP's native stop is idempotent. Never repeat start, reconnect
				// media or release the capture slot on an unknown outcome.
				c.releaseTimer = setTimeout(() => void this.stop(c), 2000);
				c.releaseTimer.unref();
			} else this.send(c, "stop_failed", { error: reason(error) });
		}
	}

	async handle(msg: AudioRequest, owner: Sink, allowStart: boolean, desktop: boolean) {
		const { action, captureId: id } = msg;
		if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id) || msg.conversationId !== this.conversationId) throw Error("Audio unavailable");
		const mode = action === "dictation_start" || action === "dictation_stop" ? "dictation" : "live";
		if (action === "live_stop" || action === "dictation_stop" || action === "live_mute") {
			const c = this.capture;
			if (!c || c.detached || c.id !== id || c.mode !== mode || c.owner !== owner) throw Error("Audio session changed");
			if (action !== "live_mute") return this.stop(c);
			if (c.stopping) return;
			try {
				const { data } = await this.command(action, typeof msg.muted === "boolean" ? { muted: msg.muted } : {});
				if (this.capture !== c || c.stopping) return;
				if (!isRecord(data) || typeof data.muted !== "boolean") throw Error("Invalid OMP mute response");
				this.send(c, "live_mute", { muted: data.muted });
			} catch (error) {
				if (this.capture === c && !c.stopping) this.send(c, "mute_failed", { error: reason(error) });
			}
			return;
		}
		if (action !== "live_start" && action !== "live_connect" && action !== "dictation_start") throw Error("Audio unavailable");
		const c: Capture = { id, mode, owner };
		const reject = (error: string) => this.send(c, mode + "_end", { error });
		if (!allowStart) return reject("Audio unavailable");
		if (action !== "live_connect" && !desktop) return reject("Desktop audio unavailable");
		if (this.capture?.owner === owner && this.capture.id === id) return;
		if (this.capture) return reject("Audio capture already active");
		if (action === "live_connect" && (typeof msg.sdpOffer !== "string" || !msg.sdpOffer.trim() || msg.sdpOffer.length > 262_144)) return reject("Invalid WebRTC SDP offer");
		this.capture = c;
		try {
			if (action !== "live_connect") {
				await this.command(action, mode === "dictation" ? { captureId: id } : {});
				return;
			}
			const { data } = await this.command(action, {
				sdpOffer: msg.sdpOffer,
				...(typeof msg.voice === "string" && msg.voice.trim() ? { voice: msg.voice.trim().slice(0, 120) } : {}),
				...(typeof msg.instructions === "string" && msg.instructions.trim() ? { instructions: msg.instructions.trim().slice(0, 16000) } : {}),
			});
			if (this.capture !== c || c.stopping) return;
			if (!isRecord(data) || typeof data.sdpAnswer !== "string" || !data.sdpAnswer.trim()) throw Error("Invalid OMP WebRTC answer");
			this.send(c, "live_connected", { sdpAnswer: data.sdpAnswer, ...(typeof data.voice === "string" ? { voice: data.voice } : {}) });
		} catch (error) {
			if (this.capture !== c || c.stopping) return;
			if (error instanceof OmpCommandRejectedError) this.closed(error);
			else {
				// A malformed or missing acknowledgement does not prove that
				// OMP has released the mic. Stop it before accepting another start.
				this.send(c, "start_failed", { error: reason(error) });
				await this.stop(c);
			}
		}
	}
}
