import { rmSync } from "node:fs";

// TypeScript leaves retired entry points in existing builds. Rebuild the generated tree.
rmSync(new URL("../dist/server/", import.meta.url), { recursive: true, force: true });
