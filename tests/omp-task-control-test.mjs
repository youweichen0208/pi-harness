import { offlineCase } from "./lib/omp-suite.mjs";
import { taskControl } from "./lib/omp-task-control.mjs";

await offlineCase("task-control", taskControl, { browser: process.argv.includes("--browser") });
