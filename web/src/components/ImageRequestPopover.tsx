import { useEffect, useRef, useState } from "react";
import { FiImage, FiX } from "react-icons/fi";
import { useI18n, useT } from "../i18n";
import { randomUuid } from "../uuid";
import { imageModelKey, imageRequestText } from "../image-request";
import type { ClientMessage, ImageModelsResult } from "../types";

export function ImageRequestPopover({ conversationId, sessionId, ready, send, onApply, onSettings, onCodemodeSettings }: { conversationId: string; sessionId?: string; ready: boolean; send: (message: ClientMessage) => boolean; onApply: (text: string) => void; onSettings: () => void; onCodemodeSettings: () => void }) {
	const t = useT(), { locale } = useI18n();
	const [attempt, setAttempt] = useState(0);
	const [open, setOpen] = useState(false), [description, setDescription] = useState("");
	const [ratio, setRatio] = useState(""), [size, setSize] = useState(""), [selected, setSelected] = useState("");
	const [result, setResult] = useState<ImageModelsResult | null>(null);
	const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), input = useRef<HTMLTextAreaElement>(null);
	const request = useRef<string>();
	const close = () => { request.current = undefined; setOpen(false); trigger.current?.focus(); };
	useEffect(() => { request.current = undefined; setOpen(false); }, [conversationId, sessionId]);
	useEffect(() => {
		if (!open) return;
		input.current?.focus();
	}, [open]);
	useEffect(() => {
		if (!open) return;
		const refresh = () => {
			setResult(null); request.current = undefined;
			if (!ready) return;
			const reqId = randomUuid(); request.current = reqId;
			if (!send({ type: "get_image_models", reqId, conversationId })) request.current = undefined;
		};
		const receive = (event: Event) => {
			const value = (event as CustomEvent<ImageModelsResult>).detail;
			if (value.reqId !== request.current || value.conversationId !== conversationId) return;
			setResult(value); setSelected(previous => value.models.some(model => imageModelKey(model) === previous) ? previous : value.models.length === 1 ? imageModelKey(value.models[0]) : "");
		};
		window.addEventListener("pi-image-models", receive);
		window.addEventListener("pi-image-catalog-changed", refresh);
		refresh();
		return () => { request.current = undefined; window.removeEventListener("pi-image-models", receive); window.removeEventListener("pi-image-catalog-changed", refresh); };
	}, [open, ready, conversationId, send, attempt]);
	useEffect(() => {
		if (!open) return;
		const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(); };
		document.addEventListener("pointerdown", outside);
		return () => document.removeEventListener("pointerdown", outside);
	}, [open]);
	const model = result?.models.find(m => imageModelKey(m) === selected);
	const status = !ready ? t("imageRequestOffline") : !result ? t("loading") : result.error ? `${t("imageRequestFailed")}: ${result.error}` : !result.codemode ? t("imageRequestCodemode") : !result.models.length ? t("imageRequestEmpty") : "";
	return <div className="image-request-anchor" ref={root}>
		<button type="button" ref={trigger} className="btn composer-attach" aria-label={t("imageRequestTitle")} title={t("imageRequestTitle")} aria-expanded={open} onClick={() => { if (open) close(); else { setDescription(""); setRatio(""); setSize(""); setSelected(""); setOpen(true); } }}><FiImage /></button>
		{open && <section className="image-request-popover" role="dialog" aria-label={t("imageRequestTitle")} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
			<header><strong>{t("imageRequestTitle")}</strong><button type="button" className="btn" aria-label={t("close")} onClick={close}><FiX /></button></header>
			<label>{t("imageRequestDescription")}<textarea ref={input} value={description} onChange={event => setDescription(event.target.value)} rows={3} /></label>
			<label>{t("imageRequestModel")}<select value={selected} disabled={!!status} onChange={event => setSelected(event.target.value)}><option value="">{t("imageRequestChoose")}</option>{result?.models.map(m => <option key={imageModelKey(m)} value={imageModelKey(m)}>{m.name} · {m.provider}/{m.id}</option>)}</select></label>
			<fieldset><legend>{t("imageRequestRatio")}</legend><div className="image-request-options">{["", "1:1", "16:9", "9:16", "4:3", "3:4"].map(value => { const [w, h] = (value || "1:1").split(":").map(Number); const width = 20 * w / Math.max(w, h), height = 20 * h / Math.max(w, h); return <button key={value} type="button" aria-pressed={ratio === value} onClick={() => setRatio(value)}>{value && <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><rect x={(24 - width) / 2} y={(24 - height) / 2} width={width} height={height} /></svg>}{value || t("imageRequestDefault")}</button>; })}</div></fieldset>
			<fieldset><legend>{t("imageRequestSize")}</legend><div className="image-request-options">{["", "1K", "2K", "4K"].map(value => <button type="button" key={value} aria-pressed={size === value} onClick={() => setSize(value)}>{value || t("imageRequestDefault")}</button>)}</div></fieldset>
			<p>{t("imageRequestHint")}</p>
			{status && <p role="status">{status}</p>}
			{result?.error && <button type="button" className="btn" onClick={() => setAttempt(value => value + 1)}>{t("retry")}</button>}
			<footer><button type="button" className="btn" onClick={() => { close(); if (result && !result.codemode) onCodemodeSettings(); else onSettings(); }}>{result && !result.codemode ? "Codemode" : t("imageRequestSettings")}</button><button type="button" className="btn primary" disabled={!!status || !model || !description.trim()} onClick={() => { if (!model) return; const text = imageRequestText(description, model, ratio, size, locale === "en"); close(); onApply(text); }}>{t("imageRequestApply")}</button></footer>
		</section>}
	</div>;
}
