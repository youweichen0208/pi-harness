import { useEffect, useState } from "react";
import { FiSearch } from "react-icons/fi";
import { useT } from "../i18n";
import { withToken } from "../auth-token";
import type { searchMatches } from "../tool-search-presentation";

function SearchMatch({ name, description, outputUrl }: { name: string; description: string; outputUrl?: string }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [schema, setSchema] = useState<string>();
	const [missing, setMissing] = useState(false);
	useEffect(() => {
		if (!open || !outputUrl) return;
		const controller = new AbortController();
		const url = new URL(outputUrl, location.origin);
		if (url.origin !== location.origin || url.pathname !== "/api/tool-output") { setMissing(true); return; }
		url.pathname = "/api/tool-search-schema";
		url.searchParams.set("name", name);
		setMissing(false);
		setSchema(undefined);
		void fetch(withToken(url.pathname + url.search), { signal: controller.signal }).then(async response => {
			if (!response.ok) throw Error();
			const data = await response.json();
			if (!controller.signal.aborted) setSchema(JSON.stringify(data, null, 2));
		}).catch(() => { if (!controller.signal.aborted) setMissing(true); });
		return () => controller.abort();
	}, [open, name, outputUrl]);
	return <li><code>{name}</code>{description && <p>{description}</p>}
		{outputUrl && <details onToggle={e => setOpen(e.currentTarget.open)}><summary>{t("searchToolSchema")}</summary>
			{schema ? <pre>{schema}</pre> : <small>{t(missing ? "searchSchemaMissing" : "loading")}</small>}
		</details>}
	</li>;
}

export function ToolSearchResults({ matches, outputUrl, raw }: { matches: NonNullable<ReturnType<typeof searchMatches>>; outputUrl?: string; raw: string }) {
	const t = useT();
	const [all, setAll] = useState(false);
	if (!matches.length) return <div className="search-no-hits"><FiSearch aria-hidden="true" /><div><strong>{raw.trim()}</strong><p>{t("searchNoHitsHint")}</p></div></div>;
	return <div className="search-tool-results"><ul>{(all ? matches : matches.slice(0, 5)).map(match => <SearchMatch key={match.name} {...match} outputUrl={outputUrl} />)}</ul>
		{matches.length > 5 && <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>{t(all ? "collapseCode" : "searchMoreHits", { n: matches.length - 5 })}</button>}
	</div>;
}
