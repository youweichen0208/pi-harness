import { useContext } from "react";
import { FiChevronRight } from "react-icons/fi";
import type { UiSummaryFiles } from "../types";
import { useChatT } from "../i18n";
import { WorkspacePathContext } from "../workspace-context";
import { outputPath } from "../task-outputs";

/**
 * Compaction / branch summaries carry a `<read-files>`+`<modified-files>` tail
 * that the SDK writes for the model. The server splits it out of the prose
 * (`splitSummaryFiles`) and hands it over as data, so the transcript shows
 * countable rows instead of literal XML tags.
 */
export function SummaryFilesCard({ files }: { files: UiSummaryFiles }) {
	const t = useChatT();
	const cwd = useContext(WorkspacePathContext);
	const groups = [
		{ kind: "modified", label: t("summaryFilesModified"), paths: files.modified },
		{ kind: "read", label: t("summaryFilesRead"), paths: files.read },
	].filter((group) => group.paths.length > 0);
	if (groups.length === 0) return null;
	const open = (path: string) => window.dispatchEvent(new CustomEvent("pi-harness:open-tool-file", { detail: { path, line: 1 } }));
	return <div className="summary-files">
		{groups.map((group) => <details className="summary-files-group" key={group.kind}>
			<summary>
				<FiChevronRight className="summary-files-chevron" aria-hidden="true" />
				<span className="summary-files-label">{group.label}</span>
				<span className="summary-files-count">{group.paths.length}</span>
			</summary>
			<ul className="summary-files-list">
				{group.paths.map((path) => <li key={`${group.kind}:${path}`}>
					<button type="button" title={path} onClick={() => open(path)}>{outputPath(path, cwd)}</button>
				</li>)}
			</ul>
		</details>)}
	</div>;
}
