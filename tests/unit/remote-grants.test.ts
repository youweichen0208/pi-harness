import { expect, it } from "vitest";
import { RemoteGrants } from "../../server/remote-grants.js";
it("binds node authorization to client, conversation and runtime", () => {
	const grants = new RemoteGrants();
	const grant = grants.set("client", "conversation", "runtime", "saved-node");
	for (const identity of [["other", "conversation", "runtime"], ["client", "other", "runtime"], ["client", "conversation", "new-runtime"]]) expect(grants.get(...identity as [string, string, string])).toBeUndefined();
	expect(grants.get("client", "conversation", "runtime")).toEqual(grant);
	expect(new RemoteGrants().get("client", "conversation", "runtime")).toBeUndefined();
});
it("revokes captured grants after reassociation, node deletion and disconnect", () => {
	const grants = new RemoteGrants();
	const first = grants.set("client", "conversation", "runtime", "node-a");
	grants.set("client", "conversation", "runtime", "node-b");
	expect(() => grants.assert(first)).toThrow(/expired/);
	const second = grants.get("client", "conversation", "runtime")!;
	grants.revokeNode("node-b");
	expect(() => grants.assert(second)).toThrow(/expired/);
	const third = grants.set("client", "conversation", "runtime", "node-a");
	grants.revoke("client");
	expect(() => grants.assert(third)).toThrow(/expired/);
});
