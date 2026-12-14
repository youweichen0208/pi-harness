import { FiFile, FiChevronRight } from "react-icons/fi";
import type { ChangedFile } from "../changes";

const marks = new Map(Object.entries({
	tsx: "TS", ts: "TS", js: "JS", mjs: "JS", jsx: "JS", cjs: "JS", css: "CSS",
	json: "{}", py: "PY", go: "GO", rs: "RS", md: "MD", sql: "SQL", html: "<>",
}));

export function FileMark({ path }: { path: string }) {
	const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
	const code = marks.get(extension);
	return code ? <span className="chat-file-mark" data-kind={code} aria-hidden="true">{code}</span> : <FiFile className="chat-file-mark" aria-hidden="true" />;
}

export function FileName({ file }: { file: Pick<ChangedFile, "path" | "oldPath"> }) {
	const { path, oldPath } = file;
	const parts = path.replace(/\\/g, "/").split("/");
	const name = parts.pop();
	const moved = oldPath && oldPath !== path;
	const before = oldPath?.replace(/\\/g, "/").split("/");
	const original = before?.slice(0, -1).join("/") === parts.join("/") ? before?.at(-1) : oldPath;
	return <>
		<FileMark path={path} />
		<span className="chat-file-name" title={moved ? `${oldPath} → ${path}` : path}>
			{moved && <><span>{original}</span><FiChevronRight aria-hidden="true" /></>}
			<span>{name}</span>
		</span>
		{parts.length > 0 && <span className="change-directory">{parts.join("/")}</span>}
	</>;
}

export function openToolFile(path: string, line?: number) {
	window.dispatchEvent(new CustomEvent("pi-harness:open-tool-file", { detail: { path, line: line ?? 1 } }));
}
