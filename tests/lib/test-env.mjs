import { join } from "node:path";
import { tmpdir } from "node:os";
/**
 * test-env — 测试自起 server 的环境基线。
 *
 * 从 pi-harness/Electron 宿主里跑测试时，宿主自己的 PI_* 会泄进被测
 * server：PI_WEB_PKG_ROOT 让它伺服宿主自己的 web/dist（浏览器于是测的是
 * 另一个应用），PI_WEB_WORKSPACES_FILE / PI_SESSION_FILE 指向开发者真实的
 * 工作区与会话。CI 本来就没有 PI_*，剥除在 CI 是无操作、在本地是排雷。
 *
 * 不变量：scrubHostEnv() 调用过之后，进程 env 里剩下的 PI_* 全部是测试
 * 自己设的，testEnv() 不再剥它们——「先改 process.env 再 spawn」的旧式
 * 测试靠这一条把自设变量带给子进程。因此改过 process.env.PI_* 的测试
 * 必须先 scrub（scripts/check-test-env.mjs 强制）。
 *
 * 两种用法：
 * - 展开：`env: { ...testEnv(), PORT, PI_WEB_DATA_DIR }` —— 调用时快照，
 *   scrub 之后改过 process.env 也带得上（不反向修改 process.env）；
 * - 整包：`env: testEnv({ PORT, ... })` —— 同一函数的等价写法。
 * 两种都默认把 PI_WEB_PKG_ROOT 钉到 process.cwd()，显式 override 可覆盖
 * （如 before/after 双检出的 benchmark）。
 *
 * ELECTRON_RUN_AS_NODE 必须保留：宿主里 process.execPath 是 Electron，
 * 剥掉它会以 GUI 方式启动。
 */

let scrubbed = false;
// Automatic model discovery must never read the developer's other agents.
function isolateModelSources(env) {
	env.PI_WEB_OMP_CACHE_DIR ??= process.env.HARNESS_TEST_OMP_CACHE || join(tmpdir(), "pi-harness-test-omp");
	env.PI_WEB_OMP_HOME ??= join(tmpdir(), `pi-test-no-external-omp-${process.pid}`);
	const root = join(tmpdir(), `pi-test-no-external-sources-${process.pid}`);
	env.PI_CODING_AGENT_DIR ??= join(root, "agent");
	env.PI_SKIP_VERSION_CHECK = "1";
	env.PI_OFFLINE = "1";
	for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG", "XDG_CONFIG_HOME", "XDG_DATA_HOME"]) env[key] = join(root, key);
}


// A host model key can silently skip onboarding or enable real network calls in
// supposedly offline tests. Fixtures opt back in through testEnv(overrides), or
// set their own environment after scrubHostEnv(). Never mutate the parent env.
function isolateModelCredentials(env) {
	for (const key of Object.keys(env)) {
		if (/_API_KEY$/.test(key) || /^(ANTHROPIC_|OPENAI_|AZURE_OPENAI_|AWS_|GOOGLE_CLOUD_|GCLOUD_)/.test(key) || ["HF_TOKEN", "COPILOT_GITHUB_TOKEN", "GOOGLE_APPLICATION_CREDENTIALS"].includes(key)) delete env[key];
	}
	env.AWS_EC2_METADATA_DISABLED = "true";
}


/** 就地剥掉本进程 env 里的全部宿主 PI_*；此后 PI_* 命名空间归测试所有。 */
export function scrubHostEnv() {
	for (const key of Object.keys(process.env)) if (key.startsWith("PI_")) delete process.env[key];
	isolateModelSources(process.env);
	isolateModelCredentials(process.env);
	scrubbed = true;
}

/** env 快照：未 scrub 时先剥宿主 PI_*；PKG_ROOT 钉到仓库根；overrides 最后套。 */
export function testEnv(overrides = {}) {
	const env = { ...process.env };
	if (!scrubbed) {
		for (const key of Object.keys(env)) if (key.startsWith("PI_")) delete env[key];
		isolateModelSources(env);
		isolateModelCredentials(env);
	}
	env.PI_WEB_PKG_ROOT = process.cwd();
	return { ...env, ...overrides };
}
