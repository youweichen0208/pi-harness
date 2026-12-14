// Refresh this lock only after reviewing changes to the upstream wire schema and signing identity.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: { tag: requestedTag } } = parseArgs({ options: { tag: { type: "string" } } });
const stableTag = /^v\d+\.\d+\.\d+$/;
if (requestedTag !== undefined) assert.match(requestedTag, stableTag, "Expected --tag vMAJOR.MINOR.PATCH");
const api = "https://api.github.com/repos/can1357/oh-my-pi";
const publisher = "5E:1D:D8:0C:FE:02:F0:2E:35:E0:C0:27:0B:A4:0C:8C:8B:CC:4E:51:E9:A9:66:D0:FB:3D:10:9F:E1:C3:1A:6E";
const targets = ["darwin-arm64", "darwin-x64", "windows-x64", "windows-arm64", "linux-x64", "linux-arm64", "linux-musl-x64", "linux-musl-arm64"];
const download = (url, accept = "application/vnd.github+json") =>
	execFileSync("curl", ["--proto", "=https", "--proto-redir", "=https", "-fsSL", "--retry", "2", "--max-time", "90", "-H", "Accept: " + accept, url], { maxBuffer: 16 * 1024 * 1024 });
const json = url => JSON.parse(download(url));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const dir = mkdtempSync(join(tmpdir(), "omp-release-"));
try {
	const release = json(api + (requestedTag ? "/releases/tags/" + requestedTag : "/releases/latest"));
	const tag = release.tag_name;
	assert.match(tag, stableTag);
	if (requestedTag) assert.equal(tag, requestedTag);
	assert.equal(release.draft || release.prerelease, false);
	const commit = json(api + "/commits/" + tag).sha;
	assert.match(commit, /^[a-f0-9]{40}$/);
	const source = path => Buffer.from(json(api + "/contents/" + path + "?ref=" + commit).content, "base64");
	const cert = source("scripts/codesign-chain.pem");
	assert.equal(new X509Certificate(cert).fingerprint256, publisher, "Review upstream signing key rotation");
	writeFileSync(join(dir, "publisher.pem"), cert);
	const assets = new Map(release.assets.map(a => [a.name, a]));
	for (const name of ["SHA256SUMS.txt", "SHA256SUMS.txt.p7s"]) {
		const a = assets.get(name);
		const bytes = download(a.url, "application/octet-stream");
		assert.equal("sha256:" + digest(bytes), a.digest);
		writeFileSync(join(dir, name), bytes);
	}
	execFileSync("openssl", ["cms", "-verify", "-binary", "-inform", "DER", "-in", "SHA256SUMS.txt.p7s", "-content", "SHA256SUMS.txt", "-nointern", "-certfile", "publisher.pem", "-purpose", "any", "-out", "verified.txt", "-signer", "signer.pem"], { cwd: dir });
	assert.equal(new X509Certificate(readFileSync(join(dir, "signer.pem"))).fingerprint256, publisher);
	const sums = new Map(readFileSync(join(dir, "verified.txt"), "utf8").trim().split(/\r?\n/).map(line => {
		const [, sha, name] = /^([a-f0-9]{64}) {2}([^/]+)$/.exec(line);
		return [name, sha];
	}));
	const platforms = Object.fromEntries(targets.map(target => {
		const assetName = "omp-" + target + (target.startsWith("windows") ? ".exe" : "");
		const a = assets.get(assetName);
		const sha256 = sums.get(assetName);
		assert.ok(sha256 && a?.digest === "sha256:" + sha256, "Missing signed asset " + assetName);
		return [target, { assetName, size: a.size, downloadUrl: a.browser_download_url, assetApiUrl: a.url, sha256 }];
	}));
	const wireSchemaPath = "packages/coding-agent/src/modes/rpc/wire/rpc-wire.schema.json";
	const schema = source(wireSchemaPath);
	assert.ok(schema.length && JSON.parse(schema));
	const lock = { version: tag.slice(1), tag, commit, releaseUrl: release.html_url, releasePublishedAt: release.published_at, isPrerelease: false, protocolVersion: 2, wireSchemaPath, wireSchemaSha256: digest(schema), sha256SumsUrl: assets.get("SHA256SUMS.txt").browser_download_url, signatureUrl: assets.get("SHA256SUMS.txt.p7s").browser_download_url, signatureVerificationResult: "verified", publisherFingerprintSha256: publisher, verifiedAt: new Date().toISOString(), platforms };
	const output = new URL("../runtime/omp-runtime.lock.json", import.meta.url);
	const temporary = new URL(output.href + "." + process.pid + ".tmp");
	writeFileSync(temporary, JSON.stringify(lock, null, "\t") + "\n", { flag: "wx" });
	renameSync(temporary, output);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
