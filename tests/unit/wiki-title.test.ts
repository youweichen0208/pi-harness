import { describe, expect, it } from "vitest";
import { wikiMetadata, wikiTitleSources, editWikiTitle } from "../../server/wiki-links.js";

describe("Wiki document title sources", () => {
	it.each([
		["# Welcome\n\nText [[here]].\n", "# 新的标题\n\nText [[here]].\n", "heading"],
		["---\ntitle: Welcome\ntags: [daily, work]\n---\n\nText\n", "---\ntitle: 新的标题\ntags: [daily, work]\n---\n\nText\n", "yaml"],
		["---\r\ntitle: 'Welcome' # intro\r\nowner: y\r\n---\r\n\r\n# Welcome\r\n", "---\r\ntitle: '新的标题' # intro\r\nowner: y\r\n---\r\n\r\n# Welcome\r\n", "yaml"],
		['---\ntitle: "Welcome"\n---\n# Another\n', '---\ntitle: "新的标题"\n---\n# Another\n', "yaml"],
		["[a](./b.md)\r\n", "# 新的标题\r\n\r\n[a](./b.md)\r\n", "filename"],
		["---\nauthor: me\n...\n\nIntro\n", "---\nauthor: me\n...\n# 新的标题\n\nIntro\n", "filename"],
		["Welcome\n======\nText", "新的标题\n======\nText", "heading"],
		["  #   Welcome  ###   \r\n\r\nOther", "  #   新的标题  ###   \r\n\r\nOther", "heading"],
	])("preserves unrelated bytes in %j", (text, expected, kind) => {
		const [source] = wikiTitleSources(text, "note.md");
		expect(source.kind).toBe(kind);
		const updated = editWikiTitle(text, source, "新的标题");
		expect(updated).toBe(expected);
		expect(wikiMetadata(updated!).title).toBe("新的标题");
	});
	it("explains competing titles and edits only the chosen one", () => {
		const text = "---\ntitle: Top # comment\n---\n\n# **Top**\n\n# Other\n";
		const [yaml, heading] = wikiTitleSources(text, "t.md");
		expect(wikiMetadata(text).title).toBe("Top");
		expect(heading.value).toBe("**Top**");
		expect(editWikiTitle(text, heading, "Body")).toBe(text.replace("**Top**", "Body"));
		const updated = editWikiTitle(text, yaml, 'Title: # 字符 "q"');
		expect(updated).toBe(text.replace("Top #", '"Title: # 字符 \\"q\\"" #'));
		expect(wikiMetadata(updated!).title).toBe('Title: # 字符 "q"');
	});
	it("does not use nested or fenced headings as a document source", () => {
		const text = "> # Quoted\n\n~~~md\n# Example\n~~~\n\n# Document\n";
		const [source] = wikiTitleSources(text, "file.md");
		expect(wikiMetadata(text).title).toBe("Document");
		expect(editWikiTitle(text, source, "Changed")).toBe(text.replace("Document", "Changed"));
	});
	it("rejects empty, multiline or stale edits and protects structured YAML", () => {
		const text = "# Example\n";
		const [source] = wikiTitleSources(text, "x.md");
		expect(editWikiTitle(text, source, "  ")).toBeNull();
		expect(editWikiTitle(text, source, "oops\n# multi")).toBeNull();
		expect(editWikiTitle("# Updated\n", source, "old")).toBeNull();
		expect(wikiTitleSources("---\ntitle: [one, two]\n---\n# Hi", "n.md")[0].locked).toBe(true);
	});
});
