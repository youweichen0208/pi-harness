import { useEffect, useState } from "react";
import { FiCpu, FiSettings } from "react-icons/fi";
import { useT } from "../i18n";
import type { NodeAgentState } from "../types";
import { Dropdown } from "./Dropdown";

type Model = NodeAgentState["models"][number];

/** Restricted assistants use a flat catalog and select by provider and model ID. */
export function AssistantModelPicker({ label, current, models, disabled, select, setup }: {
	label: string;
	current?: Model;
	models?: Model[];
	disabled: boolean;
	select(model: Model): void;
	setup?: () => void;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
	return <Dropdown keyboardNavigation disabled={disabled} align="left" direction="up" menuClassName="assistant-models"
		open={open} onOpenChange={setOpen} triggerTitle={label}
		trigger={<><FiCpu aria-hidden="true" /><span className="chip-model" title={current?.name}>{current?.name ?? label}</span></>}>
		<div className="dd-header">{label}</div>
		{models?.map(model => {
			const active = model.provider === current?.provider && model.id === current?.id;
			return <button key={JSON.stringify([model.provider, model.id])} type="button" className={active ? "dd-item active" : "dd-item"}
				aria-current={active} disabled={disabled} title={model.provider + " / " + model.id}
				onClick={() => { setOpen(false); select(model); }}>
				<span className="dd-model-cell">
					<span className="dd-model-name">{model.name}</span>
					<span className="dd-model-provider">{model.provider}{model.name !== model.id && " / " + model.id}</span>
				</span>
			</button>;
		})}
		{setup && <button type="button" className="dd-item assistant-model-setup" disabled={disabled}
			onClick={() => { setOpen(false); setup(); }}><FiSettings aria-hidden="true" />{t("modelSetup")}</button>}
	</Dropdown>;
}
