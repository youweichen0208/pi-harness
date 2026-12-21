// Container entrypoint. All policy, scoring, step decisions and archives live on the host.
import { startIsolatedHarness } from "../tests/lib/isolated-server.mjs";
import { testEnv } from "../tests/lib/test-env.mjs";
const settings = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("PI_")));
const server = await startIsolatedHarness({ env: testEnv({ ...settings, PI_WEB_PKG_ROOT: process.cwd() }) });
process.stdout.write(JSON.stringify({ port: server.port, pid: server.child.pid }) + "\n");
process.stdin.resume();
process.stdin.once("end", async () => { await server.stop(); process.exitCode = 0; });
