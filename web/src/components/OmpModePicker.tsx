import { useEffect, useRef, useState } from "react";
import { FiCheckCircle, FiClipboard, FiMessageCircle, FiRepeat, FiTarget, FiUsers } from "react-icons/fi";
import type { ClientMessage, OmpInteraction, OmpInteractiveState, OmpMode, ServerMessage } from "../types";
import { openActivity } from "../activity-links";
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

const icons = { normal: FiMessageCircle, plan: FiClipboard, precise: FiCheckCircle, vibe: FiUsers, goal: FiTarget, loop: FiRepeat };
const labels = { normal: "Normal", plan: "Plan", precise: "Precise", vibe: "Vibe", goal: "Goal", loop: "Loop" };
export function OmpModePicker(props: OmpControlsProps & { goal: boolean; streaming: boolean; notify: (level: "error", text: string) => void }) {
	const [open, setOpen] = useState(false);
	const { act, busy, error } = useInteraction(props);
	const { session, conversationId, goal, streaming, notify } = props;
	const t = useT();
	const current = (["plan", "precise", "vibe", "goal", "loop"] as OmpMode[]).find(mode => session?.modes[mode]) ?? (goal ? "goal" : "normal");
	const name = current === "normal" && session ? "OMP" : labels[current];
	const blocked = !!session?.review || !!session?.panel || streaming;
	const select = (mode: keyof typeof labels) => {
		setOpen(false);
		if (mode === "goal") { openActivity(conversationId, "goal"); return; }
		if (mode === "normal") {
			if (current === "goal") {
				if (window.confirm(t("ompEndGoal"))) props.send({ type: "omp_goal", conversationId, op: "drop" });
			} else if (current !== "normal") {
				if (current === "plan" && !window.confirm(t("ompLeavePlan"))) return;
				act({ kind: "mode", mode: current, action: "exit" });
			} else if (session?.canReturn && (!session.keepOpen || window.confirm(t("ompNormalExit")))) act({ kind: "return" });
		} else if (mode !== current) act({ kind: "mode", mode, action: "enter" });
	};
	useEffect(() => { if (error) notify("error", error); }, [error, notify]);
	return <div className="omp-mode-picker">
		<Dropdown direction="up" keyboardNavigation open={open} onOpenChange={setOpen}
			disabled={busy} triggerTitle={t("ompMode")} triggerClassName={current !== "normal" ? "omp-mode-selected" : ""}
			trigger={<span>{session?.phase === "opening" || session?.phase === "returning" ? t("ompSwitchingMode") : name}</span>}>
			{(Object.keys(icons) as (keyof typeof icons)[]).map(mode => {
				const Icon = icons[mode];
				const selected = current === mode && !(mode === "normal" && session);
				const disabled = mode === "normal" ? !selected && (blocked || current === "normal" && !session?.canReturn)
					: !selected && (blocked || current !== "normal");
				return <DropdownItem key={mode} active={selected} disabled={disabled}
					title={disabled ? t("ompFinishMode") : t(`ompModeHint_${mode}`)} onClick={() => select(mode)}>
					<Icon aria-hidden="true" />{labels[mode]}
				</DropdownItem>;
			})}
		</Dropdown>
	</div>;
}
