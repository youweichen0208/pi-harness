import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type TouchEvent as ReactTouchEvent, type WheelEvent as ReactWheelEvent } from "react";
import { flushSync } from "react-dom";
import type { UiMessage, UiState } from "../types";
import type { LiveToolOutput } from "../live-tool-output";
import { applyPlan, pickAlways, planWindow, type WinRect } from "../lazy-window";
import { toolKey } from "../tool-results";
import { clusterQuestionMarkers } from "../question-markers";

const WINDOW_MIN = 30;

/** 惰性窗口化缓冲带：视口上下各多保留 1200px 的真实内容再开始收起。 */
const LAZY_MARGIN = 1200;
/** 底部常驻区高度预算（px）：贴底滚动 / 流式输出区域零占位延迟，
 *  但按累计高度截断——单条巨型消息不允许把常驻区撑成半个文档。 */
const ALWAYS_BUDGET = 1600;
/** 距离底部多少 px 以内算「就在底部」：往下滚进这个区间就重新贴底跟随。 */
const FOLLOW_SLOP = 24;

const scrollPositions = new Map<string, { top: number; bottom: boolean; hidden: Set<string>; choices: Map<string, boolean>; heights: Map<string, number> }>();

/** Per-session viewport, including the lazy window and the question rail.
 * A scroll caused by collapsing a row never implies a user scroll gesture. */
