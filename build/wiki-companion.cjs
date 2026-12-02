// A separate LaunchServices application, sharing the enclosing app's backend and code.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
module.exports = function bundleWikiCompanion(appPath) {
	const contents = path.join(appPath, "Contents");
	const version = JSON.parse(fs.readFileSync(path.join(contents, "Resources/app/package.json"), "utf8")).version;
	const bundle = path.join(contents, "Helpers", "pi 知识库.app");
	const target = path.join(bundle, "Contents");
	fs.mkdirSync(path.join(target, "MacOS"), { recursive: true });
	fs.mkdirSync(path.join(target, "Resources", "app"), { recursive: true });
	fs.copyFileSync(path.join(contents, "MacOS", "pi"), path.join(target, "MacOS", "pi-wiki"));
	const frameworks = path.join(target, "Frameworks");
	fs.mkdirSync(frameworks);
	for (const entry of fs.readdirSync(path.join(contents, "Frameworks"))) {
		if (!entry.endsWith(".app")) {
			fs.cpSync(path.join(contents, "Frameworks", entry), path.join(frameworks, entry), { recursive: true, verbatimSymlinks: true });
			continue;
		}
		const helperName = entry.replace(/^pi /, "pi 知识库 ");
		const helper = path.join(frameworks, helperName);
		fs.cpSync(path.join(contents, "Frameworks", entry), helper, { recursive: true });
		const oldExecutable = entry.slice(0, -4), executable = helperName.slice(0, -4);
		fs.renameSync(path.join(helper, "Contents/MacOS", oldExecutable), path.join(helper, "Contents/MacOS", executable));
		const plist = path.join(helper, "Contents/Info.plist");
		for (const [key, value] of [["CFBundleExecutable", executable], ["CFBundleName", executable], ["CFBundleIdentifier", "com.youweichen.pi-harness.wiki." + entry.replace(/[^a-zA-Z]/g, "")]]) {
			execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${value}`, plist]);
		}
		execFileSync("codesign", ["--force", "--sign", "-", helper]);
	}
	fs.copyFileSync(path.join(__dirname, "wiki-icon.png"), path.join(target, "Resources", "wiki-icon.png"));
	fs.copyFileSync(path.join(__dirname, "wiki-icon.icns"), path.join(target, "Resources", "icon.icns"));
	fs.writeFileSync(path.join(target, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.youweichen.pi-harness.wiki</string>
<key>CFBundleName</key><string>pi 知识库</string>
<key>CFBundleDisplayName</key><string>pi 知识库</string>
<key>CFBundleExecutable</key><string>pi-wiki</string>
<key>CFBundleIconFile</key><string>icon.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>`);
	fs.writeFileSync(path.join(target, "Resources", "app", "package.json"), JSON.stringify({ name: "pi-wiki", version, main: "index.cjs" }));
	fs.writeFileSync(path.join(target, "Resources", "app", "index.cjs"), `process.env.PI_WIKI_COMPANION = "1";\nimport(require("node:url").pathToFileURL(require("node:path").resolve(__dirname, "../../../../../Resources/app/electron/main.mjs")).href);\n`);
	execFileSync("codesign", ["--force", "--sign", "-", bundle], { stdio: "inherit" });
	return bundle;
};
