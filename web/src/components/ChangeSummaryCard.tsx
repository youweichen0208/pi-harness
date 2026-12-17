import { FiChevronDown, FiChevronRight, FiCopy } from "react-icons/fi";
import type { ChangedFile, ReviewTurn } from "../changes";
import { useChanges } from "../changes-context";
import { useT } from "../i18n";
import { FileName } from "./ChatFile";
import { useDisclosure } from "./ChatDisclosure";

const lineCount = new Intl.NumberFormat("en-US");

export function ChangeCounts({ files }: { files: Pick<ChangedFile, "added" | "removed" | "counted">[] }) {
	if (!files.length || !files.every(file => file.counted)) return null;
	const added = files.reduce((n, file) => n + file.added, 0), removed = files.reduce((n, file) => n + file.removed, 0);
	return <span className="change-counts">
		<span className="add">+{lineCount.format(added)}</span>
		<span className="del">−{lineCount.format(removed)}</span>
	</span>;
}

export function ChangeSummaryCard({ turn, latest }: { turn: ReviewTurn; latest: boolean }) {
	const t = useT(), changes = useChanges();
	const [open, toggle] = useDisclosure(`changes:${turn.id}`, latest);
	const { files, omitted } = turn;
	if (!changes || !files.length && !omitted) return null;
	return <section className="change-summary" data-turn-id={turn.id}>
		<header>
			<button type="button" className="change-summary-toggle" aria-expanded={open} onClick={toggle}>
				<span>{t(files.length === 1 ? "changesSummaryOne" : "changesSummary", { n: files.length })}</span>
				{!omitted && <ChangeCounts files={files} />}
				{open ? <FiChevronDown /> : <FiChevronRight />}
			</button>
			<button type="button" className="change-review" onClick={() => changes.show(files)} title={t("changesViewAll")}><FiCopy aria-hidden="true" />Review</button>
		</header>
		{open && <div className="change-summary-rows">
			{files.map(file => <button type="button" key={file.path}
				className={`change-summary-file${changes.open && changes.turn?.id === turn.id && changes.selected === file.path ? " selected" : ""}`}
				onClick={() => changes.show(files, file.path)}>
				<FileName file={file} />
				{file.op === "delete" && <span className="chat-file-op">Deleted</span>}
				{file.op === "create" && <span className="chat-file-op">Created</span>}
				<ChangeCounts files={[file]} />
			</button>)}
			{omitted > 0 && <p className="changes-note">{t("changesOmitted", { n: omitted })}</p>}
		</div>}
	</section>;
}
