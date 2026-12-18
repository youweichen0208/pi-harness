import { BrandWordmark } from "./BrandWordmark";
import { useLayoutEffect, useRef, useState } from "react";
import { FiBookOpen, FiCornerDownLeft, FiGithub, FiSearch, FiSend } from "react-icons/fi";
import {
	LuArrowLeft, LuArrowRight, LuCamera, LuExternalLink, LuGlobe, LuLoaderCircle, LuMaximize,
	LuMessageSquareText, LuMinimize, LuPlus, LuRotateCw, LuSlidersHorizontal, LuX,
} from "react-icons/lu";
import { VscLayoutSidebarRight } from "react-icons/vsc";
import { desktopAPI, type BrowserState } from "../desktop";
import { useT } from "../i18n";

export function BrowserPanel({ owner, close, vision, onDraft }: {
	owner: string; close: () => void; vision: boolean; onDraft: (screenshot?: File) => void;
}) {
	const t = useT();
	const viewport = useRef<HTMLDivElement>(null);
	const activeTab = useRef<HTMLDivElement>(null);
	const [state, setState] = useState<BrowserState>({ revision: 0, tabs: [] });
	const receive = (next: BrowserState) => setState(previous => next.revision > previous.revision ? next : previous);
	const [address, setAddress] = useState("");
	const [expanded, expand] = useState(false);
	const [commandFailed, setCommandFailed] = useState(false);
	const [capturing, setCapturing] = useState(false);
	const tab = state.tabs.find(tab => tab.id === state.active);
	const blank = !tab?.url || tab.url === "about:blank";
	const browser = desktopAPI!.browser!;
	async function attachPage() {
		if (!tab || blank || tab.loading || !desktopAPI?.captureBrowser || capturing) return;
		setCommandFailed(false);
		setCapturing(true);
		try {
			const bytes = await desktopAPI.captureBrowser(owner, tab.id, tab.url);
			if (!viewport.current) return;
			expand(false);
			onDraft(new File([new Uint8Array(bytes)], "Web.jpg", { type: "image/jpeg" }));
		} catch {
			setCommandFailed(true);
		} finally {
			setCapturing(false);
		}
	}
	function command(action: string, value?: unknown) {
		setCommandFailed(false);
		void browser(action, value).then(receive, () => setCommandFailed(true));
	}
	useLayoutEffect(() => {
		const unsubscribe = desktopAPI!.onBrowser!(receive);
		command("open", owner);
		let previous = "";
		const measure = () => {
			const host = viewport.current;
			if (!host) return;
			const r = host.getBoundingClientRect();
			const points = [
				[r.left + 1, r.top + 1],
				[r.right - 1, r.top + 1],
				[r.left + 1, r.bottom - 1],
				[r.right - 1, r.bottom - 1],
				[r.left + r.width / 2, r.top + r.height / 2],
			];
			const visible =
				r.width > 2 &&
				r.height > 2 &&
				points.every(([x, y]) => host.contains(document.elementFromPoint(x, y))) &&
				!document.querySelector('[role="dialog"]:not([hidden]),dialog[open],.modal-backdrop');
			const bounds = visible
				? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
				: null;
			const key = JSON.stringify(bounds);
			if (key !== previous) {
				previous = key;
				void browser("bounds", bounds).catch(() => {});
			}
		};
		measure();
		const observer = new ResizeObserver(measure);
		if (viewport.current) observer.observe(viewport.current);
		const timer = window.setInterval(measure, 120);
		const resume = () => {
			if (!document.hidden) {
				command("open", owner);
				previous = "";
				measure();
			}
		};
		document.addEventListener("visibilitychange", resume);
		window.addEventListener("focus", resume);
		const unsubscribeWindow = desktopAPI?.onWindowState(state => { if (state.visible) resume(); });
		return () => {
			unsubscribe();
			unsubscribeWindow?.();
			observer.disconnect();
			clearInterval(timer);
			document.removeEventListener("visibilitychange", resume);
			window.removeEventListener("focus", resume);
			void browser("hide").catch(() => {});
		};
	}, [browser, owner]);
	useLayoutEffect(() => {
		setAddress(blank ? "" : tab.url);
	}, [tab?.id, tab?.url, blank]);
	useLayoutEffect(() => {
		const selected = activeTab.current;
		if (!selected?.parentElement) return;
		const reveal = () => selected.scrollIntoView({ block: "nearest", inline: "nearest" });
		reveal();
		const observer = new ResizeObserver(reveal);
		observer.observe(selected.parentElement);
		observer.observe(selected);
		return () => observer.disconnect();
	}, [tab?.id, state.tabs.length]);
	function navigate(input: string) {
		const raw = input.trim();
		if (!raw) return;
		command(
			"go",
			/^https?:\/\//i.test(raw)
				? raw
				: /^(localhost|[^\s/]+\.[^\s/]+)([:/]|$)/i.test(raw)
					? "https://" + raw
					: "https://www.google.com/search?q=" + encodeURIComponent(raw),
		);
	}
	return (
		<aside className={"embedded-browser" + (expanded ? " expanded" : "")} aria-label={t("embeddedBrowser")}>
			<div className="embedded-controls">
				<div className="embedded-toolbar embedded-tabbar">
					<div className="embedded-tabs" onWheel={event => {
						if (!event.deltaX && !event.shiftKey && !event.ctrlKey) event.currentTarget.scrollLeft += event.deltaY;
					}}>
						{state.tabs.map(item => {
							const selected = item.id === state.active;
							const title = item.title || t("browserTab");
							return <div className={selected ? "selected" : ""} key={item.id} ref={selected ? activeTab : null}>
								<button className="browser-tab" title={title} aria-pressed={selected} aria-busy={!!item.loading} onClick={() => command("select", item.id)}>
									{item.loading ? <LuLoaderCircle aria-hidden="true" /> : item.favicon && !item.failure
										? <img src={item.favicon} alt="" draggable={false} />
										: <LuGlobe aria-hidden="true" />}
									<span>{title}</span>
								</button>
								<button className="browser-tab-close" title={t("close")} aria-label={t("close") + " " + title} onClick={() => command("close", item.id)}>
									<LuX aria-hidden="true" />
								</button>
							</div>;
						})}
					</div>
					<button className="browser-new-tab" title={t("browserTab")} aria-label={t("browserTab")} onClick={() => command("add")}>
						<LuPlus aria-hidden="true" />
					</button>
					<button title={t("browserExpand")} aria-label={t("browserExpand")} aria-pressed={expanded} onClick={() => expand(!expanded)}>
						{expanded ? <LuMinimize aria-hidden="true" /> : <LuMaximize aria-hidden="true" />}
					</button>
					<button title={t("browserHide")} aria-label={t("browserHide")} onClick={close}>
						<VscLayoutSidebarRight stroke="none" aria-hidden="true" />
					</button>
				</div>
				<form
					className="embedded-toolbar embedded-navigation"
					onSubmit={e => {
						e.preventDefault();
						navigate(address);
					}}
				>
					<button type="button" title={t("browserBack")} aria-label={t("browserBack")} disabled={!tab?.back} onClick={() => command("back")}>
						<LuArrowLeft aria-hidden="true" />
					</button>
					<button type="button" title={t("browserForward")} aria-label={t("browserForward")} disabled={!tab?.forward} onClick={() => command("forward")}>
						<LuArrowRight aria-hidden="true" />
					</button>
					<button type="button" title={t("browserReload")} aria-label={t("browserReload")} disabled={blank} onClick={() => command("reload")}>
						<LuRotateCw aria-hidden="true" />
					</button>
					<label className="browser-address">
						{blank ? <FiSearch aria-hidden="true" /> : <LuSlidersHorizontal aria-hidden="true" />}
						<input
							aria-label={t("browserAddress")}
							placeholder={t("browserAddress")}
							value={address}
							spellCheck={false}
							autoComplete="off"
							onFocus={e => e.target.select()}
							onChange={e => setAddress(e.target.value)}
							onKeyDown={event => {
								if (event.key === "Escape") {
									event.stopPropagation();
									setAddress(blank ? "" : tab.url);
									event.currentTarget.blur();
								}
							}}
						/>
					</label>
					{/* The confirmation covers this toolbar. Keep the controls mounted so
					    its height (and the snapshot's viewport) cannot change on approval. */}
					{!blank && !tab?.failure && <>
						<button type="button" className="browser-ask" disabled={tab?.loading} title={t(tab?.loading ? "loading" : "browserAskHint")} aria-label={t("browserAsk")}
							onClick={() => { expand(false); onDraft(); }}>
							<LuMessageSquareText aria-hidden="true" />
						</button>
						{vision && desktopAPI?.captureBrowser &&
							<button type="button" className="browser-capture" title={t("browserAttach")} aria-label={t("browserAttach")}
								disabled={capturing || tab?.loading} onClick={attachPage}><LuCamera aria-hidden="true" /></button>}
						{/^https?:\/\//i.test(tab.url) && <a className="browser-external" href={tab.url} target="_blank" rel="noopener noreferrer"
							title={t("browserOpenExternal")} aria-label={t("browserOpenExternal")}><LuExternalLink aria-hidden="true" /></a>}
					</>}
				</form>
				{state.confirmation && <div className="browser-confirmation" role="group" aria-label={t("browserConfirmAction")}>
					<div className="browser-confirmation-text">
						<strong>{t("browserConfirmAction")}</strong>
						<span>{state.confirmation.site} · {state.confirmation.target}</span>
						{state.confirmation.purpose && <span>{state.confirmation.purpose}</span>}
					</div>
					<div className="browser-confirmation-actions">{[false, true].map(accept => <button key={String(accept)} onClick={() =>
						command("answer", { id: state.confirmation!.id, accept })}>{t(accept ? "confirm" : "cancel")}</button>)}</div>
				</div>}
			</div>
			<div className="embedded-page">
				{commandFailed && <div className="browser-load-error" role="alert">{t("browserCommandFailed")}</div>}
				{tab?.failure && <div className="browser-load-error" role="alert">
					<span>{t(tab.failure.code === "UNSUPPORTED_URL" ? "browserAddressBlocked" : "browserLoadFailed")} {tab.failure.url} ({tab.failure.code})</span>
					{tab.failure.canRetry && <button onClick={() => command("retry", tab.id)}>{t("retry")}</button>}
				</div>}
				<div ref={viewport} className="embedded-viewport">
					{blank && (
						<section className="browser-start" key={tab?.id}>
							<h2 aria-label="pi-harness"><BrandWordmark /></h2>
							<p className="browser-start-hint">{t("browserStartHint")}</p>
							<form className="browser-start-search" role="search" onSubmit={event => {
								event.preventDefault();
								navigate(String(new FormData(event.currentTarget).get("query") ?? ""));
							}}>
								<FiSearch aria-hidden="true" />
								<input name="query" aria-label={t("browserStartQuery")} placeholder={t("browserStartQuery")} autoComplete="off" spellCheck={false} />
								<button type="submit" aria-label={t("browserGo")} title={t("browserGo")}><FiCornerDownLeft aria-hidden="true" /></button>
							</form>
							<div className="browser-shortcuts" role="group" aria-label={t("browserApps")}>
								{[
									{ name: t("browserFeishu"), url: "https://www.feishu.cn", Icon: FiSend },
									{ name: "GitHub", url: "https://github.com", Icon: FiGithub },
									{ name: "Notion", url: "https://www.notion.so", Icon: FiBookOpen },
								].map(({ name, url, Icon }) => (
									<button key={url} onClick={() => navigate(url)}>
										<span><Icon aria-hidden="true" /></span>{name}
									</button>
								))}
							</div>
						</section>
					)}
				</div>
			</div>
		</aside>
	);
}
