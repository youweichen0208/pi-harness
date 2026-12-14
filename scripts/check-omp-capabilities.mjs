// Compare the test matrix with a local, digest-verified copy of the release
// schema. Never fetch a branch head or maintain a second command registry.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const [path, ...extra] = process.argv.slice(2);
assert(path && !extra.length, "Usage: npm run check:omp-capabilities -- <rpc-wire.schema.json>");
const lock = JSON.parse(readFileSync(new URL("../runtime/omp-runtime.lock.json", import.meta.url), "utf8"));
const bytes = readFileSync(path);
assert.equal(createHash("sha256").update(bytes).digest("hex"), lock.wireSchemaSha256, "Wire schema differs from " + lock.tag);
const { $defs, "x-rpc": rpc } = JSON.parse(bytes);
const matrix = readFileSync(new URL("../tests/fixtures/omp-capabilities.md", import.meta.url), "utf8");
const rows = section => matrix.split("## " + section)[1].split("\n## ")[0].split(/\r?\n/)
	.filter(row => row.startsWith("| ")).slice(1).map(row => row.slice(1, -1).split("|").map(cell => cell.trim()));

const commands = rows("RPC 命令");
const names = commands.map(([number, name, ...columns], i) => {
	assert.equal(Number(number), i + 1, "Non-sequential RPC row");
	assert(columns.length === 4 && columns.every(Boolean), "Missing RPC status, implementation or evidence for " + name);
	return name.match(/^`(\w+)`/)?.[1];
});
assert.deepEqual(names, rpc.commands.map(command => command.name), "RPC command inventory or order changed");

function variants(name, field = "type") {
	const definition = $defs[name];
	if (definition.anyOf) return definition.anyOf.flatMap(item => variants(item.$ref.split("/").at(-1), field));
	const value = definition.properties[field].const;
	assert.equal(typeof value, "string", "Missing " + field + " in " + name);
	return [value];
}

const documented = [];
for (const [label, ...columns] of rows("事件、请求与回传")) {
	assert(columns.length === 4 && columns.every(Boolean), "Incomplete event row " + label);
	for (const [, group] of label.matchAll(/`([^`]+)`/g)) {
		// message_start/update/end abbreviates three separate frames.
		const [first, ...suffixes] = group.split("/");
		const prefix = first.slice(0, first.lastIndexOf("_") + 1);
		documented.push(first, ...suffixes.map(suffix => prefix + suffix));
	}
}
const server = new Set(variants(rpc.serverFrame));
const inbound = new Set(variants(rpc.inbound));
const methods = variants("ExtensionUiRequest", "method");
const inventory = new Set([...server, ...inbound, ...methods]);
assert.deepEqual(documented.sort(), [...inventory].sort(), "Missing, duplicate or obsolete frame type or extension UI method");
console.log(lock.tag, names.length, "commands,", server.size, "server frame types including", variants(rpc.sessionEvent).length,
	"session events,", inbound.size, "inbound frame types,", methods.length, "extension UI methods documented.");
