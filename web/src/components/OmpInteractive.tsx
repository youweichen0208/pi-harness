import { useContext, useEffect, useRef, useState } from "react";
import type { OmpInteractiveState, OmpPanel } from "../types";
import { ChatTransportContext } from "../workspace-context";
import { useT } from "../i18n";
import { askPanel } from "../omp-ask";
import { OmpPlanCard } from "./OmpPlanCard";
import { OmpAskCard } from "./OmpAskCard";
import { OmpPresetPicker } from "./OmpPresetPicker";
import { useInteraction, type OmpControlsProps } from "./OmpModePicker";

function Panel(props: OmpControlsProps & { panel: OmpPanel }) {
	if (props.panel.presets) return <OmpPresetPicker {...props} />;
	const form = askPanel(props.panel);
	return form ? <OmpAskCard {...props} form={form} revision={props.panel.revision} /> : <GenericPanel {...props} />;
}

function GenericPanel(props: OmpControlsProps & { panel: OmpPanel }) {
	const { panel } = props;
	const { act, error, busy } = useInteraction(props);
	const t = useT();
	const [edited, setEdited] = useState<Record<string, string>>({});
	const [armedRevision, setArmedRevision] = useState<number>();
	const guarded = panel.controls.some(c => c.guarded);
	useEffect(() => {
		if (!guarded) return;
		// Match OMP's approval-dialog guard. Never retry an ignored decision.
		const timer = window.setTimeout(() => setArmedRevision(panel.revision), 500);
		return () => window.clearTimeout(timer);
	}, [guarded, panel.revision]);
	const dirty = panel.controls.some(c => c.kind === "input" && edited[c.id] !== undefined && edited[c.id] !== c.value);
	const send = (id: string, value?: string) => act({ kind: "control", revision: panel.revision, id, value }, () => {
		if (value !== undefined) setEdited(previous => {
			const next = { ...previous };
			delete next[id];
			return next;
		});
	});
	return <section className="omp-native-card omp-action-card" aria-label={panel.title}>
		<header className="omp-native-head"><h3>{panel.title}</h3></header>
		{error && <p role="alert" className="omp-native-error">{error}</p>}
		{panel.text && <div className="omp-panel-text">{panel.text}</div>}
		{panel.controls.filter(c => c.kind === "input").map(c => <form className="omp-native-actions" key={c.id + c.value} onSubmit={e => {
			e.preventDefault();
			send(c.id, String(new FormData(e.currentTarget).get("value") ?? ""));
		}}>
			<input name="value" aria-label={c.label} placeholder={c.label} disabled={busy} value={edited[c.id] ?? c.value ?? ""}
				onChange={event => setEdited({ ...edited, [c.id]: event.target.value })} autoComplete="off" />
			<button type="submit" disabled={busy || edited[c.id] === undefined || edited[c.id] === c.value} className="btn">{t("ompApply")}</button>
		</form>)}
		{dirty && <div className="omp-native-hint" role="status">{t("ompUnsavedField")}</div>}
		<div className="omp-native-items">
			{panel.controls.filter(c => c.kind === "item" || c.kind === "toggle").map(c => <button type="button" disabled={busy || dirty || c.disabled}
				key={c.id} aria-pressed={c.selected} onClick={() => send(c.id)}>{c.label}</button>)}
		</div>
		<div className="omp-native-actions">{panel.controls.filter(c => c.kind === "button").map(c =>
			<button type="button" className="btn" disabled={busy || dirty && !/^(close|cancel)$/i.test(c.label) || c.disabled ||
				c.guarded && panel.revision !== armedRevision} key={c.id} onClick={() => send(c.id)}>{c.label}</button>)}</div>
	</section>;
}

export function OmpInteractive({ session, conversationId, connected }: { session: OmpInteractiveState; conversationId: string; connected: boolean }) {
	const send = useContext(ChatTransportContext);
	const props = { send, session, conversationId, connected };
	const { busy, error, act } = useInteraction(props);
	const t = useT();
	const anchor = useRef<HTMLDivElement>(null);
	const hasPanel = !!session.panel;
	useEffect(() => {
		if (hasPanel || session.review) anchor.current?.scrollIntoView({ block: "nearest" });
	}, [hasPanel, session.review?.id]);
	return <div ref={anchor} className="omp-interaction">
		{session.phase !== "ready" ? <div className="omp-native-hint" role="status">{t("ompSwitchingMode")}</div>
			: session.panel ? <Panel {...props} key={session.generation + (session.panel.form?.id ?? session.panel.title)} panel={session.panel} />
			: session.review ? <OmpPlanCard {...props} key={session.review.id} review={session.review} />
			: <div className="omp-native-hint" role="status">
				{session.modes.plan && <span>{t("planReadOnly")}</span>}
				{session.status && <span>{session.status}</span>}
				{session.canReturn && <button type="button" disabled={busy} className="btn" onClick={() => {
					if (!session.keepOpen || window.confirm(t("ompNormalExit"))) act({ kind: "return" });
				}}>{t("ompBackToNormal")}</button>}
			</div>}
		{error && <p role="alert" className="omp-native-error">{error}</p>}
	</div>;
}
