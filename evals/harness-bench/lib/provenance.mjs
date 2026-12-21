import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { root, bench, scratch, defaultImage, buildImage } from "./build.mjs";
import { readJson, saveJson, fingerprint } from "./evidence.mjs";
import { digest } from "./relay.mjs";
import { taskSpec } from "./catalog.mjs";
import { fetchSources, sources, upstream } from "./sources.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";

export const builtFile = join(scratch, "images.json");
export const quota = { cpus: 2, memory: "2g", pids: 256, tmp: "1g" };
const source = ["server", "tsconfig.server.json", "web/src", "web/public", "web/index.html", "web/tsconfig.json", "web/vite.config.ts",
	"package.json", "package-lock.json", "scripts/clean-server.mjs", "scripts/check-lockfile.mjs"];
const adapter = ["container", "dependencies", "lib/build-profile.mjs", "lib/build.mjs"].map(path => join(bench, path))
	.concat(["tests/lib/test-env.mjs", "tests/lib/isolated-server.mjs"].map(path => join(root, path)));
const builds = { sourceHash: source.map(path => join(root, path)), adapterHash: adapter,
	productHash: [join(root, "dist/server"), join(root, "web/dist")] };
const invoke = (command,args) => execFileSync(command,args,{ cwd:root, env:testEnv(), encoding:"utf8", stdio:"inherit" });
const read = (command,args) => execFileSync(command,args,{ cwd:root, env:testEnv(), encoding:"utf8", timeout:30000 }).trim();
export const imageId = tag => read("docker", ["image", "inspect", tag, "--format", "{{.Id}}"]);
// Docker Desktop may discard an untagged OCI index even with containers
// running from its platform manifest. Give every frozen index a durable name.
export function pinImage(id, run = invoke) {
	if (!/^sha256:[\da-f]{64}$/.test(id)) throw Error("Expected an immutable image digest");
	const name = "pi-bench:frozen-" + id.slice(7);
	run("docker", ["tag", id, name]);
	return name;
}
export function fingerprints(inputs) {
	return Object.fromEntries(Object.entries(inputs).map(([key,paths]) => [key,fingerprint(...paths)]));
}
export function seal(fields) {
	const values = JSON.parse(JSON.stringify(fields));
	return { ...values, fingerprint: digest(values) };
}
export function verifySeal(manifest) {
	const { fingerprint: id, ...rest } = manifest;
	if (id !== digest(rest)) throw Error("Experiment manifest has changed");
	return manifest;
}
export function checkBuild(frozen, current) {
	for (const key of Object.keys(current)) if (current[key] !== frozen[key]) {
		throw Error("Changed " + key + " since the local build. Run --prepare for a new experiment, or restore the frozen inputs to resume.");
	}
}
function versions() {
	const file = readJson(join(root, "package-lock.json")).packages;
	const sdk = file["node_modules/@earendil-works/pi-coding-agent"].version;
	const protocol = Number(readFileSync(join(root,"server/protocol-version.ts"),"utf8").match(/PROTOCOL_VERSION\s*=\s*(\d+)/)?.[1]);
	if (sdk !== "1.10.0" || sdk !== file["node_modules/@earendil-works/pi-ai"].version || protocol !== 95) throw Error("Native parity requires Pi 1.10.0 and WS v95");
	return { gitHead: read("git", ["rev-parse","HEAD"]), sdk, protocol, host: process.platform, arch: process.arch,
		node: process.version, docker: read("docker", ["info","--format","{{.OSType}} {{.Architecture}} {{.NCPU}} {{.MemTotal}}"]) };
}

