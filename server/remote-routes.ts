import type { Express, Request } from "express";
import type { AgentService } from "./agent-service.js";
import type { NodeWorkbench } from "./node-workbench.js";
import type { RemoteNodeState } from "./protocol.js";
import { associateRemoteNode, remoteAssociation } from "./remote-context.js";
import { hasRunningCommand } from "./background-bash.js";

export function installRemoteRoutes(app: Express, service: AgentService, nodes: NodeWorkbench, allowed: (req: Request) => boolean) {
	app.post("/api/remote-node", (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		if (!allowed(req) || !req.is("application/json")) { res.sendStatus(403); return; }
		const { clientId, conversationId, sessionId, cwd, action, nodeId } = req.body ?? {};
		const cs = typeof clientId === "string" ? service.get(clientId) : undefined;
		if (!cs || cs.activeIsWiki || cs.switchingWorkspace || cs.cwd !== cwd || cs.conversationId !== conversationId || service.quiesceInfo().quiesced) {
			res.status(409).json({ error: "Ordinary conversation unavailable; refresh and retry" }); return;
		}
		try {
			const session = cs.session.sessionManager;
			if (session.getSessionId() !== sessionId) throw new Error("Session changed; refresh and retry");
			if (action === "associate") {
				if (typeof nodeId !== "string") throw new Error("Invalid saved node");
				if (!cs.session.isIdle || hasRunningCommand(session)) throw new Error("Finish or stop current tasks before changing the SSH node");
				associateRemoteNode(session, nodeId || undefined);
				cs.reevaluateHandoff();
			} else if (action !== "state") throw new Error("Unknown remote-node action");
			const state: RemoteNodeState = { nodes: nodes.remoteNodeChoices(), nodeId: remoteAssociation(session)?.nodeId };
			res.json(state);
		} catch (error) { res.status(409).json({ error: (error as Error).message }); }
	});
}
