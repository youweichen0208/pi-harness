import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { buildTermTheme } from "../theme";
import { useT } from "../i18n";
import type { ClientMessage, ServerMessage } from "../types";

export function OmpTui({ id, send, generation }: { id: string; generation: string; send(m: ClientMessage): boolean }) {
	const t = useT(), container = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const host = container.current!;
		const terminal = new Terminal({ theme: buildTermTheme(host), cursorBlink: true, scrollback: 4000 });
		const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(host); terminal.focus();
		terminal.onData(data => send({ type: "omp_tui", generation, action: "input", conversationId: id, data }));
		const resize = () => {
			if (!host.clientWidth || !host.clientHeight) return;
			fit.fit(); send({ type: "omp_tui", generation, action: "resize", conversationId: id, cols: terminal.cols, rows: terminal.rows });
		};
		const observer = new ResizeObserver(resize); observer.observe(host);
		const output = (e: Event) => {
			const frame = (e as CustomEvent<Extract<ServerMessage, { type: "omp_tui_output" }>>).detail;
			if (frame.conversationId === id) { if (frame.reset) terminal.reset(); terminal.write(frame.data); }
		};
		window.addEventListener("omp-tui-output", output);
		send({ type: "omp_tui", generation, action: "replay", conversationId: id }); resize();
		return () => { observer.disconnect(); window.removeEventListener("omp-tui-output", output); terminal.dispose(); };
	}, [id, generation, send]);
	return <div className="modal-backdrop"><section role="dialog" aria-modal="true" aria-label="Pi TUI" className="modal omp-tui">
		<header><strong>Pi TUI</strong><button className="btn" type="button" onClick={() => send({ type: "omp_tui", generation, action: "close", conversationId: id })}>{t("ompReturnWeb")}</button></header>
		<div className="omp-tui-screen" ref={container} />
	</section></div>;
}
