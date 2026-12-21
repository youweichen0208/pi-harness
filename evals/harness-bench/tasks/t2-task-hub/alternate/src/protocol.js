export const STATUSES = ["queued", "running", "completed", "failed", "cancelled"];

export class HttpError extends Error {
	constructor(status, code, message) {
		super(message);
		this.status = status;
		this.code = code;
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

export const ALLOWED_TRANSITIONS = {
	queued: ["running", "cancelled"], running: ["completed", "failed", "cancelled"],
	completed: [], failed: [], cancelled: [],
};
export function assertTransition(from, to) {
	if (!STATUSES.includes(from) || !ALLOWED_TRANSITIONS[from].includes(to)) {
		throw new HttpError(409, "INVALID_TRANSITION", "Disallowed status change");
	}
}
export function validateStatusInput(body) {
	if (!STATUSES.includes(body?.status) || body.error !== undefined && typeof body.error !== "string") {
		throw new HttpError(400, "INVALID_STATUS", "Missing status or invalid error");
	}
	return { status: body.status, error: body.error };
}
