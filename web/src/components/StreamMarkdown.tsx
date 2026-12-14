import { memo, useEffect, useMemo, useRef, useState } from "react";
import { segmentStream } from "../stream-markdown";
import { MarkdownBody, PreWithCopy } from "./Markdown";

/**
 * Prefix-cached streaming markdown renderer (see stream-markdown.ts for the
 * segmentation rules). Replaces the naive `<Markdown text={growingString}>`
 * during streaming, which re-parsed the whole document per delta — O(n²)
 * cumulative parse + highlight work that janks long code-heavy replies.
 *
 * Structure:
 *  - frozen[] segments: append-only complete blocks. Each is its own memoized
 *    <MarkdownBody> keyed by stable index → unchanged text skips delta-driven
 *    renders; shared link context can still update. DOM subtrees are reused
 *    across frames (copy buttons don't remount).
 *  - active tail inside an unclosed fence: rendered as PLAIN code — no
 *    highlighting a growing block (that would be O(n²) within the block).
 *  - normal prose follows the paced preview. Only unusually long unbroken
 *    paragraphs need an additional parse budget and a trailing-edge timer.
 *
 * The parent switches to the authoritative one-shot <Markdown> at message end,
 * correcting any segmentation imperfection (setext headings, forward link
 * reference definitions) in the final render.
 */

/** Keep frozen text memoized while sharing the active/final reply's link handling. */
const FrozenSegment = memo(function FrozenSegment({ text }: { text: string }) {
	return <MarkdownBody text={text} />;
});

const TAIL_INTERVAL_MS = 120;

/** Active (still-growing) tail: re-parse at most every TAIL_INTERVAL_MS,
 *  with a trailing timer so nothing is left unrendered. */
function LongParagraph({ text }: { text: string }) {
	const [rendered, setRendered] = useState(text);
	const lastRef = useRef(0);
	useEffect(() => {
		const elapsed = Date.now() - lastRef.current;
		const flush = () => {
			lastRef.current = Date.now();
			setRendered(text);
		};
		if (elapsed >= TAIL_INTERVAL_MS) {
			flush();
			return;
		}
		const timer = setTimeout(flush, TAIL_INTERVAL_MS - elapsed);
		return () => clearTimeout(timer);
	}, [text]);
	return <MarkdownBody text={rendered} />;
}

function ActiveTail({ text, inFence }: { text: string; inFence: boolean }) {
	if (!inFence) return text.length < 2048 ? <MarkdownBody text={text} /> : <LongParagraph text={text} />;
	// Reserve the same toolbar and padding as a completed block. Keep raw
	// fence markers out of the text and defer highlighting until it closes.
	const language = /^ {0,3}(?:`{3,}|~{3,})[ \t]*([\w+-]+)/.exec(text)?.[1];
	const line = text.indexOf("\n");
	const code = line === -1 ? "" : text.slice(line + 1);
	return <PreWithCopy streaming><code className={language && "language-" + language}>{code}</code></PreWithCopy>;
}

export const StreamMarkdown = memo(function StreamMarkdown({
	text,
}: {
	text: string;
}) {
	const { frozen, active, inFence } = useMemo(
		() => segmentStream(text),
		[text],
	);
	return (
		<div className="md">
			{frozen.map((seg, i) => (
				<FrozenSegment key={i} text={seg} />
			))}
			{/* key restarts the throttle whenever a block freezes — the fresh tail
			    renders immediately instead of waiting out the previous interval. */}
			{active.length > 0 && <ActiveTail key={frozen.length} text={active} inFence={inFence} />}
		</div>
	);
});
