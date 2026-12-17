import { useState, type ReactNode } from "react";
import { FiEdit3, FiMessageCircle, FiPlus, FiTerminal, FiUpload } from "react-icons/fi";
import { Dropdown, DropdownItem } from "./Dropdown";
import { useT } from "../i18n";

export function OmpComposerTools({ ready, onUpload, onAssociate, renderDraftBar, toolbar, onModeChange }: {
	ready: boolean;
	toolbar(add: ReactNode): ReactNode;
	onModeChange(): void;
	onUpload(): void;
	onAssociate?: () => void;
	renderDraftBar?: () => ReactNode;
}) {
	const t = useT();
	const [menu, setMenu] = useState(false);
	const choose = (action: () => void) => () => { setMenu(false); action(); };
	return <>
		{renderDraftBar?.()}
		{toolbar(<div className="composer-tools-menu">
			<Dropdown direction="up" align="left" keyboardNavigation open={menu} onOpenChange={setMenu}
				triggerClassName="composer-tools-trigger" triggerTitle={t("composerTools")} trigger={<FiPlus aria-label={t("composerTools")} />}>
				<DropdownItem disabled={!ready} onClick={choose(onUpload)}><FiUpload aria-hidden="true" />{t("remoteUploadFile")}</DropdownItem>
				<DropdownItem onClick={choose(onModeChange)}>{renderDraftBar ? <FiMessageCircle aria-hidden="true" /> : <FiEdit3 aria-hidden="true" />}{t(renderDraftBar ? "composerModeChat" : "composerModeDraft")}</DropdownItem>
				{onAssociate && <DropdownItem onClick={choose(onAssociate)}><FiTerminal aria-hidden="true" />{t("remoteNodeAssociate")}…</DropdownItem>}
			</Dropdown>
		</div>)}
	</>;
}
