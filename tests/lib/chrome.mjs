import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const CANDIDATES = [
	"C:/Program Files/Google/Chrome/Application/chrome.exe",
	"C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/usr/bin/google-chrome",
	"/usr/bin/chromium-browser",
	"/usr/bin/chromium",
	chromium.executablePath(),
];

// --only-shell 不安装完整版 Chromium。未找到已安装的浏览器时保留 undefined，
// 让 Playwright 按自己的版本、平台和缓存目录选择无头程序。
export const CHROME_PATH = process.env.PI_WEB_CHROME || CANDIDATES.find((path) => existsSync(path));
