import { offlineCase } from "./lib/pi-suite.mjs";
import { taskControl } from "./lib/pi-task-control.mjs";

if (!process.argv.includes("--browser")) await offlineCase("task-control", taskControl);
await offlineCase("task-control-browser", taskControl, { browser: true });
