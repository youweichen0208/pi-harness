import { createHash } from "node:crypto";
import { nativeBranch, nativeEntryMessage } from "./native-messages.js";
import { isRecord } from "./framing.js";
import { projectMessage, projectModel } from "./presentation.js";
import type { OmpTransport } from "./transport.js";
import type { UiMessage } from "../protocol.js";

export async function listOmpModels(transport: OmpTransport) {
	const { data } = await transport.request("get_available_models");
	if (!isRecord(data) || !Array.isArray(data.models)) throw Error("Invalid OMP model catalog");
	return data.models.flatMap(value => projectModel(value) ?? []);
}

function messageKey(m: Record<string, unknown>) {
	return createHash("sha256").update(JSON.stringify([m.role, m.timestamp, m.content])).digest("hex");
}

/** Only a matching message on the selected branch can become a frozen attachment reference. */
async function branchEntries(transport: OmpTransport) {
	const { data } = await transport.request("get_entries");
	const ids = new Map<string, string | undefined>();
	for (const e of nativeBranch(data)) {
		const m = nativeEntryMessage(e);
		if (!isRecord(m) || typeof e.id !== "string") continue;
		const key = messageKey(m);
		ids.set(key, ids.has(key) ? undefined : e.id);
	}
	return ids;
}

/** Collect a single stable branch view. Never publish half of a stale cursor walk. */
export async function readOmpHistory(transport: OmpTransport) {
	const messages: UiMessage[] = [];
	const ids = await branchEntries(transport);
	let cursor: string | undefined;
	do {
		const { data } = await transport.request("get_messages_page", { cursor });
		if (!isRecord(data) || !Array.isArray(data.messages)) throw Error("Invalid OMP message page");
		for (const value of data.messages) {
			const message = projectMessage(value, messages.length, isRecord(value) ? ids.get(messageKey(value)) : undefined);
			if (message) messages.push(message);
		}
		cursor = typeof data.nextCursor === "string" ? data.nextCursor : undefined;
	} while (cursor);
	return messages;
}
