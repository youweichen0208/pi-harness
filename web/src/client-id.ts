import { desktopAPI } from "./desktop";
import { randomUuid } from "./uuid";
import { isWikiWindow, wikiWindowClient } from "./wiki-window";

const CLIENT_ID_KEY = "pi-web-client-id";
let cachedClientId: string | null = null;

/**
 * 浏览器客户端标识每标签页独立；桌面单窗口使用主进程持久化的 ID。
 *
 * 曾用 localStorage：同源所有标签页共享同一 clientId，后端把它们挂到同一个
 * ClientSession 上互为镜像——B 标签页切换对话会同步切走 A 页、甚至把 A 页
 * 正在输出的 agent 强制中断且状态持久化（issue #10）。改为 sessionStorage 后
 * 新开标签页即新客户端；刷新本页仍保留同一 id，client-state（最近项目等）不丢。
 */
export function getClientId(): string {
	if (cachedClientId) return cachedClientId;
	// Wiki 独立窗口必须是独立客户端，且不能读 sessionStorage：桌面版 preload 注入
	// 的 clientId 全 app 固定，浏览器 window.open 又会克隆 opener 的 sessionStorage
	// （issue #10）——两者都会让 Wiki 窗口镜像主窗口的 ClientSession。窗口级身份
	// 只认 URL 的 client 参数；缺失时退化为本次页面生命周期的一次性 id。
	if (isWikiWindow) {
		cachedClientId = wikiWindowClient() ?? randomUuid();
		return cachedClientId;
	}
	let id: string | null = desktopAPI?.clientId ?? null;
	try {
		// Mirror the desktop identity for existing integrations; browser tabs stay isolated.
		if (id) sessionStorage.setItem(CLIENT_ID_KEY, id);
		id = id ?? sessionStorage.getItem(CLIENT_ID_KEY);
		if (!id) {
			id = randomUuid();
			sessionStorage.setItem(CLIENT_ID_KEY, id);
		}
	} catch {
		// storage 不可用（隐私模式等）：退化为页面生命周期内的一次性 id
		id = id ?? randomUuid();
	}
	cachedClientId = id;
	return id;
}
