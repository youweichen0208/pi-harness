import { type CSSProperties, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { APPEARANCE_EVENT, getSceneMode } from "../appearance";
import { localSeason, untilTomorrow } from "../composer-season";
import { makeDrift, paintRim, SCENE_LIP, SCENE_SKY } from "../season-art";
import { THEME_CHANGE_EVENT } from "../theme";
import { makeWinterScene } from "../winter-art";

function prepare(canvas: HTMLCanvasElement, width: number, height: number, dpr: number) {
	canvas.width = Math.round(width * dpr);
	canvas.height = Math.round(height * dpr);
	const ctx = canvas.getContext("2d");
	ctx?.scale(dpr, dpr);
	return ctx;
}

export const ComposerScene = memo(function ComposerScene() {
	const host = useRef<HTMLDivElement>(null);
	const [season, setSeason] = useState(() => localSeason(new Date()));
	const [mode, setMode] = useState(getSceneMode);
	const rise = season === "winter" ? SCENE_SKY : SCENE_LIP;

	useEffect(() => {
		const sync = () => setMode(getSceneMode());
		window.addEventListener(APPEARANCE_EVENT, sync);
		return () => window.removeEventListener(APPEARANCE_EVENT, sync);
	}, []);
	useEffect(() => {
		if (mode === "off") return;
		let midnight: number;
		const checkDate = () => {
			window.clearTimeout(midnight);
			const now = new Date();
			setSeason(localSeason(now));
			midnight = window.setTimeout(checkDate, untilTomorrow(now));
		};
		checkDate();
		window.addEventListener("focus", checkDate);
		document.addEventListener("visibilitychange", checkDate);
		return () => {
			window.clearTimeout(midnight);
			window.removeEventListener("focus", checkDate);
			document.removeEventListener("visibilitychange", checkDate);
		};
	}, [mode]);

	useLayoutEffect(() => {
		const el = host.current;
		if (!el || mode === "off") return;
		const [rim, sky] = el.querySelectorAll("canvas");
		const doc = el.ownerDocument;
		const view = doc.defaultView ?? window;
		const reduce = view.matchMedia("(prefers-reduced-motion: reduce)");
		let frame = 0, last = 0, elapsed = 0, visible = false;
		let drift: ReturnType<typeof makeDrift> | undefined;
		const animate = (now: number) => {
			if (now - last >= 1000 / 30 - 1) {
				if (last) elapsed += Math.min(100, now - last) / 1000;
				last = now;
				drift?.(elapsed);
			}
			frame = view.requestAnimationFrame(animate);
		};
		const sync = () => {
			view.cancelAnimationFrame(frame);
			last = 0;
			if (reduce.matches && season === "winter" && elapsed > 0) {
				elapsed = 0;
				drift?.(elapsed);
			}
			if (visible && drift && !doc.hidden && !reduce.matches && mode === "auto") frame = view.requestAnimationFrame(animate);
		};
		const draw = () => {
			const width = el.clientWidth, height = el.clientHeight;
			const dpr = Math.min(2, view.devicePixelRatio);
			if (!width || !height) { drift = undefined; sync(); return; }
			const styles = view.getComputedStyle(el);
			const palette = {
				ink: styles.getPropertyValue("--scene-ink").trim(),
				glow: styles.getPropertyValue("--scene-glow").trim(),
				twig: styles.getPropertyValue("--scene-twig").trim(),
			};
			const surface = prepare(rim, width, height + rise, dpr);
			const air = prepare(sky, width, SCENE_SKY, dpr);
			if (surface && air) {
				if (season === "winter") {
					drift = makeWinterScene(surface, air, width, height, {
						...palette,
						powder: styles.getPropertyValue("--winter-powder").trim(),
						drift: styles.getPropertyValue("--winter-drift").trim(),
						frost: styles.getPropertyValue("--winter-frost").trim(),
						blue: styles.getPropertyValue("--wordmark-blue").trim(),
						coral: styles.getPropertyValue("--wordmark-coral").trim(),
						gold: styles.getPropertyValue("--wordmark-gold").trim(),
					});
				} else {
					paintRim(surface, season, width, height, palette);
					drift = makeDrift(air, season, width, palette);
				}
				drift(elapsed);
			}
			sync();
		};
		const size = new ResizeObserver(draw);
		const intersection = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
		size.observe(el);
		intersection.observe(sky);
		doc.addEventListener("visibilitychange", sync);
		reduce.addEventListener("change", sync);
		window.addEventListener(THEME_CHANGE_EVENT, draw);
		view.addEventListener("resize", draw);
		return () => {
			view.cancelAnimationFrame(frame);
			size.disconnect();
			intersection.disconnect();
			doc.removeEventListener("visibilitychange", sync);
			reduce.removeEventListener("change", sync);
			window.removeEventListener(THEME_CHANGE_EVENT, draw);
			view.removeEventListener("resize", draw);
		};
	}, [season, mode, rise]);

	const skyStyle = { top: -SCENE_SKY, height: SCENE_SKY };
	return mode === "off" ? null : <div ref={host} className="composer-scene" data-season={season} data-mode={mode} aria-hidden="true"
		style={{ "--scene-sky": `${SCENE_SKY}px` } as CSSProperties}>
		<canvas style={{ top: -rise, height: `calc(100% + ${rise}px)` }} />
		<canvas className="season-sky" style={skyStyle} />
	</div>;
});
