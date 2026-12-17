import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { ClientMessage } from "../types";
import { buildTermTheme, THEME_CHANGE_EVENT } from "../theme";
import { classifyTerminalPaste } from "../terminal-paste";

/** Ctrl+V (0x16)：TUI 的「从系统剪贴板贴图」按键，见下面的 paste 处理。 */
const CTRL_V = "\x16";

interface TermXtermProps {
	cols: number;
	rows: number;
	workspaceId: string;
	terminalId: string;
	/** Only a locally requested, new shell may start a PTY. */
	createShell?: boolean;
	/** Directory for a bare shell (from the snapshot at tab creation). */
	cwd: string;
	/** Whether this terminal is the visible one. */
	active: boolean;
	send: (msg: ClientMessage) => boolean;
	register: (
		workspaceId: string,
		id: string,
		writer: { write(data: string): void; replace?(data: string): void; dispose(): void },
	) => () => void;
}

/** One renderer per workspace tab. Switching panels preserves scrollback.
 * Remounting an existing tab only reattaches to the server's PTY. */
export function TermXterm({
	cols,
	rows,
	workspaceId,
	terminalId,
	createShell,
	cwd,
	active,
	send,
	register,
}: TermXtermProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const activeRef = useRef(active);
	activeRef.current = active;
	const onVisible = useRef<(() => void) | null>(null);
	// Only consume the local request once the visible tab has a measured grid.
	const needsShell = useRef(createShell);

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		const term = new Terminal({
			// Replay contains cursor-addressed output. Hidden terminals cannot fit
			// to the DOM, so start at the PTY size before registering the writer.
			cols,
			rows,
			theme: buildTermTheme(container),
			fontFamily: getComputedStyle(container).getPropertyValue("--terminal-font").trim(),
			fontSize: 14,
			lineHeight: Number.parseFloat(getComputedStyle(container).getPropertyValue("--terminal-line-height")) || 1.2,
			// xterm halves this target for ANSI dim text: 9 preserves a 4.5
			// minimum for muted CLI descriptions on both light and dark surfaces.
			minimumContrastRatio: 9,
			cursorBlink: true,
			scrollback: 8000,
		});
		const fit = new FitAddon();
		term.loadAddon(fit);
		term.open(container);

		// Re-theme the canvas when the active theme changes (the injected <link>
		// fires THEME_CHANGE_EVENT after its stylesheet has applied).
		const onThemeChange = () => {
			term.options.theme = buildTermTheme(container);
		};
		window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);

		// xterm maps Ctrl+V to ^V (0x16, readline quoted-insert) and Ctrl+C to
		// ^C, preventDefault()ing both, so the browser's native copy/paste never
		// fires. Returning false skips xterm's key handling entirely:
		//   · Ctrl+V / Cmd+V → browser-native paste (event lands on xterm's
		//     helper textarea and is forwarded to the shell)
		//   · Ctrl+C with a selection → copy instead of ^C (text staged in the
		//     helper textarea, same trick as xterm's own right-click copy; no
		//     clipboard-API permission needed, works over plain http)
		term.attachCustomKeyEventHandler((event) => {
			if (event.type !== "keydown") return true;
			const key = event.key?.toLowerCase();
			if ((event.ctrlKey || event.metaKey) && key === "v") {
				return false;
			}
			if (event.ctrlKey && !event.shiftKey && !event.altKey && key === "c") {
				if (term.hasSelection()) {
					const ta = term.textarea;
					if (ta) {
						ta.value = term.getSelection();
						ta.select();
					}
					return false;
				}
			}
			return true;
		});

		// 图片粘贴：xterm 的原生 paste 只搬纯文本（剪贴板里只有图片时它送出
		// 空串，什么都不会发生），而 codex / Claude Code 这类 TUI 的贴图是
		// 「收到 Ctrl+V 按键后自己读系统剪贴板」。所以剪贴板里只有图片时在
		// 捕获阶段拦下 paste，把 ^V 转发给前台程序（本地部署时两端同一台
		// 机器，TUI 读到的就是用户刚复制的图）。有文本时照旧交给 xterm。
		const onPaste = (event: ClipboardEvent) => {
			const data = event.clipboardData;
			if (!data) return;
			const types: (string | null)[] = [];
			for (const item of Array.from(data.items ?? [])) types.push(item.type);
			for (const file of Array.from(data.files ?? [])) types.push(file.type);
			if (classifyTerminalPaste(data.getData("text/plain"), types) !== "image") return;
			event.preventDefault();
			event.stopPropagation();
			send({ type: "terminal_input", terminalId, workspaceId, data: CTRL_V });
		};
		container.addEventListener("paste", onPaste, true);

		const unregister = register(workspaceId, terminalId, {
			write: (data) => term.write(data),
			replace: (data) => { term.reset(); term.write(data); },
			dispose: () => term.dispose(),
		});
		if (!needsShell.current) send({ type: "terminal_replay", terminalId, workspaceId });

		// fit() silently keeps the default 80x24 grid until xterm can measure
		// its cells. Starting zsh on that grid can wrap its first prompt marker.
		let frame = 0;
		let focusOnFit = false;
		const scheduleFit = () => {
			if (frame || !activeRef.current) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (!activeRef.current || !container.clientWidth || !container.clientHeight) return;
				const size = fit.proposeDimensions();
				if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows)) {
					scheduleFit();
					return;
				}
				const changed = term.cols !== size.cols || term.rows !== size.rows;
				if (changed) fit.fit();
				const grid = { terminalId, workspaceId, cols: term.cols, rows: term.rows };
				if (needsShell.current) {
					if (send({ type: "terminal_create", ...grid, cwd })) needsShell.current = false;
				} else if (changed || focusOnFit) {
					send({ type: "terminal_resize", ...grid });
				}
				if (focusOnFit) term.focus();
				focusOnFit = false;
			});
		};
		onVisible.current = () => {
			focusOnFit = true;
			scheduleFit();
		};

		const onData = term.onData((data) => {
			send({ type: "terminal_input", terminalId, workspaceId, data });
		});

		let ro: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined") {
			ro = new ResizeObserver(scheduleFit);
			ro.observe(container);
		}

		return () => {
			cancelAnimationFrame(frame);
			onVisible.current = null;
			onData.dispose();
			container.removeEventListener("paste", onPaste, true);
			window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
			ro?.disconnect();
			unregister();
			// Unmounting happens when switching conversations/views; the PTY is
			// persistent and is killed only by an explicit close action or agent tool.
			term.dispose();
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [workspaceId, terminalId, send, register]);

	// Becoming visible: re-fit (size may have changed while hidden) and focus.
	useEffect(() => {
		if (active) onVisible.current?.();
	}, [active, workspaceId, terminalId, send, register]);

	return (
		<div
			ref={containerRef}
			className={`term-xterm ${active ? "" : "hidden"}`}
		/>
	);
}
