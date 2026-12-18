import { useContext, useEffect, useRef } from "react";
import type { PiInteractiveState } from "../types";
import { ChatTransportContext } from "../workspace-context";
import { useT } from "../i18n";
import { askPanel } from "../pi-ask";
import { PiPlanCard } from "./PiPlanCard";
import { PiAskCard } from "./PiAskCard";

export function PiInteractive({ session, conversationId, connected }: { session: PiInteractiveState; conversationId: string; connected: boolean }) {
	const send = useContext(ChatTransportContext);
	const props = { send, session, conversationId, connected };
	const t = useT();
	const anchor = useRef<HTMLDivElement>(null);
	const hasPanel = !!session.panel;
	useEffect(() => {
		if (hasPanel || session.review) anchor.current?.scrollIntoView({ block: "nearest" });
	}, [hasPanel, session.review?.id]);
	return <div ref={anchor} className="pi-interaction">
		{session.phase !== "ready" ? <div className="pi-native-hint" role="status">{t("piSwitchingMode")}</div>
			: session.panel ? <PiAskCard {...props} key={session.generation + session.panel.form.id} form={askPanel(session.panel.form)} revision={session.panel.revision} />
			: session.review ? <PiPlanCard {...props} key={session.review.id} review={session.review} />
			: <div className="pi-native-hint" role="status">
				{session.modes.plan && <span>{t("planReadOnly")}</span>}
			</div>}
	</div>;
}
