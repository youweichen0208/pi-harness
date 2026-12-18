import { randomUUID } from "node:crypto";
import type { NodeWorkbench } from "./node-workbench.js";
import { RemoteGrants } from "./remote-grants.js";
const grants = new RemoteGrants();
const contexts = new WeakMap<object, { clientId: string; runtimeId: string; conversationId: () => string | undefined }>();
let workbench: NodeWorkbench | undefined;
export function configureRemoteConnections(value: NodeWorkbench) { workbench = value; }
export function registerRemoteContext(session: object, clientId: string, conversationId: () => string | undefined, runtimeId: string = randomUUID()) {
	const context = { clientId, runtimeId, conversationId };
	contexts.set(session, context);
	return () => { if (contexts.get(session) === context) { const id = conversationId(); if (id) grants.revoke(clientId, id); contexts.delete(session); } };
}
export function associateRemoteNode(session: object, nodeId?: string) {
	const context = contexts.get(session), conversationId = context?.conversationId();
	if (!context || !conversationId || !workbench) throw new Error("Remote tools unavailable in this session; reload ordinary chat");
	if (!nodeId) { grants.revoke(context.clientId, conversationId); return; }
	if (!workbench.remoteNodeChoices().some(node => node.id === nodeId)) throw new Error("Saved SSH node unavailable");
	return grants.set(context.clientId, conversationId, context.runtimeId, nodeId);
}
export function remoteAssociation(session: object) {
	const context = contexts.get(session), id = context?.conversationId();
	return context && id ? grants.get(context.clientId, id, context.runtimeId) : undefined;
}
export async function acquireRemoteExecution(session: object) {
	const grant = remoteAssociation(session);
	if (!grant || !workbench) throw new Error("Associate a saved SSH node with this conversation first");
	const authorized = () => { try { grants.assert(grant); return remoteAssociation(session)?.id === grant.id; } catch { return false; } };
	const lease = await workbench.acquireExecConnection(grant.clientId, grant.nodeId, authorized);
	return { ...lease, nodeId: grant.nodeId };
}
