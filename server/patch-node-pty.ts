// Load before node-pty. Packaged copies are patched by afterPack before
// signing. Keep the best-effort compatibility fix for writable npm installs.
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { patchWindowsPtyFiles } from "./patch-windows-pty.js";

// node-pty 1.1.0 drains a naturally exited ConPTY's output, then destroys
// its output socket. Its pipe worker still listens for connections and keeps
// Node alive. Release it after the final drain, including in read-only installs.
if (process.platform === "win32") {
	const require = createRequire(import.meta.url);
	try {
		patchWindowsPtyFiles(dirname(dirname(require.resolve("node-pty"))));
	} catch {
		// Read-only npm installations may still use the runtime guards below.
	}
	interface ConptyAgent {
		_useConptyDll: boolean;
		_inSocket: { destroy(): void };
		_conoutSocketWorker: { dispose(): void };
		_cleanUpProcess(): void;
	}
	const { WindowsPtyAgent } = require("node-pty/lib/windowsPtyAgent.js") as {
		WindowsPtyAgent: { prototype: ConptyAgent };
	};
	const cleanup = WindowsPtyAgent.prototype._cleanUpProcess;
	WindowsPtyAgent.prototype._cleanUpProcess = function () {
		cleanup.call(this);
		if (!this._useConptyDll) {
			this._inSocket.destroy();
			this._conoutSocketWorker.dispose();
		}
	};
}
