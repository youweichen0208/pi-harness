/** A check that must pass before the next provider request, but only once. */
export class FirstRequestGate {
	private check?: () => Promise<void>;

	arm(check: () => Promise<void>) { this.check = check; }
	disarm() { this.check = undefined; }

	/** The check is consumed before it runs: a failure aborts one request and never re-fires on a later one. */
	async pass() {
		const check = this.check;
		this.check = undefined;
		await check?.();
	}
}
