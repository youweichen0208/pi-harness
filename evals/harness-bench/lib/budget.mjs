/** Integrate the state of one run whenever an interval opens or closes.
 * Parallel children share the same clock. An approval takes priority over queue time. */
export class AgentClock {
	#counts = { queue: 0, upstream: 0, approval: 0 };
	#queue = 0;
	#approval = 0;
	#stopped = false;
	constructor({ limitMs, now = () => performance.now() }) {
		if (!(limitMs > 0) || !Number.isFinite(limitMs)) throw Error("Invalid Agent time limit");
		this.now = now;
		this.limitMs = limitMs;
		this.started = this.last = now();
	}
	#advance() {
		if (this.#stopped) return;
		const next = Math.max(this.now(), this.last);
		if (this.#counts.approval) this.#approval += next - this.last;
		else if (this.#counts.queue && !this.#counts.upstream) this.#queue += next - this.last;
		this.last = next;
	}
	begin(kind) {
		if (!Object.hasOwn(this.#counts, kind)) throw Error("Unknown interval");
		this.#advance();
		this.#counts[kind]++;
		let open = true;
		return () => {
			if (!open) return;
			open = false;
			this.#advance();
			this.#counts[kind]--;
		};
	}
	read() {
		this.#advance();
		const wallMs = this.last - this.started;
		return { wallMs, queueMs: this.#queue, approvalMs: this.#approval, agentMs: Math.max(0, wallMs - this.#approval - this.#queue) };
	}
	// Relay and classification still read this clock after the submission is
	// frozen, potentially after a long wait for an independent grader.
	stop() {
		const timing = this.read();
		this.#stopped = true;
		return timing;
	}
	get expired() { return this.read().agentMs >= this.limitMs; }
}

/** Shared FIFO. Admission to the semaphore alone never consumes a request. */
export class UpstreamPool {
	#active = 0;
	#waiters = [];
	constructor(concurrency, budget, spent = 0) {
		if (![concurrency, budget].every(n => Number.isSafeInteger(n) && n >= 1)) throw Error("Invalid upstream limits");
		this.concurrency = concurrency;
		this.budget = budget;
		this.spent = spent;
	}
	get exhausted() { return this.spent >= this.budget; }
	take() {
		if (this.exhausted) return false;
		this.spent++;
		return true;
	}
	#drain() {
		while (this.#waiters.length && this.#active < this.concurrency) {
			const { grant } = this.#waiters.shift();
			this.#active++;
			grant();
		}
	}
	acquire(signal) {
		return new Promise((resolve, reject) => {
			signal.throwIfAborted();
			const cancel = () => {
				this.#waiters = this.#waiters.filter(entry => entry !== pending);
				reject(signal.reason);
			};
			const pending = { grant: () => {
				signal.removeEventListener("abort", cancel);
				let released = false;
				resolve(() => {
					if (released) return;
					released = true;
					this.#active--;
					this.#drain();
				});
			} };
			this.#waiters.push(pending);
			signal.addEventListener("abort", cancel, { once: true });
			this.#drain();
		});
	}
}
