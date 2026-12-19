import type { EntryType } from "./identity.js";

export interface WorkerOwner {
	clientId: string;
	sessionId: string;
	entryType: EntryType;
}

export class WorkerCapacityError extends Error {
	readonly code = "worker_capacity";
	readonly busy: Pick<WorkerOwner, "sessionId" | "entryType">[];

	constructor(readonly limit: number, owner: string, entries: Iterable<WorkerOwner>) {
		super("All Pi workers are busy. Stop a running conversation or cancel a running background job, then try again.");
		this.busy = Array.from(entries).filter(item => item.clientId === owner)
			.map(({ sessionId, entryType }) => ({ sessionId, entryType }));
	}
}

export interface WorkerLease {
	readonly closing: boolean;
	setBusy(value: boolean): void;
	rebind(sessionId: string): void;
	release(): void;
}

interface Slot {
	owner: WorkerOwner;
	evict: () => Promise<void>;
	idleAt?: number;
	closing: boolean;
	released: boolean;
	timer?: ReturnType<typeof setTimeout>;
}

/** Admission is synchronous up to the reservation. Startup, eviction and TUI
 * transitions all occupy a slot. Never run a fifth process during an eviction. */
export class WorkerPool {
	private slots = new Set<Slot>();
	private clock = 0;

	constructor(readonly limit = 4, readonly idleMs = 5 * 60_000) {
		if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(idleMs) || idleMs < 1 || idleMs > 2147483647) throw Error("Invalid Pi worker limits");
	}

	get size() { return this.slots.size; }

	private victim(clientId: string) {
		if (this.slots.size < this.limit) return;
		let oldest: Slot | undefined;
		for (const slot of this.slots) {
			if (!slot.closing && slot.idleAt !== undefined && (!oldest || slot.idleAt < oldest.idleAt!)) oldest = slot;
		}
		if (!oldest) throw new WorkerCapacityError(this.limit, clientId, Array.from(this.slots, slot => slot.owner));
		return oldest;
	}

	check(clientId: string) { this.victim(clientId); }

	private async close(slot: Slot) {
		slot.closing = true;
		clearTimeout(slot.timer);
		await slot.evict();
		this.slots.delete(slot);
	}

	async acquire(owner: WorkerOwner, evict: () => Promise<void>): Promise<WorkerLease> {
		const previous = this.victim(owner.clientId);
		// Exchange the slot before draining. The victim's exit notification
		// may release its lease while cleanup is still running.
		const slot: Slot = { owner, evict, closing: false, released: false };
		if (previous) this.slots.delete(previous);
		this.slots.add(slot);
		if (previous) {
			try { await this.close(previous); }
			catch (error) {
				this.slots.delete(slot);
				if (!previous.released) this.slots.add(previous);
				throw error;
			}
		}
		return {
			get closing() { return slot.closing; },
			rebind: sessionId => { slot.owner = { ...slot.owner, sessionId }; },
			setBusy: value => {
				if (slot.closing) return;
				clearTimeout(slot.timer);
				slot.idleAt = value ? undefined : ++this.clock;
				if (!value) {
					slot.timer = setTimeout(() => {
						void this.close(slot).catch(error => console.warn("Pi worker could not be retired", error));
					}, this.idleMs);
					slot.timer.unref();
				}
			},
			release: () => {
				slot.released = true;
				slot.closing = true;
				clearTimeout(slot.timer);
				this.slots.delete(slot);
			},
		};
	}
}
