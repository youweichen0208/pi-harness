import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bindChatModel, readChatModel, hasOwnModel, listSharedModels } from "../../server/omp/shared-model.js";

let root: string, chat: string, wiki: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "wiki-model-"));
	chat = join(root, "chat");
	wiki = join(root, "wiki", ".omp", "agent");
	await mkdir(chat);
	await mkdir(wiki, { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const provider = {
	api: "openai-completions", baseUrl: "https://models.example.invalid/v1", apiKey: "test-credential",
	headers: { "x-tenant": "test-header" }, models: [{ id: "first" }, { id: "second", name: "Second", headers: { "x-model": "test-model-header" } }],
};
const save = (value: unknown) => writeFile(join(chat, "models.yml"), JSON.stringify({ providers: {
	other: { ...provider, apiKey: "unrelated-credential" }, chosen: value,
} }));

it("offers only transferable models allowed by Chat and never projects configuration into menu items", async () => {
	await save({ ...provider, models: [
		{ id: "bad", headers: { authorization: "!command" } },
		{ id: "second", name: "From file" }, { id: "second" },
	] });
	const allowed = [
		{ provider: "chosen", id: "bad", name: "Invalid" },
		{ provider: "chosen", id: "second", name: "From Chat" },
		{ provider: "login", id: "private", name: "Account only" },
	];
	expect(await listSharedModels(chat, allowed)).toEqual([allowed[1]]);
	expect(await listSharedModels(chat, [])).toEqual([]);
	await save({ ...provider, apiKey: "EXTERNAL_API_KEY" });
	expect(await listSharedModels(chat, allowed)).toEqual([]);
});

it("takes one model from the exact provider and keeps all credentials out of the temporary profile", async () => {
	await save(provider);
	await writeFile(join(chat, "config.yml"), "modelRoles:\n  default: other/first:high\n");
	const model = await readChatModel({ profile: chat, provider: "chosen", id: "second" });
	expect(model?.ref).toBe("chosen/second");
	expect(Object.values(model!.env).sort()).toEqual(["test-credential", "test-header", "test-model-header"]);
	const binding = await bindChatModel(wiki, model!);
	expect(binding.dir).not.toBe(wiki);
	const raw = await readFile(join(binding.dir, "models.yml"), "utf8");
	const catalog = JSON.parse(raw);
	expect(raw).not.toMatch(/credential|test-header|test-model-header/);
	expect(Object.keys(catalog.providers)).toEqual(["chosen"]);
	expect(catalog.providers.chosen.models).toEqual([{ id: "second", name: "Second", headers: { "x-model": expect.any(String) } }]);
	expect(await readdir(wiki)).toEqual([]);
	await binding.close();
	expect(await readdir(join(wiki, ".."))).toEqual(["agent"]);
	expect((await readChatModel(chat))?.ref).toBe("other/first");
	expect(await readChatModel({ profile: chat, provider: "chosen", id: "deleted" })).toBeUndefined();
});

it("keeps configured or malformed Wiki overrides, but accepts an empty catalog", async () => {
	expect(await hasOwnModel(wiki)).toBe(false);
	const file = join(wiki, "models.yml");
	await writeFile(file, "providers: {}\n");
	expect(await hasOwnModel(wiki)).toBe(false);
	await writeFile(file, "providers: [");
	expect(await hasOwnModel(wiki)).toBe(true);
	await writeFile(file, JSON.stringify({ providers: { chosen: provider } }));
	expect(await hasOwnModel(wiki)).toBe(true);
	await rm(file);
	await writeFile(join(wiki, "config.yml"), "modelRoles:\n  default: chosen/second\n");
	expect(await hasOwnModel(wiki)).toBe(true);
});

it("rejects commands, non-declarative credentials and unsupported endpoints without substituting another model", async () => {
	const source = { profile: chat, provider: "chosen", id: "first" };
	for (const override of [
		{ apiKey: "!echo untrusted" }, { apiKey: "PROVIDER_API_KEY" }, { apiKey: undefined },
		{ headers: { key: "!echo untrusted" } }, { models: [{ id: "first", headers: { key: "!echo untrusted" } }] },
		{ baseUrl: "http://remote.invalid" }, { baseUrl: "https://example.invalid/?key=test" },
		{ baseUrl: "https://name:password@example.invalid" }, { api: "invalid" },
	]) {
		await save({ ...provider, ...override });
		expect(await readChatModel(source)).toBeUndefined();
	}
	await writeFile(join(chat, "models.yml"), "providers: [");
	expect(await readChatModel(source)).toBeUndefined();
});
