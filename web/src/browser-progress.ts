// A queued or unsuccessful action must not read as a completed change.
const browserVerbs = {
	read: ["Read page", "Reading page", "Read page"],
	find: ["Find text", "Finding text", "Searched page"],
	tabs: ["List tabs", "Listing tabs", "Listed tabs"],
	openTab: ["Open tab", "Opening tab", "Opened tab"],
	selectTab: ["Switch tab", "Switching tabs", "Switched tabs"],
	view: ["View page", "Viewing page", "Viewed page"],
	click: ["Click element", "Clicking element", "Clicked element"],
	clickAt: ["Click page", "Clicking page", "Clicked page"],
	scrollAt: ["Scroll page", "Scrolling page", "Scrolled page"],
	scroll: ["Scroll page", "Scrolling page", "Scrolled page"],
	type: ["Type text", "Typing text", "Typed text"],
	key: ["Press key", "Pressing key", "Pressed key"],
	navigate: ["Open page", "Opening page", "Opened page"],
	fill: ["Fill field", "Filling field", "Filled field"],
} as const;
const windowVerbs = {
	list: ["List windows", "Listing windows", "Listed windows"],
	view: ["View window", "Viewing window", "Viewed window"],
	click: ["Click window", "Clicking window", "Clicked window"],
	scroll: ["Scroll window", "Scrolling window", "Scrolled window"],
	type: browserVerbs.type,
} as const;

export function browserAction(name: string, action: unknown, executing: boolean, success: boolean) {
	const verbs: Record<string, readonly string[]> | undefined = name === "embedded_browser" ? browserVerbs : name === "desktop_window" ? windowVerbs : undefined;
	if (!verbs) return undefined;
	if (typeof action !== "string" || !Object.hasOwn(verbs, action)) return name === "embedded_browser" ? "Browser" : "Desktop";
	return verbs[action][success ? 2 : executing ? 1 : 0];
}

export function browserTarget(address: unknown): string {
	if (typeof address !== "string") return "";
	try {
		const url = new URL(address);
		if (url.protocol === "https:" || url.protocol === "http:") return url.hostname + url.pathname;
	} catch { /* A partial URL can arrive while tool arguments are streaming. */ }
	return "";
}
