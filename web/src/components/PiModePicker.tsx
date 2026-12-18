import { useEffect, useRef, useState } from "react";
import { FiClipboard, FiMessageCircle } from "react-icons/fi";
import type { ClientMessage, PiInteraction, PiInteractiveState, ServerMessage } from "../types";
import { useT } from "../i18n";
import { randomUuid } from "../uuid";
import { Dropdown, DropdownItem } from "./Dropdown";

export interface PiControlsProps {
	conversationId: string;
	session?: PiInteractiveState;
	connected: boolean;
	send: (message: ClientMessage) => boolean;
}

type Result = Extract<ServerMessage, { type: "pi_interaction_result" }>;

/** Approvals are never queued across connections. A reconnect restores the
 * server snapshot, and a new decision always needs a new user action. */
export function useInteraction({ conversationId, session, connected, send }: PiControlsProps) {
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
			if (!result.ok) setError(result.error ?? t("piActionFailed"));
			else request.done?.();
		};
		window.addEventListener("pi_interaction_result", receive);
		return () => {
			window.removeEventListener("pi_interaction_result", receive);
			window.clearTimeout(pending.current?.timer);
			pending.current = undefined;
		};
	}, [conversationId, connected, t]);
	const act = (action: PiInteraction, done?: () => void) => {
		if (pending.current || !connected) return;
		const requestId = randomUuid();
		setError("");
		if (!send({ type: "pi_interaction", requestId, conversationId, generation: session?.generation, action })) {
			setError(t("piActionFailed"));
			return;
		}
		setBusy(true);
		pending.current = { requestId, done, timer: window.setTimeout(() => {
			pending.current = undefined;
			setBusy(false); setError(t("piActionUnknown"));
		}, 30000) };
	};
	return { act, error, busy: busy || !connected || !!session && session.phase !== "ready" };
}

const icons = { normal: FiMessageCircle, plan: FiClipboard };
const labels = { normal: "Normal", plan: "Plan" };
export function PiModePicker(props: PiControlsProps & { streaming: boolean; notify: (level: "error", text: string) => void }) {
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
		if (mode === "normal" && !window.confirm(t("piLeavePlan"))) return;
		act({ kind: "mode", mode: "plan", action: mode === "plan" ? "enter" : "exit" });
	};
	useEffect(() => { if (error) notify("error", error); }, [error, notify]);
	return <div className="pi-mode-picker">
		<Dropdown direction="up" keyboardNavigation open={open} onOpenChange={setOpen}
			disabled={busy} triggerTitle={t("piMode")} triggerClassName={current !== "normal" ? "pi-mode-selected" : ""}
			trigger={<span>{session?.phase === "opening" || session?.phase === "returning" ? t("piSwitchingMode") : name}</span>}>
			{(Object.keys(icons) as (keyof typeof icons)[]).map(mode => {
				const Icon = icons[mode];
				const selected = current === mode;
				const disabled = !selected && blocked;
				return <DropdownItem key={mode} active={selected} disabled={disabled}
					title={disabled ? t("piFinishMode") : t(`piModeHint_${mode}`)} onClick={() => select(mode)}>
					<Icon aria-hidden="true" />{labels[mode]}
				</DropdownItem>;
			})}
		</Dropdown>
	</div>;
}
