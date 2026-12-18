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

// The GUI subsystem does not attach to ConPTY when started by node-pty.
// Build a console host from the very same Electron runtime, before signing.
// This keeps the desktop launcher windowless and the CLI's PID and stdio real.
function prepareConsoleHost(directory, product) {
	const vswhere = path.join(process.env["ProgramFiles(x86)"], "Microsoft Visual Studio", "Installer", "vswhere.exe");
	const tools = execFileSync(vswhere, [
		"-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
		"-find", "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\editbin.exe", "-utf8",
	], { encoding: "utf8" }).trim().split(/\r?\n/).filter(Boolean);
	const editbin = tools.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
	if (!editbin) throw Error("Install MSVC x64 Build Tools to build the desktop console host");
	const target = path.join(directory, "pi-console.exe");
	fs.copyFileSync(path.join(directory, product + ".exe"), target);
	execFileSync(editbin, ["/NOLOGO", "/SUBSYSTEM:CONSOLE", target], { stdio: "inherit" });
}

module.exports = async function afterPack(context) {
	const product = context.packager.appInfo.productFilename;
	const packagedRoot = context.electronPlatformName === "darwin"
		? path.join(context.appOutDir, `${product}.app`, "Contents/Resources/app")
		: path.join(context.appOutDir, "resources/app");
	if (context.electronPlatformName === "win32") {
		prepareConsoleHost(context.appOutDir, product);
		// The installed app may be read-only. Patch the actual shipped files
		// before signing, independently of any test or development server.
		const { patchWindowsPtyFiles } = require(path.join(packagedRoot, "dist/server/patch-windows-pty.js"));
		patchWindowsPtyFiles(path.join(packagedRoot, "node_modules/node-pty"));
	}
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
