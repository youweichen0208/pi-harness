import { FiFile, FiFolder, FiChevronRight } from "react-icons/fi";
import type { ChangedFile } from "../changes";

const marks = new Map(Object.entries({
	tsx: "TS", ts: "TS", js: "JS", mjs: "JS", jsx: "JS", cjs: "JS", css: "CSS",
	yaml: "Y", yml: "Y", json: "{}", py: "PY", go: "GO", rs: "RS", md: "MD", sql: "SQL", html: "<>",
}));

export function FileMark({ path }: { path: string }) {
	const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
	const code = marks.get(extension);
	return code ? <span className="chat-file-mark" data-kind={code} aria-hidden="true">{code}</span> : <FiFile className="chat-file-mark" aria-hidden="true" />;
}

export function FileName({ file, folder }: { file: Pick<ChangedFile, "path" | "oldPath">; folder?: boolean }) {
	const { path, oldPath } = file;
	const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
	const name = parts.pop() || path;
	const directory = parts.join("/");
	const moved = oldPath && oldPath !== path;
	const before = oldPath?.replace(/\\/g, "/").split("/");
	const original = before?.slice(0, -1).join("/") === directory ? before?.at(-1) : oldPath;
	return <>
		{folder ? <FiFolder className="chat-file-mark" aria-hidden="true" /> : <FileMark path={path} />}
		<span className="chat-file-name" title={moved ? `${oldPath} → ${path}` : path}>
			{moved && <><span>{original}</span><FiChevronRight aria-hidden="true" /></>}
			<span>{name}</span>
		</span>
		{directory && <span className="change-directory">{directory === "local:/" ? "local://" : directory}</span>}
	</>;
}

export function openToolFile(path: string, line?: number) {
	window.dispatchEvent(new CustomEvent("pi-harness:open-tool-file", { detail: { path, line: line ?? 1 } }));
}
