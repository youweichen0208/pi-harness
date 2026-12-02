// electron-builder afterPack 钩子：给 macOS 构建产物做临时签名（ad-hoc signing）。
//
// 背景：electron-builder.yml 里 mac.identity 是 null（没有 Apple 开发者证书，
// 不想花钱签名/公证），但 Apple Silicon（arm64）从 macOS 11 起要求可执行文件
// 必须至少有一个签名（哪怕是 ad-hoc 的 `codesign --sign -`）才能启动——完全没
// 签名的 arm64 app，系统会直接报「已损坏，应该将其移到废纸篓」，且没法像
// 「未知开发者」那样右键打开跳过，只能靠用户在终端手动 `xattr -cr` 才能用。
//
// 加上这一步 ad-hoc 签名后，效果会变成「无法验证开发者」提示：macOS 14 及更早
// 右键 App → 打开 → 再点一次「打开」即可；macOS 15 及以后右键也会被拦，需在
// 「系统设置 → 隐私与安全性」底部点「仍要打开」（或 `xattr -dr com.apple.quarantine`）。
// 这不是真正的代码签名/公证（不需要 Apple 开发者账号，免费），只是让系统
// 认得这是一个「完整」的可执行包，不算「损坏」。
//
// afterPack 在 app 打包完、dmg/zip 打包前执行，参数结构见：
// https://www.electron.build/configuration/configuration#afterpack

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function verifyPackagedResources(packagedRoot, projectDir) {
	const sdkRoot = path.join(packagedRoot, "node_modules/@earendil-works/pi-coding-agent");
	const manifest = JSON.parse(fs.readFileSync(path.join(packagedRoot, "package.json"), "utf8"));
	if (fs.existsSync(path.join(packagedRoot, "extensions")) || manifest.pi?.extensions?.length) {
		throw new Error("Desktop must not bundle application extensions; load user Pi extensions instead");
	}
	const expectedSdk = manifest.dependencies?.["@earendil-works/pi-coding-agent"];
	const skillRoot = path.join(packagedRoot, "assets/skills");
	const sourceSkillRoot = path.join(projectDir, "assets/skills");
	const resourceFiles = root => !fs.existsSync(root) ? [] : fs.readdirSync(root, { recursive: true })
		.map(String).filter(reference => fs.statSync(path.join(root, reference)).isFile())
		.map(reference => reference.split(path.sep).join("/")).sort();
	const expectedResources = resourceFiles(sourceSkillRoot);
	if (!expectedResources.length) throw new Error("Source Engineering Skills resources are missing");
	const packagedResources = resourceFiles(skillRoot), expected = new Set(expectedResources), packaged = new Set(packagedResources);
	for (const reference of expectedResources) {
		if (!packaged.has(reference)) throw new Error(`Packaged Engineering Skills resource is missing: ${reference}`);
		if (!fs.statSync(path.join(skillRoot, reference)).size) throw new Error(`Packaged Engineering Skills resource is empty: ${reference}`);
	}
	for (const reference of packagedResources) {
		if (!expected.has(reference)) throw new Error(`Packaged Engineering Skills resource is unexpected: ${reference}`);
	}
	const actualSdk = JSON.parse(fs.readFileSync(path.join(sdkRoot, "package.json"), "utf8")).version;
	if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(expectedSdk ?? "") || actualSdk !== expectedSdk) {
		throw new Error(`Unexpected packaged Pi SDK version: expected ${expectedSdk}, got ${actualSdk}`);
	}
	if (!fs.readFileSync(path.join(sdkRoot, "docs/codemode.md"), "utf8").includes("generateImages")) throw new Error("Packaged codemode reference is missing");
	for (const reference of [
		"README.md", "docs/extensions.md", "examples/extensions/README.md", "examples/extensions/hello.ts",
		"dist/core/export-html/template.html", "dist/core/export-html/template.css", "dist/core/export-html/template.js",
		"dist/core/export-html/vendor/marked.min.js", "dist/core/export-html/vendor/marked-cjk-friendly.min.js", "dist/core/export-html/vendor/highlight.min.js",
	]) {
		const file = path.join(sdkRoot, reference);
		if (!fs.existsSync(file) || !fs.statSync(file).isFile() || !fs.statSync(file).size) throw new Error(`Packaged Pi reference is missing: ${reference}`);
	}
}

module.exports = async function afterPack(context) {
	const product = context.packager.appInfo.productFilename;
	const packagedRoot = context.electronPlatformName === "darwin"
		? path.join(context.appOutDir, `${product}.app`, "Contents/Resources/app")
		: path.join(context.appOutDir, "resources/app");
	verifyPackagedResources(packagedRoot, context.packager.projectDir);
	require("./bundle-python.cjs")(path.dirname(packagedRoot), context.electronPlatformName, context.arch);
	if (context.electronPlatformName !== "darwin") return;

	const appName = context.packager.appInfo.productFilename;
	const appPath = path.join(context.appOutDir, `${appName}.app`);

	if (!fs.existsSync(appPath)) {
		console.warn(`[afterPack] 没找到 ${appPath}，跳过 ad-hoc 签名`);
		return;
	}

	require("./wiki-companion.cjs")(appPath);
	console.log(`[afterPack] ad-hoc 签名 ${appPath} ...`);
	execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], {
		stdio: "inherit",
	});
	console.log("[afterPack] ad-hoc 签名完成");
};

module.exports.verifyPackagedResources = verifyPackagedResources;
