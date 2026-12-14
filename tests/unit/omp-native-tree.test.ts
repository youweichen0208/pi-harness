import { expect, it } from "vitest";
import { readTree } from "../../server/omp/tree.js";

const message = (id: string, parentId: string | null, role: string) => ({
	entry: { id, parentId, type: "message", message: { role, content: id } }, children: [],
});

// The public RPC tree supplies the ordering, resolved labels and roots, including
// orphan roots. A flat list of entries cannot describe all three.
const root = message("root", "missing-parent", "user");
const data = {
	tree: [{ ...root, label: "native label", children: [
		message("second", "root", "assistant"),
		message("first", "root", "user"),
	] }],
	leafId: "first",
};
const peer = { async command(name: string) {
	if (name === "get_tree") return { type: "response", data };
	if (name === "get_branch_messages") return { type: "response", data: { messages: [{ entryId: "first", text: "eligible" }] } };
	throw new Error("Unexpected RPC " + name);
} };

it("projects the native tree in order without reassembling entries or labels", async () => {
	const { nodes, active } = await readTree(peer, "all");
	expect(nodes.map(n => n.id)).toEqual(["root", "second", "first"]);
	expect(nodes[0]).toMatchObject({ label: "native label", childCount: 2, visibleParentId: null });
	expect([...active]).toEqual(["first", "root"]);
	expect(nodes[1]).toMatchObject({ onActivePath: false, depth: 1, visibleParentId: "root" });
	const branch = await readTree(peer, "user-only", "eligible");
	expect(branch.nodes).toMatchObject([{ id: "first", preview: "eligible", depth: 0 }]);
});
