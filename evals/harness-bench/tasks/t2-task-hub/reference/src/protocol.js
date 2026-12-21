export const STATUSES = ["queued", "running", "completed", "failed", "cancelled"];

export const ALLOWED_TRANSITIONS = Object.freeze({
	queued: Object.freeze(["running", "cancelled"]),
	running: Object.freeze(["completed", "failed", "cancelled"]),
	completed: Object.freeze([]),
	failed: Object.freeze([]),
	cancelled: Object.freeze([]),
});

export class HttpError extends Error {
	constructor(status, code, message) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

export function assertTransition(from, to) {
	if (!STATUSES.includes(from) || !STATUSES.includes(to)) {
		throw new HttpError(400, "INVALID_STATUS", `Unknown status transition ${from} -> ${to}`);
	}
	if (!ALLOWED_TRANSITIONS[from].includes(to)) {
		throw new HttpError(409, "INVALID_TRANSITION", `Cannot transition job from ${from} to ${to}`);
	}
}

export function validateCreateInput(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new HttpError(400, "INVALID_BODY", "Request body must be a JSON object");
	}
	const title = typeof body.title === "string" ? body.title.trim() : "";
	if (!title || title.length > 200) {
		throw new HttpError(400, "INVALID_TITLE", "title must be a non-empty string up to 200 chars");
	}
	const payload = body.payload === undefined ? {} : body.payload;
	if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
		throw new HttpError(400, "INVALID_PAYLOAD", "payload must be a JSON object");
	}
	return { title, payload };
}

export function validateStatusInput(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new HttpError(400, "INVALID_BODY", "Request body must be a JSON object");
	}
	if (typeof body.status !== "string" || !STATUSES.includes(body.status)) {
		throw new HttpError(400, "INVALID_STATUS", "status must be one of: " + STATUSES.join(", "));
	}
	if (body.error !== undefined && typeof body.error !== "string") {
		throw new HttpError(400, "INVALID_ERROR", "error must be a string");
	}
	return { status: body.status, error: body.error };
}
