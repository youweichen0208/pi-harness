import { writeFileSync } from "node:fs";
import { openLibrary } from "./library.js";
const [dir, cmd, ...args] = process.argv.slice(2);
let lib;
try {
	lib = await openLibrary(dir);
	switch (cmd) {
		case "import": console.log(JSON.stringify(await lib.importFile(args[0], { tags: args.slice(1) }))); break;
		case "list": console.log(JSON.stringify(await lib.list({ tags: args }))); break;
		case "export": writeFileSync(args[1], await lib.read(args[0]), { flag: "wx" }); break;
		default: throw Error("Unknown command");
	}
} catch (e) {
	console.error(e.message);
	process.exitCode = 1;
} finally {
	await lib?.close();
}
