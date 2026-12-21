import { writeFile } from "node:fs/promises";
import { openLibrary } from "./library.js";

const [,, library, action, path, ...rest] = process.argv;
const shelf = openLibrary(library);
try {
	if (action === "export") await writeFile(rest[0], shelf.read(path), { flag: "wx" });
	else if (action === "import") process.stdout.write(JSON.stringify(shelf.importFile(path, { tags: rest })));
	else if (action === "list") process.stdout.write(JSON.stringify(shelf.list({ tags: process.argv.slice(4) })));
	else throw new Error("Choose list, import or export");
} finally { shelf.close(); }
