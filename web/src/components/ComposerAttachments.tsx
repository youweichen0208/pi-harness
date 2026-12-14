import type { CurrentFileContext } from "../current-file";
import type { ChatInputProps } from "./ChatInput";
import { useT } from "../i18n";
import { UiIcon } from "./UiIcon";
import { FileMark } from "./ChatFile";

type Attachment = ChatInputProps["attachments"][number];
export function ComposerAttachments({ attachments, autoFile, dismiss, remove }: {
	attachments: Attachment[]; autoFile: CurrentFileContext | null; dismiss?: () => void; remove: (item: Attachment) => void;
}) {
	const t = useT();
	if (!attachments.length && !autoFile) return null;
	return <div className="attach-row">
		{autoFile && <span className="attach-chip current-file" title={autoFile.cwd + "/" + autoFile.path}>
			<FileMark path={autoFile.name} /><span>{autoFile.name}{autoFile.dirty ? " · " + t("currentFileUnsaved") : ""}</span>
			{dismiss && <button type="button" className="attach-remove" title={t("removeAttachment")}
				aria-label={t("removeAttachment") + " " + autoFile.name} onClick={dismiss}>×</button>}
		</span>}
		{attachments.map((a) => (
			<span
				key={a.key ?? `${a.path}|${a.mode}|${a.lines ? `${a.lines.start}-${a.lines.end}` : ""}`}
				className={`attach-chip${a.marker ? " pasted" : ""} ${a.imageData ? "image" : a.fileData || a.audioRef || a.uploadPath ? "file" : a.mode}`}
				title={
					a.imageData
						? t("attachImage", { name: a.name })
						: a.fileData || a.audioRef || a.uploadPath
							? t("attachFile", { name: a.name })
							: a.isDir
								? t("folderRef", { path: a.path })
								: a.mode === "reference"
									? t("refOnly", { path: a.path })
									: a.mode === "lines" && a.lines
										? t("attachLines", {
												path: a.path,
												start: a.lines.start,
												end: a.lines.end,
											})
										: t("attachContent", { path: a.path })
				}
			>
				{a.imageData ? <img className="attach-thumbnail" width={32} height={32} alt="" decoding="async" src={`data:${a.mimeType || "image/png"};base64,${a.imageData}`} />
					: a.fileData || a.audioRef || a.uploadPath
						? <UiIcon name="file" />
						: a.isDir
							? <UiIcon name="folder" />
							: a.mode === "reference"
								? <UiIcon name="link" />
								: <UiIcon name="paperclip" />}{" "}
				{a.marker ? <span className="attach-caption">
					<strong>{a.marker.slice(1, -1)}</strong>
					{(!a.imageData || !/^image\.(?:png|jpe?g|webp)$/i.test(a.name)) && <span className="attach-filename">{a.name}</span>}
					{a.pasteState && <span role="status">{t(a.pasteState === "reading" ? "loading" : "pasteFailed")}</span>}
				</span> : a.name}
				{a.mode === "lines" && a.lines && (
					<span className="attach-range">
						L{a.lines.start}-{a.lines.end}
					</span>
				)}
				<button
					type="button"
					className="attach-remove"
					title={`${t("removeAttachment")} · ${a.marker ?? ""} ${a.name}`.trim()}
					aria-label={`${t("removeAttachment")} ${a.marker ?? ""} ${a.name}`.trim()}
					onClick={() => remove(a)}
				>
					×
				</button>
			</span>
		))}
	</div>;
}