export function useTranscriptViewport(state: UiState, messages: UiMessage[], questions: { id: string; text: string }[],
	liveOutputs: ReadonlyMap<string, LiveToolOutput>, owners: Map<string, string>, toolOwners: Map<string, string>, errors: Map<string, string>, lastOwner?: string) {
	const sessionKey = state.conversationId + ":" + state.sessionId;
	const [choices] = useState(() => scrollPositions.get(sessionKey)?.choices ?? new Map<string, boolean>());
	const [reveal, setReveal] = useState<string>();
	const scrollRef = useRef<HTMLDivElement>(null);
	/** 底部 1px 哨兵：内容高度变化的唯一探测点（见下方 IntersectionObserver）。 */
	const endRef = useRef<HTMLDivElement>(null);

	const [farFromBottom, setFarFromBottom] = useState(false);
	// Layout callbacks need immediate intent. The same value suspends pending
	// disclosure timers in React while the reader is away from the bottom.
	const [following, setFollowing] = useState(() => scrollPositions.get(sessionKey)?.bottom ?? true);
	const stickRef = useRef(following);
	const follow = useCallback((value: boolean) => {
		if (stickRef.current === value) return;
		stickRef.current = value;
		setFollowing(value);
	}, []);
	/** 上一帧 scrollTop —— 判定滚动方向（向上 = 用户要离开底部）。 */
	const prevStRef = useRef(0);
	/** 用户手势判定：指针按住（拖滚动条 / 拖选文本自动滚屏）与触摸下拖。
	 *  只有这些手势与滚轮才算「主动离开底部」——布局变化（惰性窗口化、
	 *  折叠换高、finalize 塌缩）也会让 scrollTop 回退，但那是被动的。 */
	const pointerHoldRef = useRef(false);
	const touchYRef = useRef<number | null>(null);
	useLayoutEffect(() => {
		const el = scrollRef.current;
		const saved = scrollPositions.get(sessionKey);
		if (el && saved) {
			el.scrollTop = saved.bottom ? el.scrollHeight : saved.top;
			prevStRef.current = el.scrollTop;
		}
		return () => {
			if (el) {
				scrollPositions.delete(sessionKey);
				scrollPositions.set(sessionKey, { top: el.scrollTop, bottom: stickRef.current, hidden: hiddenRef.current, choices, heights: heightsRef.current });
				if (scrollPositions.size > 24) scrollPositions.delete(scrollPositions.keys().next().value!);
			}
		};
	}, [sessionKey]);
	/** 会话内搜索栏（Ctrl+F / Cmd+F）。 */
	const [searchOpen, setSearchOpen] = useState(false);
	useEffect(() => {
		if (searchOpen) { follow(false); return; }
		// 关搜索时如果视口就在底部，重新开启贴底跟随。
		const el = scrollRef.current;
		if (el && el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLOP) {
			follow(true);
		}
	}, [searchOpen, follow]);
	// ---- 惰性窗口化（lazy windowing，纯函数见 lazy-window.ts）----------------
	// 视口缓冲带之外的重型消息替换为等高占位 div；滚动临近时换回真实内容并
	// 在同一帧内补偿 scrollTop。占位保留 data-msg-id，导航/跳转/搜索不受影响。
	/** 当前处于占位状态的消息 id。 */
	const [hiddenState, setHidden] = useState<Set<string>>(() => scrollPositions.get(sessionKey)?.hidden ?? new Set());
	/** 用户跳转过的消息——永久保持真实渲染，避免占位符闪现。 */
	const [pinned, setPinned] = useState<Set<string>>(() => new Set());
	/** 已实测的消息高度（隐藏时用作占位高度）。 */
	const heightsRef = useRef(scrollPositions.get(sessionKey)?.heights ?? new Map<string, number>());
	// History starts mounted; the viewport sweep decides what to hide.
	const hidden = useMemo(() => hiddenState, [hiddenState]);
	/** 所有受管外层元素（sweep 测量用；挂载时注册，消息移除时清理）。 */
	const elsRef = useRef(new Map<string, HTMLDivElement>());
	const sweepRafRef = useRef(0);
	// 镜像最新值，供 rAF 回调 / 事件处理器读取而不重建（沿用 questionsRef 模式）
	const hiddenRef = useRef(hidden);
	hiddenRef.current = hidden;
	/** 短会话与搜索打开期间不做窗口化（全量渲染，行为与旧版一致）。 */
	const virtualOn = state.messages.length > WINDOW_MIN && !searchOpen;
	const virtualOnRef = useRef(virtualOn);
	virtualOnRef.current = virtualOn;
	// 底部常驻区（永不占位）：随每次渲染按预算重算（读取最新实测高度）。
	// 只从已落盘的历史里挑：正在流式的那条消息高度每帧都在变（实测值是中间
	// 态，被记进 heights 后会让预算判断失真），而它永远贴着视口底部，本来就走
	// LazyMount「跨视口边缘不算隐藏」的分支，不需要常驻豁免。
	const alwaysSet = pickAlways(
		state.messages,
		heightsRef.current,
		ALWAYS_BUDGET,
	);
	const alwaysRef = useRef(alwaysSet);
	alwaysRef.current = alwaysSet;

	/** 全量测量受管元素 → 窗口计划（rAF 节流调用；也用于初始与特殊迁移后）。 */
	const sweep = useCallback(() => {
		const root = scrollRef.current;
		if (!root) return;
		if (!virtualOnRef.current) {
			setHidden((prev) => (prev.size ? new Set<string>() : prev));
			return;
		}
		const rootRect = root.getBoundingClientRect();
		const viewport = {
			top: rootRect.top - LAZY_MARGIN,
			bottom: rootRect.bottom + LAZY_MARGIN,
		};
		const items: WinRect[] = [];
		for (const [id, el] of elsRef.current) {
			const b = el.getBoundingClientRect();
			items.push({ id, top: b.top, bottom: b.bottom });
			// 显示中的元素顺手记录实测高度——pickAlways 的预算与占位高度都靠它；
			// 只在隐藏时测量的话，「初始就显示」的消息会永远停留在估算值。
			if (el.dataset.lazyLive !== "1") heightsRef.current.set(id, b.bottom - b.top);
		}
		const plan = planWindow(items, viewport, alwaysRef.current, hiddenRef.current);
		// 收起时用刚实测的高度做占位 ⇒ 流总高度不变 ⇒ 无需任何 scrollTop 补偿。
		// （曾在此做 shrink 补偿：它触发的 scroll 事件会让缓冲带重新罩住刚收起的
		// 元素 → 再挂载 → 再收起，自搏循环把用户钉在原地永远滚不到底。）
		for (const id of plan.hide) {
			const el = elsRef.current.get(id);
			if (el) heightsRef.current.set(id, el.offsetHeight);
		}
		setHidden(() => applyPlan(hiddenRef.current, plan));
	}, []);

	const scheduleSweep = useCallback(() => {
		if (sweepRafRef.current) return;
		sweepRafRef.current = requestAnimationFrame(() => {
			sweepRafRef.current = 0;
			sweep();
		});
	}, [sweep]);


	// 初始挂载：首帧绘制前就把远端内容换成占位（大会话 attach 不再全量布局绘制）
	useLayoutEffect(() => {
		sweep();
	}, [sweep, state.messages]);

	// 搜索关闭瞬间重新收起远端内容（打开期间强制全渲染以兼容 DOM 高亮/Range 收集）
	const prevSearchRef = useRef(searchOpen);
	useLayoutEffect(() => {
		if (prevSearchRef.current && !searchOpen) sweep();
		prevSearchRef.current = searchOpen;
	}, [searchOpen, sweep]);

	const storeHeight = useCallback((id: string, h: number) => {
		heightsRef.current.set(id, h);
	}, []);

	/** 外层元素注册（sweep 测量用）；卸载侧由下方清理 effect 兑底（React 18 的
	 *  ref(null) 回调拿不到 data-lazy-id，无法定点反注册）。 */
	const attachEl = useCallback((el: HTMLDivElement | null) => {
		if (el) elsRef.current.set(el.dataset.lazyId ?? "", el);
	}, []);

	// 消息集或展开状态变化后，清掉已不存在的受管元素 / 高度缓存 / 隐藏项
	// （依赖用服务端缓存的消息数组——引用稳定，流式增量不会每帧重跑）
	useEffect(() => {
		const ids = new Set(state.messages.map((m) => m.id));
		for (const [id] of elsRef.current) {
			if (ids.has(id) && elsRef.current.get(id)?.isConnected) continue;
			elsRef.current.delete(id);
			heightsRef.current.delete(id);
		}
		setHidden((prev) => {
			let changed = false;
			const next = new Set<string>();
			for (const id of prev)
				if (ids.has(id)) next.add(id);
				else changed = true;
			return changed ? next : prev;
		});
	}, [state.messages]);

	// Reset the handle too: StrictMode re-runs effects, and a stale id blocks every later sweep.
	useEffect(() => () => { cancelAnimationFrame(sweepRafRef.current); sweepRafRef.current = 0; }, []);

	// -- floating question-nav rail --------------------------------------------
	/** Index of the question currently on screen (or last jumped to); -1 = none. */
	const [activeIdx, setActiveIdx] = useState(-1);
	const activeIdxRef = useRef(-1);
	// Scroll handlers read the latest questions without recreating.
	const questionsRef = useRef(questions);
	useEffect(() => {
		questionsRef.current = questions;
	}, [questions]);
	const [markerPositions, setMarkerPositions] = useState<Record<string, number>>({});
	const updateMarkerPositions = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		const top = el.getBoundingClientRect().top;
		const height = Math.max(el.scrollHeight, 1);
		const next: Record<string, number> = {};
		const nodes = new Map(Array.from(el.querySelectorAll<HTMLElement>("[data-msg-id]"), node => [node.dataset.msgId!, node]));
		for (const question of questionsRef.current) {
			const node = nodes.get(question.id);
			if (node) next[question.id] = Math.max(0.02, Math.min(0.98, (node.getBoundingClientRect().top - top + el.scrollTop) / height));
		}
		setMarkerPositions((previous) => Object.keys(next).length === Object.keys(previous).length &&
			Object.keys(next).every((id) => Math.abs(next[id] - previous[id]) < 0.002) ? previous : next);
	}, []);
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		let frame = requestAnimationFrame(updateMarkerPositions);
		const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(updateMarkerPositions); };
		const observer = new MutationObserver(schedule);
		observer.observe(el, { childList: true, subtree: true });
		window.addEventListener("resize", schedule);
		return () => { cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener("resize", schedule); };
	}, [questions, updateMarkerPositions]);

	// Which question is currently on screen (drives the bar highlight).
	const updateActiveFromScroll = useCallback(() => {
		const el = scrollRef.current;
		const qs = questionsRef.current;
		if (!el || qs.length === 0) return;
		const containerTop = el.getBoundingClientRect().top;
		const margin = 140;
		let best = -1;
		const nodes = new Map(Array.from(el.querySelectorAll<HTMLElement>("[data-msg-id]"), node => [node.dataset.msgId!, node]));
		for (let i = 0; i < qs.length; i++) {
			const node = nodes.get(qs[i].id);
			if (!node) continue;
			if (node.getBoundingClientRect().top <= containerTop + margin) best = i;
			else break;
		}
		if (best !== activeIdxRef.current) {
			activeIdxRef.current = best;
			setActiveIdx(best);
		}
	}, []);

	// Pick the initial active question when the message set changes (also
	// covers expand/collapse since it re-renders with new DOM).
	useEffect(() => {
		updateActiveFromScroll();
	}, [questions, updateActiveFromScroll]);

	const ensureExpanded = useCallback((id: string) => {
		flushSync(() => setReveal(id));
	}, []);
	function closeSearch() {
		setSearchOpen(false);
		setReveal(undefined);
	}
	// Ctrl+F / Cmd+F 打开搜索（可编辑元素内不抢占）
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (document.querySelector(".wiki-document-dialog[open]") && !(e.target instanceof HTMLElement && e.target.closest(".wiki-agent-chat"))) return;
			if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f") return;
			const target = e.target as HTMLElement | null;
			if (
				target &&
				(target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.isContentEditable)
			)
				return;
			e.preventDefault();
			setSearchOpen(true);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	/** Scroll the conversation to a question; expand it first if it's collapsed. */
	const jumpTo = useCallback(
		(id: string) => {
			id = errors.get(id) ?? owners.get(id) ?? id;
			flushSync(() => {
				setPinned((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
			});
			const qIdx = questionsRef.current.findIndex((q) => q.id === id);
			activeIdxRef.current = qIdx;
			setActiveIdx(qIdx);
			requestAnimationFrame(() => {
				const el = scrollRef.current?.querySelector<HTMLElement>(
					`[data-msg-id="${CSS.escape(id)}"]`,
				);
				if (el) {
					// Clear the flash from any previously jumped-to message, then
					// restart the highlight animation on the target.
					scrollRef.current
						?.querySelectorAll(".msg-flash")
						.forEach((n) => n.classList.remove("msg-flash"));
					el.scrollIntoView({ block: "start" });
					el.classList.remove("msg-flash");
					void el.offsetWidth; // restart the highlight animation
					el.classList.add("msg-flash");
					// 跳转 = 主动离开底部：流式探测与结尾兜底都不再把视口拉回最新内容。
					follow(false);
				}
			});
		},
		[owners, errors, follow],
	);
	useEffect(() => {
		const onTaskJump = (event: Event) => {
			const id = (event as CustomEvent<{ messageId?: string }>).detail?.messageId;
			const target = id && messages.find(message => message.id === id);
			if (!target) return;
			jumpTo(target.id);
			if (target.customType === "async-result") flushSync(() => setReveal(target.id));
		};
		const onToolJump = (event: Event) => {
			const { messageId, toolCallId } = (event as CustomEvent<{ messageId?: string; toolCallId?: string }>).detail ?? {};
			if (!messageId || !toolCallId || !messages.some((message) => message.id === messageId)) return;
			const key = toolKey(messageId, toolCallId);
			jumpTo(toolOwners.get(key) ?? messageId);
			flushSync(() => setReveal(key));
			requestAnimationFrame(() => {
				const selector = '[data-msg-id="' + CSS.escape(messageId) + '"][data-tool-call-id="' + CSS.escape(toolCallId) + '"]';
				const card = scrollRef.current?.querySelector<HTMLElement>(selector);
				if (!card) return;
				card.scrollIntoView({ block: "center" });
				card.classList.remove("change-card-flash");
				void card.offsetWidth;
				card.classList.add("change-card-flash");
				window.setTimeout(() => card.classList.remove("change-card-flash"), 1800);
			});
		};
		window.addEventListener("pi:jump-message", onTaskJump);
		window.addEventListener("pi:jump-tool", onToolJump);
		return () => { window.removeEventListener("pi:jump-message", onTaskJump); window.removeEventListener("pi:jump-tool", onToolJump); };
	}, [jumpTo, messages, toolOwners]);

	const onScroll = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		const dSt = el.scrollTop - prevStRef.current;
		prevStRef.current = el.scrollTop;
		const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
		setFarFromBottom(distance > el.clientHeight);
		if (pointerHoldRef.current && dSt < -4 && distance > FOLLOW_SLOP) {
			// 拖滚动条 / 拖选文本向上：松开贴底（滚轮由 onWheelCapture 覆盖）。
			// distance <= FOLLOW_SLOP 不算：那是内容变矮时浏览器把视口 clamp 回底部。
			follow(false);
		} else if (distance <= FOLLOW_SLOP && dSt > 0 && !stickRef.current) {
			// 滚回了底部：重新贴底跟随（不等哨兵，手感更直接）。
			follow(true);
		}
		updateActiveFromScroll();
		updateMarkerPositions();
		scheduleSweep();
	}, [updateActiveFromScroll, updateMarkerPositions, scheduleSweep, follow]);
	const onWheelCapture = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
		const el = scrollRef.current;
		if (!el) return;
		if (event.deltaY > 0) {
			// 已经在底部还继续往下滚 = 重新贴底（此时不会产生 scroll 事件）。
			if (!stickRef.current && el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLOP) {
				follow(true);
			}
			return;
		}
		// Chromium may have scrolled the compositor all the way to the top
		// before React sees this passive wheel event. It is still user intent.
		if (event.deltaY >= 0 || el.scrollHeight <= el.clientHeight) return;
		follow(false);
	}, [follow]);
	/** 滚动条拖动、拖选文本自动滚屏与触摸拖动：这几种手势不产生 wheel 事件。 */
	const onPointerDown = useCallback(() => { pointerHoldRef.current = true; }, []);
	const onTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
		touchYRef.current = event.touches[0]?.clientY ?? null;
	}, []);
	const onTouchMove = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
		const y = event.touches[0]?.clientY;
		if (y === undefined) return;
		// 手指向下拖 = 内容向上翻 = 离开底部。
		if (touchYRef.current !== null && y - touchYRef.current > 4) follow(false);
		touchYRef.current = y;
	}, [follow]);
	useEffect(() => {
		const release = () => { pointerHoldRef.current = false; };
		window.addEventListener("pointerup", release);
		window.addEventListener("pointercancel", release);
		return () => { window.removeEventListener("pointerup", release); window.removeEventListener("pointercancel", release); };
	}, []);

	// 流结束兜底：finalize 瞬间 streaming→persisted 切换可能让内容高度塌缩一帧，
	// 浏览器把视口 clamp 到半路。仅在仍跟随输出时等布局稳定后吸回底部。
	const wasStreamingRef = useRef(false);
	useEffect(() => {
		const was = wasStreamingRef.current;
		wasStreamingRef.current = !!state.isStreaming;
		if (was && !state.isStreaming && stickRef.current) {
			const snap = () => {
				const el = scrollRef.current;
				if (el && stickRef.current) el.scrollTop = el.scrollHeight;
			};
			requestAnimationFrame(() => requestAnimationFrame(snap));
			const t = setTimeout(snap, 180);
			return () => clearTimeout(t);
		}
	}, [state.isStreaming]);

	useEffect(() => {
		const el = scrollRef.current;
		if (el && stickRef.current) {
			el.scrollTop = el.scrollHeight;
		}
		if (el) setFarFromBottom(el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight);
	}, [messages, state.isStreaming, liveOutputs]);

	/**
	 * 高度探测器（非流式时的主要触发源）。内容变高不一定发生在 React 提交的
	 * 同一帧（流式文本的 markdown/高亮、图片解码、工具卡片异步展开、字体切换），
	 * 只在 messages 变化时滚一次会永远差那段高度。这里用一个 1px 的底部哨兵
	 * 观察视口：哨兵被挤出视口 ⇒ 内容刚变高，贴底模式下补一次滚动；
	 * 哨兵重新可见 ⇒ 视口就在底部（用户滚回来时重新开启跟随）。
	 */
	useEffect(() => {
		const root = scrollRef.current;
		const end = endRef.current;
		if (!root || !end || typeof IntersectionObserver === "undefined") return;
		const io = new IntersectionObserver(([entry]) => {
			if (!entry) return;
			if (entry.isIntersecting) {
				// The observation can predate a wheel gesture or a history jump.
				if (root.scrollHeight - root.scrollTop - root.clientHeight > FOLLOW_SLOP) return;
				setFarFromBottom(false);
				follow(true);
				return;
			}
			if (stickRef.current) root.scrollTop = root.scrollHeight;
		}, { root });
		io.observe(end);
		// A disclosure or a pane resize can move the end without any scroll event.
		let range: IntersectionObserver | undefined;
		const measure = () => {
			range?.disconnect();
			const update = () => setFarFromBottom(root.clientHeight > 0 && root.scrollHeight - root.scrollTop - root.clientHeight > root.clientHeight);
			update();
			range = new IntersectionObserver(update, { root, rootMargin: `0px 0px ${root.clientHeight}px 0px` });
			range.observe(end);
		};
		const resize = new ResizeObserver(measure);
		resize.observe(root);
		measure();
		return () => { io.disconnect(); resize.disconnect(); range?.disconnect(); };
	}, [state.conversationId, state.sessionId, follow]);

	// The Markdown tail can commit after a frame callback, even just after
	// settlement. Follow its actual layout before paint, and leave a reader
	// who scrolled away, jumped or opened search exactly where they are.
	const liveRow = state.streamingMessage?.content.length ? state.streamingMessage.id : undefined;
	const hasInteraction = !!state.omp?.interactive;
	useLayoutEffect(() => {
		const root = scrollRef.current;
		if (!root || searchOpen) return;
		const align = () => {
			if (!stickRef.current) return;
			const max = root.scrollHeight - root.clientHeight;
			if (max - root.scrollTop > 0.5) root.scrollTop = max;
		};
		// A text commit precedes ResizeObserver delivery. Close that gap before
		// another input event, and retain resize tracking for images and panels.
		const commit = new MutationObserver(align);
		const resize = new ResizeObserver(align);
		const row = lastOwner && root.querySelector(`:scope > [data-lazy-id="${CSS.escape(lastOwner)}"]`);
		if (row) {
			commit.observe(row, { childList: true, characterData: true, subtree: true });
			resize.observe(row);
		}
		for (const el of root.querySelectorAll(":scope > .trailing-working, :scope > .omp-interaction")) resize.observe(el);
		return () => { commit.disconnect(); resize.disconnect(); };
	}, [lastOwner, liveRow, searchOpen, hasInteraction]);

	const scrollToBottom = useCallback(() => {
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
		follow(true);
	}, [follow]);

	// The rail is a pointer-event target so it can expand on hover; forward
	// wheel over it (collapsed strip or expanded panel) to the message list.
	const railRef = useRef<HTMLDivElement>(null);
	const [navOpen, setNavOpen] = useState(false);
	useEffect(() => {
		if (!navOpen) return;
		const closeOutside = (event: PointerEvent) => { if (!railRef.current?.contains(event.target as Node)) setNavOpen(false); };
		const closeEscape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setNavOpen(false); } };
		document.addEventListener("pointerdown", closeOutside, true);
		document.addEventListener("keydown", closeEscape);
		return () => { document.removeEventListener("pointerdown", closeOutside, true); document.removeEventListener("keydown", closeEscape); };
	}, [navOpen]);
	useEffect(() => {
		const rail = railRef.current;
		const el = scrollRef.current;
		if (!rail || !el) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			// In "many questions" mode the hover panel is a scrollable list —
			// wheel over it scrolls the list itself (when it overflows),
			// otherwise it falls through to the message list.
			const list = rail.querySelector<HTMLElement>(".qn-list");
			if (list && list.contains(e.target as Node) && list.scrollHeight > list.clientHeight) {
				list.scrollTop += e.deltaY;
				return;
			}
			el.scrollTop += e.deltaY;
		};
		rail.addEventListener("wheel", onWheel, { passive: false });
		return () => rail.removeEventListener("wheel", onWheel);
	}, []);

	// Visible height of the scroll area — drives the adaptive row gap so the
	// centered tick cluster always fits (no top/bottom clipping).
	const [railH, setRailH] = useState(0);
	useEffect(() => {
		const update = () => {
			setRailH(scrollRef.current?.clientHeight ?? 0);
			scheduleSweep(); // 宽高变化后旧占位高度可能失准，重新评估窗口
		};
		update();
		window.addEventListener("resize", update);
		return () => window.removeEventListener("resize", update);
	}, [scheduleSweep]);
	const positionedQuestions = questions.filter((question) => markerPositions[question.id] !== undefined);
	const markerGroups = clusterQuestionMarkers(positionedQuestions.map((question) => ({ id: question.id, position: markerPositions[question.id] })), railH);
	/** Clustered marks retain the existing hover list for precise navigation. */
	const many = markerGroups.some((group) => group.ids.length > 1);

	return {
		choices, reveal, following, scrollRef, endRef, farFromBottom, scrollToBottom, searchOpen, closeSearch, ensureExpanded,
		onScroll, onWheelCapture, onPointerDown, onTouchStart, onTouchMove, storeHeight, attachEl, heightsRef,
		jumpTo, virtualOn, alwaysSet, pinned, hidden, activeIdx, positionedQuestions, markerGroups, railRef, navOpen, setNavOpen, many,
	};
}
