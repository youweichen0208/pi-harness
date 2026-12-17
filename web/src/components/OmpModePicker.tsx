import { useEffect, useRef, useState } from "react";
import { FiClipboard, FiMessageCircle } from "react-icons/fi";
import type { ClientMessage, OmpInteraction, OmpInteractiveState, ServerMessage } from "../types";
import { useT } from "../i18n";
import { randomUuid } from "../uuid";
import { Dropdown, DropdownItem } from "./Dropdown";

export interface OmpControlsProps {
	conversationId: string;
	session?: OmpInteractiveState;
	connected: boolean;
	send: (message: ClientMessage) => boolean;
}

type Result = Extract<ServerMessage, { type: "omp_interaction_result" }>;

/** Approvals are never queued across connections. A reconnect restores the
 * server snapshot, and a new decision always needs a new user action. */
export function useInteraction({ conversationId, session, connected, send }: OmpControlsProps) {
	const t = useT();
	const pending = useRef<{ requestId: string; done?: () => void; timer: number }>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	useEffect(() => {
		setBusy(false); setError("");
		const receive = (event: Event) => {
			const result = (event as CustomEvent<Result>).detail;
			const request = pending.current;
			if (!request || result.requestId !== request.requestId || result.conversationId !== conversationId) return;
			window.clearTimeout(request.timer);
			pending.current = undefined;
			setBusy(false);
			if (!result.ok) setError(result.error ?? t("ompActionFailed"));
			else request.done?.();
		};
		window.addEventListener("omp_interaction_result", receive);
		return () => {
			window.removeEventListener("omp_interaction_result", receive);
			window.clearTimeout(pending.current?.timer);
			pending.current = undefined;
		};
	}, [conversationId, connected, t]);
	const act = (action: OmpInteraction, done?: () => void) => {
		if (pending.current || !connected) return;
		const requestId = randomUuid();
		setError("");
		if (!send({ type: "omp_interaction", requestId, conversationId, generation: session?.generation, action })) {
			setError(t("ompActionFailed"));
			return;
		}
		setBusy(true);
		pending.current = { requestId, done, timer: window.setTimeout(() => {
			pending.current = undefined;
			setBusy(false); setError(t("ompActionUnknown"));
		}, 30000) };
	};
	return { act, error, busy: busy || !connected || !!session && session.phase !== "ready" };
}

const icons = { normal: FiMessageCircle, plan: FiClipboard };
const labels = { normal: "Normal", plan: "Plan" };
export function OmpModePicker(props: OmpControlsProps & { goal: boolean; streaming: boolean; notify: (level: "error", text: string) => void }) {
	const [open, setOpen] = useState(false);
	const { act, busy, error } = useInteraction(props);
	const { session, streaming, notify } = props;
	const t = useT();
	const current = session?.modes.plan ? "plan" : "normal";
	const name = labels[current];
	const blocked = !!session?.review || !!session?.panel || streaming;
	const select = (mode: keyof typeof labels) => {
		setOpen(false);
		if (mode === current || blocked) return;
		if (mode === "normal" && !window.confirm(t("ompLeavePlan"))) return;
		act({ kind: "mode", mode: "plan", action: mode === "plan" ? "enter" : "exit" });
	};
	useEffect(() => { if (error) notify("error", error); }, [error, notify]);
	return <div className="omp-mode-picker">
		<Dropdown direction="up" keyboardNavigation open={open} onOpenChange={setOpen}
			disabled={busy} triggerTitle={t("ompMode")} triggerClassName={current !== "normal" ? "omp-mode-selected" : ""}
			trigger={<span>{session?.phase === "opening" || session?.phase === "returning" ? t("ompSwitchingMode") : name}</span>}>
			{(Object.keys(icons) as (keyof typeof icons)[]).map(mode => {
				const Icon = icons[mode];
				const selected = current === mode;
				const disabled = !selected && blocked;
				return <DropdownItem key={mode} active={selected} disabled={disabled}
					title={disabled ? t("ompFinishMode") : t(`ompModeHint_${mode}`)} onClick={() => select(mode)}>
					<Icon aria-hidden="true" />{labels[mode]}
				</DropdownItem>;
			})}
		</Dropdown>
	</div>;
}
