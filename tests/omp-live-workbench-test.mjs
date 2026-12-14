// Never imported by offline scenarios. Parse and validate *before* accessing settings.
import { liveCredentials, selection } from "./lib/omp-options.mjs";

const options = selection(process.argv.slice(2), true);
const credentials = await liveCredentials(options);
const { runSuite } = await import("./lib/omp-suite.mjs");
await runSuite(options, credentials);
