import { useChanges } from "../changes-context";
import { useT } from "../i18n";
import { ChangeCounts } from "./ChangeSummaryCard";

export function FileReview({ notRepo, onOpen }: { notRepo: boolean; onOpen: () => void }) {
	const t = useT(), changes = useChanges();
	const turn = changes?.turns.findLast(item => item.files.length || item.omitted);
	return <button type="button" className="tree-review" title={turn?.title} disabled={!changes}
		onClick={() => {
			onOpen();
			if (turn) changes?.show(turn.files);
			else changes?.set({ open: true, scope: notRepo ? "turn" : "work", list: true, selected: "" });
		}}>
		{t("overviewReview")}
		{turn && !turn.omitted && <ChangeCounts files={turn.files} />}
	</button>;
}
