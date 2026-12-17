import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FiAlertCircle, FiArrowRight, FiCornerDownLeft, FiRefreshCw, FiSearch } from "react-icons/fi";
import { LuPuzzle, LuSparkles } from "react-icons/lu";
import { useI18n } from "../i18n";
import type { SlashCommandInfo, UiPluginInfo } from "../types";

export type ResourceKind = "plugins" | "skills";

interface ResourceMenuProps {
	kind: ResourceKind;
	plugins: UiPluginInfo[];
	commands?: SlashCommandInfo[];
	onPlugin: (id: string) => void;
	pluginsEpoch: number;
	onReload?: () => boolean;
	onSkill: (command: string) => void;
	actions: ReactNode;
}

export function ResourceMenu({ kind, plugins, commands, onPlugin, pluginsEpoch, onReload, onSkill, actions }: ResourceMenuProps) {
	const { t, locale } = useI18n();
	const menu = useRef<HTMLElement>(null);
	const [query, setQuery] = useState("");
	const [reloadFrom, setReloadFrom] = useState<number>();
	const reloading = reloadFrom === pluginsEpoch;
	useEffect(() => {
		if (reloadFrom === undefined) return;
		// A stalled connection must not leave Reload unusable.
		const timer = window.setTimeout(() => setReloadFrom(undefined), reloading ? 10000 : 2200);
		return () => window.clearTimeout(timer);
	}, [reloadFrom, reloading]);
	const skills = kind === "skills";
	const label = skills ? "Skills" : t("navPlugins");
	const loading = skills && !commands;
	const items = useMemo(() => skills && commands ? commands.filter(c => c.source === "skill" && !c.canonical)
		.map(c => ({ name: c.name.replace(/^skill:/, ""), command: c.name, description: locale === "en" ? c.descriptionEn ?? c.description : c.description }))
		.sort((a, b) => a.name.localeCompare(b.name, locale)) : [], [commands, locale, skills]);
	const term = query.trim().toLowerCase();
	const results = term ? items.filter(item => [item.command, item.description].some(value => value?.toLowerCase().includes(term))) : items;
	const matches = term ? plugins.filter(plugin => [plugin.id, plugin.name, plugin.description].some(value => value?.toLowerCase().includes(term))) : plugins;
	const count = skills ? results.length : matches.length;
	const searchable = (skills ? items : plugins).length > 0;
	const Icon = skills ? LuSparkles : LuPuzzle;
	const firstPlugin = matches.find(plugin => !plugin.error);
	const filter = t(skills ? "searchSkills" : "searchPlugins");

	// Restore keyboard navigation when a late catalog replaces the loading
	// state. A refresh must never pull focus away from the conversation.
	const focused = useRef<HTMLElement | null>(null);
	useEffect(() => {
		const panel = menu.current!;
		const removed = focused.current && !focused.current.isConnected && document.activeElement === document.body;
		if (focused.current && document.activeElement !== panel && !removed) return;
		(panel.querySelector<HTMLElement>("input, .resource-list button:enabled, .resource-footer button:enabled") ?? panel).focus({ preventScroll: true });
	}, [items, plugins]);

	return <section ref={menu} className="resource-menu" data-resource={kind} aria-label={label} tabIndex={-1}
		onFocusCapture={event => { focused.current = event.target; }}
		onKeyDown={event => {
			if (event.nativeEvent.isComposing) return;
			const input = event.currentTarget.querySelector("input");
			const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".resource-list button:enabled, .resource-footer button:enabled"));
			// Enter in search never activates the reload command or an unavailable plugin.
			if (event.key === "Enter" && event.target === input) {
				event.preventDefault();
				event.currentTarget.querySelector<HTMLButtonElement>(".resource-list button:enabled")?.click();
				return;
			}
			if (event.target !== input && (event.key === "Home" || event.key === "End")) {
				event.preventDefault();
				rows.at(event.key === "Home" ? 0 : -1)?.focus();
				return;
			}
			if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
			event.preventDefault();
			const index = rows.findIndex(row => row === event.target);
			if (event.key === "ArrowUp" && index === 0 && input) input.focus();
			else if (rows.length) rows[index < 0 ? (event.key === "ArrowDown" ? 0 : rows.length - 1)
				: (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length].focus();
		}}>
		<div className="resource-heading">
			<Icon aria-hidden="true" />{label}{!loading && <span aria-live="polite">{count}</span>}
			{actions}
		</div>
		{searchable && <label className="resource-search">
			<FiSearch aria-hidden="true" />
			<input type="search" autoComplete="off" placeholder={filter} aria-label={filter}
				value={query} onChange={event => setQuery(event.target.value)} />
		</label>}
		<div className="resource-list">
			{skills ? results.map((item, index) =>
				<button type="button" key={item.command} data-command={item.command} className="resource-row"
					data-first={index === 0 || undefined}
					aria-label={t("insertSkill", { name: item.name })} title={item.description || "/" + item.command}
					onClick={() => onSkill(item.command)}>
					<span className="resource-icon" aria-hidden="true">/</span>
					<span><strong>{item.name}</strong><small>{item.description || "/" + item.command}</small></span>
					<FiCornerDownLeft className="resource-select" aria-hidden="true" />
				</button>
			) : matches.map(plugin =>
				<button type="button" key={plugin.id} data-plugin-id={plugin.id} className="resource-row"
					data-first={plugin === firstPlugin || undefined}
					aria-label={plugin.name}
					disabled={!!plugin.error} title={plugin.error || plugin.description || plugin.name}
					onClick={() => onPlugin(plugin.id)}>
					<span className="resource-icon" aria-hidden="true">{plugin.error ? <FiAlertCircle /> : plugin.icon || <LuPuzzle />}</span>
					<span><strong>{plugin.name}</strong><small>{plugin.error || plugin.description || plugin.id}</small></span>
					{!plugin.error && <FiArrowRight className="resource-select" aria-hidden="true" />}
				</button>
			)}
			{loading ? <p role="status">{t("loading")}</p> : !count && <div className="resource-empty" role="status">
				{searchable ? <FiSearch aria-hidden="true" /> : <Icon aria-hidden="true" />}
				<p>{t(skills ? searchable ? "noMatchingSkills" : "noLoadedSkills" : searchable ? "noMatchingPlugins" : "noEnabledPlugins")}</p>
				<small>{t(searchable ? "resourceNoMatchHelp" : skills ? "skillEmptyHelp" : "pluginEmptyHelp")}</small>
			</div>}
		</div>
		{(!skills || count > 0) && <div className="resource-footer">
			{!skills && <button type="button" disabled={!onReload} aria-disabled={reloading} aria-live="polite"
				onClick={() => { if (!reloading && onReload?.()) setReloadFrom(pluginsEpoch); }}>
				<FiRefreshCw aria-hidden="true" />{t(reloading ? "loading" : reloadFrom !== undefined ? "reloadDone" : "reloadUiPlugins")}
			</button>}
			{(skills || firstPlugin) && <div className="resource-shortcuts" aria-hidden="true">
				<kbd>↑</kbd><kbd>↓</kbd>{skills && t("resourceMove")}
				<kbd>↵</kbd>{t(skills ? "resourceInsert" : "resourceOpen")}
			</div>}
		</div>}
	</section>;
}
