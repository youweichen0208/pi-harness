import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { ChangedFile, ReviewTurn } from "./changes";

export type ChangesScope = "turn" | "branch" | "work" | "history";
interface ChangesState { open: boolean; list: boolean; scope: ChangesScope; selected: string; base: string; turnId?: string }
interface ChangesContextValue extends ChangesState {
	turns: ReviewTurn[];
	turn?: ReviewTurn;
	files: ChangedFile[];
	focusRequest: number;
	set: (patch: Partial<ChangesState>) => void;
	show: (files: ChangedFile[], path?: string) => void;
}
const Context = createContext<ChangesContextValue | null>(null);
export const useChanges = () => useContext(Context);
const Links = createContext<Pick<ChangesContextValue, "files" | "show"> | null>(null);
export const useChangeLinks = () => useContext(Links);
const Turns = createContext<ReviewTurn[]>([]);
export const useReviewTurns = () => useContext(Turns);

const empty: ChangedFile[] = [];

/** Anchor a reply's links to its own turn, even while reviewing another one. */
export function TurnLinks({ turn, children }: { turn?: ReviewTurn; children: ReactNode }) {
	const links = useChangeLinks();
	const value = useMemo(() => links && turn ? { show: links.show, files: turn.files } : links, [links, turn]);
	return <Links.Provider value={value}>{children}</Links.Provider>;
}

export function ChangesProvider({ conversationId, turns, active, onOpenChange, panelTarget, children }: { panelTarget?: { conversationId: string }; conversationId: string; turns: ReviewTurn[]; active: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
	const key = `pi-harness:changes:${conversationId}`;
	const load = (): ChangesState => {
		try {
			const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
			if (saved) return { open: saved.open === true, list: saved.list === true, scope: ["branch", "work", "history"].includes(saved.scope) ? saved.scope : "turn", selected: "", base: "" };
		} catch { /* Optional preference storage. */ }
		return { open: false, list: true, scope: "turn", selected: "", base: "" };
	};
	const [owner, setOwner] = useState(key);
	const [state, setState] = useState<ChangesState>(load);
	const [focusRequest, setFocusRequest] = useState(0);
	if (owner !== key) { setOwner(key); setState(load()); setFocusRequest(0); }
	useEffect(() => {
		const { open, list, scope } = state;
		try { sessionStorage.setItem(key, JSON.stringify({ open, list, scope })); } catch { /* Optional preference storage. */ }
	}, [key, state]);
	// Apply the workspace's drawer container before the first paint and focus.
	useLayoutEffect(() => { onOpenChange(active && state.open); return () => onOpenChange(false); }, [active, state.open, onOpenChange, conversationId]);
	useEffect(() => {
		const keydown = (event: KeyboardEvent) => {
			if (!active || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "d") return;
			event.preventDefault(); setState(previous => ({ ...previous, open: !previous.open }));
		};
		window.addEventListener("keydown", keydown);
		return () => window.removeEventListener("keydown", keydown);
	}, [active]);
	const set = useCallback((patch: Partial<ChangesState>) => {
		setState(previous => ({ ...previous, ...patch }));
		if ("turnId" in patch) setFocusRequest(n => n + 1);
	}, []);
	useEffect(() => {
		if (panelTarget?.conversationId === conversationId) set({ open: false });
	}, [panelTarget, conversationId, set]);
	const show = useCallback((target: ChangedFile[], path?: string) => {
		const turn = turns.find(item => item.files === target);
		set({ open: true, list: true, scope: "turn", selected: path ?? "", turnId: turn?.id });
	}, [turns, set]);
	const turn = turns.find(item => item.id === state.turnId) ?? turns.at(-1);
	const files = turn?.files ?? empty;
	const value = useMemo<ChangesContextValue>(() => ({ ...state, open: state.open && active, turns, turn, files, focusRequest, set, show }), [state, active, turns, turn, files, focusRequest, set, show]);
	const links = useMemo(() => active ? { files: turns.at(-1)?.files ?? empty, show } : null, [active, turns, show]);
	return <Turns.Provider value={turns}><Links.Provider value={links}><Context.Provider value={value}>{children}</Context.Provider></Links.Provider></Turns.Provider>;
}
