import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { RequestRecord } from "../protocol.js";

/** Build-time defaults for ordinary chat. There is no runtime configuration surface in the product. */
export interface RuntimeProfile {
	bound?(session: AgentSession): void;
	turnEnd?(sessionId: string): void;
	finalized?(record: RequestRecord, sessionId: string): void;
	dropped?(count: number): void;
}

export const runtimeProfile: RuntimeProfile = Object.freeze({});
