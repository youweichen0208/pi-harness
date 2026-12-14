import { createContext, useContext, useEffect, useState } from "react";

// Scoped to one conversation and its lazy window. Manual choices survive a
// stream becoming history, offscreen unmounts and a refresh of the transcript.
export const ChatDisclosure = createContext<Map<string, boolean> | null>(null);
export const SearchReveal = createContext<string | undefined>(undefined);
export const ChatFollowing = createContext(true);

export function disclosureChoice(choices: ReadonlyMap<string, boolean> | null, id: string, slot?: string) {
	return choices?.get(id) ?? (slot ? choices?.get(slot) : undefined);
}

export function useDisclosure(id: string, initial: boolean, reveal = false, slot?: string) {
	const choices = useContext(ChatDisclosure);
	const [selection, setChoice] = useState<{ id: string; open: boolean }>();
	const choice = selection?.id === id ? selection.open : disclosureChoice(choices, id, slot);
	// Two search hits can point into the same group. Dismissing one
	// must not suppress the next hit or override the saved preference.
	const target = useContext(SearchReveal);
	const request = reveal ? target ?? id : undefined;
	const [dismissed, dismiss] = useState<string>();
	useEffect(() => { dismiss(undefined); }, [request]);
	const open = request !== undefined && dismissed !== request || (choice ?? initial);
	function toggle() {
		if (request !== undefined) dismiss(request);
		choices?.set(id, !open);
		if (slot) choices?.set(slot, !open);
		setChoice({ id, open: !open });
	}
	return [open, toggle] as const;
}
