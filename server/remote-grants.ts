import { randomUUID } from "node:crypto";

export interface RemoteGrant {
	id: string;
	clientId: string;
	conversationId: string;
	runtimeId: string;
	nodeId: string;
}
/** Ephemeral authorization. A conversation switch never moves a grant. */
export class RemoteGrants {
	private grants = new Map<string, RemoteGrant>();
	private key(clientId: string, conversationId: string) { return JSON.stringify([clientId, conversationId]); }
	set(clientId: string, conversationId: string, runtimeId: string, nodeId: string): RemoteGrant {
		if (![clientId, conversationId, runtimeId, nodeId].every(value => value.length > 0)) throw new Error("Invalid remote authorization");
		const grant = { id: randomUUID(), clientId, conversationId, runtimeId, nodeId };
		this.grants.set(this.key(clientId, conversationId), grant);
		return { ...grant };
	}
	get(clientId: string, conversationId: string, runtimeId: string): RemoteGrant | undefined {
		const grant = this.grants.get(this.key(clientId, conversationId));
		return grant?.runtimeId === runtimeId ? { ...grant } : undefined;
	}
	assert(grant: RemoteGrant): void {
		const current = this.get(grant.clientId, grant.conversationId, grant.runtimeId);
		if (!current || current.id !== grant.id || current.nodeId !== grant.nodeId) throw new Error("Remote authorization expired; associate the node again");
	}
	revoke(clientId: string, conversationId?: string): void {
		for (const [key, grant] of this.grants) if (grant.clientId === clientId && (!conversationId || grant.conversationId === conversationId)) this.grants.delete(key);
	}
	revokeNode(nodeId: string): void {
		for (const [key, grant] of this.grants) if (grant.nodeId === nodeId) this.grants.delete(key);
	}
}
