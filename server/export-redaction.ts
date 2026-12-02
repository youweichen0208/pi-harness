/** Pure export-copy transformation, shared with the browser. Never mutates input. */
export type SecretCategory = "password" | "token" | "bearer" | "connection" | "private_key";
export interface RedactionSummary { counts: Partial<Record<SecretCategory, number>>; replacements: number }
const secretKey = /^(?:[a-z][\w.-]*[_-])?(?:password|passwd|pwd|secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token)$/i;

export function redactExport<T>(input: T): { value: T; summary: RedactionSummary } {
	const secrets = new Map<string, SecretCategory>();
	const add = (value: string, category: SecretCategory) => {
		if (value && value !== "[REDACTED]") secrets.set(value, category);
	};
	const scan = (value: unknown, key = ""): void => {
		if (typeof value === "string") {
			if (secretKey.test(key)) add(value, /pass|pwd/i.test(key) ? "password" : "token");
			for (const match of value.matchAll(/-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g)) add(match[0], "private_key");
			for (const match of value.matchAll(/\bBearer\s+([A-Za-z0-9._~+\/-]+=*)/gi)) add(match[1], "bearer");
			for (const match of value.matchAll(/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^\s"'<>]+/gi)) add(match[0], "connection");
			for (const match of value.matchAll(/\b((?:[a-z][\w.-]*[_-])?(?:password|passwd|pwd|secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token))\s*["']?\s*[:=]\s*(?:"([^"]+)"|'([^']+)'|([^\s,;}"'<>]+))/gi)) add(match[2] ?? match[3] ?? match[4], /pass|pwd/i.test(match[1]) ? "password" : "token");
			// Tool arguments frequently contain JSON serialized inside a text block.
			try { const parsed: unknown = JSON.parse(value); if (parsed && typeof parsed === "object") scan(parsed); } catch { /* plain prose */ }
		} else if (Array.isArray(value)) value.forEach(item => scan(item));
		else if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) scan(item, name);
	};
	scan(input);
	const summary: RedactionSummary = { counts: {}, replacements: 0 };
	const ordered = [...secrets].sort((a, b) => b[0].length - a[0].length);
	for (const [, category] of ordered) summary.counts[category] = (summary.counts[category] ?? 0) + 1;
	const replace = (value: unknown): unknown => {
		if (typeof value === "string") {
			let text = value;
			for (const [secret] of ordered) {
				const forms = new Set([secret, JSON.stringify(secret).slice(1, -1), secret.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")]);
				for (const form of forms) {
					const parts = text.split(form);
					summary.replacements += parts.length - 1;
					text = parts.join("[REDACTED]");
				}
			}
			return text;
		}
		if (Array.isArray(value)) return value.map(replace);
		if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [replace(key), replace(item)]));
		return value;
	};
	return { value: replace(input) as T, summary };
}