/** The allowlisted build context includes the compiled local tree, even for uncommitted changes. */
export async function prepare() {
	invoke("npm", ["run", "check:lockfile"]);
	const before = fingerprints({ sourceHash: builds.sourceHash, adapterHash: adapter });
	invoke("npm", ["run", "build"]);
	const compiled = fingerprints(builds);
	checkBuild(compiled, before);
	fetchSources();
	if (existsSync(builtFile)) {
		const existing = verifySeal(readJson(builtFile));
		for (const id of Object.values(existing.images)) {
			const available = read("docker", ["images", "--no-trunc", "--quiet", "--filter", "reference=pi-bench:*"]);
			if (available.split("\n").includes(id)) pinImage(id);
		}
	}
	await buildImage({ image: "pi-bench:product-v95", product: true });
	await buildImage();
	const tags = [defaultImage, "pi-bench:product-v95"];
	for (const task of ["py", "A1", "B4"]) {
		const target = task === "py" ? "python-agent" : "node-agent";
		const tag = defaultImage + "-" + task.toLowerCase();
		invoke("docker", ["build", "--target", target, ...(task === "py" ? [] : ["--build-arg", "TASK=" + task]),
			"-t", tag, join(bench, "dependencies")]);
		tags.push(tag);
	}
	checkBuild(compiled, fingerprints(builds));
	const sourceFiles = Object.fromEntries(Object.keys(upstream).flatMap(task =>
		["base", "reference"].filter(kind => upstream[task][kind]).map(kind => {
			const key = task + "-" + kind;
			return [key, fingerprint(join(sources, key))];
		})));
	const images = Object.fromEntries(tags.map(tag=>[tag, imageId(tag)]));
	for (const id of Object.values(images)) pinImage(id);
	const result = seal({ ...versions(), ...compiled, sourceFiles, images });
	saveJson(builtFile, result);
	return result;
}
export function candidateTags(productHash) {
	if (!/^[a-f0-9]{64}$/.test(productHash)) throw Error("Candidate product digest required");
	const prefix="pi-bench:verify-"+productHash;
	return { "pi-bench:wave1":prefix+"-agent", "pi-bench:product":prefix+"-product" };
}

// Normal --prepare moves the default tags. Verification runs need the
// baseline and the candidate available side by side, including after resume.
export async function prepareCandidate(out) {
	const cleanHead=()=>{
		if(read("git",["status","--porcelain","--untracked-files=normal"])) throw Error("Build the candidate from a clean checkout");
		return read("git",["rev-parse","HEAD"]);
	};
	const head=cleanHead();
	invoke("npm", ["run","check:lockfile"]);
	const before=fingerprints({sourceHash:builds.sourceHash,adapterHash:adapter});
	invoke("npm",["run","build"]);
	const compiled=fingerprints(builds);
	checkBuild(compiled,before);
	const images={};
	for(const [key,image] of Object.entries(candidateTags(compiled.productHash))) {
		await buildImage({image,product:key==="pi-bench:product"});
		images[key]=imageId(image);
		pinImage(images[key]);
	}
	checkBuild(compiled,fingerprints(builds));
	const platform=versions();
	if(platform.gitHead!==head || cleanHead()!==head) throw Error("Candidate checkout changed during build");
	const frozen=seal({kind:"candidate",clean:true,...platform,...compiled,images});
	saveJson(join(out,"candidate.json"),frozen,{exclusive:true});
	return frozen;
}

export function localInputs(tasks, built = builtFile, {release = false} = {}) {
	if (!existsSync(built)) throw Error("Missing local build. Run npm run eval:harness -- --prepare first.");
	const inputs = verifySeal(readJson(built));
	checkBuild(inputs, fingerprints(builds));
	const images = {}, sourcesUsed = {}, resolved = new Set();
	for (const task of new Set(tasks)) {
		const spec = taskSpec(task);
		const tag = spec.image;
		if (!resolved.has(tag)) {
			if (inputs.images[tag] !== imageId(tag)) throw Error("Changed image " + tag);
			pinImage(inputs.images[tag]);
		}
		resolved.add(tag);
		images[task] = inputs.images[tag];
		if (!upstream[task]) continue;
		for (const kind of ["base", "reference"]) {
			if (!upstream[task][kind]) continue;
			const key = task + "-" + kind;
			if (inputs.sourceFiles[key] !== fingerprint(join(sources,key))) throw Error("Changed source tree " + key);
			sourcesUsed[key] = inputs.sourceFiles[key];
		}
	}
	const { images: tags, sourceFiles, fingerprint: buildId, ...product } = inputs;
	const runnerHash = fingerprint(join(bench,"run.mjs"), join(bench,"lib"), join(root,"tests/lib/pi-workbench.mjs"));
	const taskHash = fingerprint(join(bench, "tasks"));
	const holdout=images.V1?{holdoutHash:fingerprint(taskSpec("V1").dir)}:{};
	return { images, sourcesUsed, provenance: { ...product, buildId, taskHash, runnerHash, ...holdout }, quota:release ? {...quota,memory:"1g"} : quota };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await prepare(), null, 2));
