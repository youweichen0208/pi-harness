/** A check that must pass before the next provider request, but only once. */
export class FirstRequestGate {
	private check?: () => Promise<void>;
	private lastAborted = false;

	/** True when the most recent pass() failed and aborted the pending request. */
	get aborted() { return this.lastAborted; }

	arm(check: () => Promise<void>) {
		this.lastAborted = false;
		this.check = check;
	}
	disarm() { this.check = undefined; }

	/** The check is consumed before it runs: a failure aborts one request and never re-fires on a later one. */
	async pass() {
		this.lastAborted = false;
		const check = this.check;
		this.check = undefined;
		if (!check) return;
		try {
			await check();
		} catch (error) {
			this.lastAborted = true;
			throw error;
		}
	}
}
