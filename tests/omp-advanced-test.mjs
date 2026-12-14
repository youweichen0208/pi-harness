// The model in this entry point is always an isolated local HTTP server.
import { selection } from "./lib/omp-options.mjs";
import { runSuite } from "./lib/omp-suite.mjs";
await runSuite(selection(process.argv.slice(2), false));
