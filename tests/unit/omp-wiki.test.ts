import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WikiCapabilities } from "../../server/omp/wiki.js";
import type { OmpFrame } from "../../server/omp/transport.js";
import { WikiService } from "../../server/wiki-service.js";

describe("OMP Wiki capabilities", () => {
	it("checks scope, version and attribution for URI writes and expires project access", async () => {
		const root = await mkdtemp(join(tmpdir(), "omp-wiki-policy-"));
		const cwd = join(root, "wiki"), other = join(root, "project");
		const service = new WikiService(join(root, "history"));
		const host = new WikiCapabilities(service, cwd, "session");
		let id = 0, authorized = true;
		const request = (frame: OmpFrame) => new Promise<OmpFrame>(resolve => host.handle({ ...frame, id: String(++id) }, resolve));
		const uri = (url: string, content?: string) => request({ type: "host_uri_request", operation: content === undefined ? "read" : "write", url, content });
		try {
			await mkdir(cwd); await mkdir(other);
			await writeFile(join(cwd, "doc.md"), "original"); await writeFile(join(other, "external.md"), "allowed only by grant");
			if (process.platform !== "win32") {
				await symlink("doc.md", join(cwd, "alias.md"));
				const link = "wiki://session/alias.md";
				const preview = await uri(link);
				expect(preview.content).toBe("original");
				expect(await uri(link + "?" + (preview.notes as string[])[0], "overwrite")).toHaveProperty("isError", true);
				const version = (await service.documentContent(cwd, "doc.md")).version;
				expect(await request({ type: "host_tool_call", toolName: "wiki_write", toolCallId: "w", arguments: { path: "alias.md", text: "overwrite", version } })).toHaveProperty("isError", true);
				expect(await readFile(join(cwd, "doc.md"), "utf8")).toBe("original");
			}
			const base = "wiki://session/doc.md";
			const read = await uri(base);
			expect(read.content).toBe("original");
			const version = (read.notes as string[])[0];
			expect(await uri(base + "?" + version, "updated")).not.toHaveProperty("isError");
			expect(await uri(base + "?" + version, "stale")).toHaveProperty("isError", true);
			expect(await readFile(join(cwd,"doc.md"),"utf8")).toBe("updated");
			expect((await service.state(cwd)).revisions[0]).toMatchObject({ author:"omp", sessionId:"session", conversationId:"session" });
			for (const denied of ["wiki://other/doc.md", "wiki://session/%2e%2e/external.md", "wiki://session/file%2fdoc.md"]) expect(await uri(denied)).toHaveProperty("isError",true);
			if (process.platform !== "win32") { await symlink(join(other,"external.md"),join(cwd,"link.md")); expect(await uri("wiki://session/link.md")).toHaveProperty("isError",true); }
			const source = () => request({ type:"host_tool_call", toolName:"source_read", toolCallId:"r", arguments:{path:"external.md"} });
			expect(await source()).toHaveProperty("isError",true);
			await host.selectSource(other, () => authorized);
			expect(JSON.stringify(await source())).toContain("allowed only by grant");
			authorized = false; expect(await source()).toHaveProperty("isError",true);
			host.revokeSource();
			expect(host.tools.map(t => t.name)).not.toContain("source_read");
		} finally { host.close(); await rm(root, { recursive:true, force:true }); }
	});
});
