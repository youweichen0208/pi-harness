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
