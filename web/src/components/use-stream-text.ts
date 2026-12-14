import { useLayoutEffect, useRef, useState } from "react";
import { streamPrefix } from "../stream-markdown";

// Small deltas follow the provider. Larger bursts catch up adaptively,
// with an upper bound on the time spent drawing after message_end.
const FRAME_MS = 32;
const CATCH_UP_MS = 330;
const FINISH_MS = 750;

function instant() {
	return document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Pace only the visible prefix. The message, copy source and native lifecycle
 * always use OMP's full value. A saved row mounted from history has no buffer. */
export function useStreamText(text: string, live: boolean, immediate = false) {
	const [shown, setShown] = useState(() => live && !immediate && !instant()
		? streamPrefix(text, text.length > 4096 ? text.length : 10) : null);
	const clock = useRef({ last: 0, finishBy: 0 });
	useLayoutEffect(() => {
		if (shown === null) return;
		const time = clock.current;
		if (immediate || instant()) {
			setShown(null);
			return;
		}
		if (!text.startsWith(shown)) {
			time.last = time.finishBy = 0;
			setShown(live ? text : null);
			return;
		}
		if (shown === text) {
			time.last = time.finishBy = 0;
			if (!live) setShown(null);
			return;
		}
		time.last ||= performance.now();
		// Once saved, drain a final burst within a bounded interval. Intermediate
		// snapshots must not restart the clock or starve the next paint.
		if (!live) time.finishBy ||= time.last + FINISH_MS;
		const from = shown.length;
		let frame = requestAnimationFrame(function tick(now) {
			const elapsed = now - time.last;
			if (elapsed < FRAME_MS) {
				frame = requestAnimationFrame(tick);
				return;
			}
			const pending = text.length - from;
			const budget = time.finishBy ? Math.max(1, Math.min(CATCH_UP_MS, time.finishBy - time.last)) : CATCH_UP_MS;
			const rate = Math.max(0.09, pending / budget);
			time.last = now;
			setShown(streamPrefix(text, from + Math.ceil(rate * elapsed)));
		});
		return () => cancelAnimationFrame(frame);
	}, [text, live, shown, immediate]);

	// Corrections, redactions and interruptions replace the preview immediately.
	return !immediate && shown !== null && text.startsWith(shown) ? shown : text;
}
