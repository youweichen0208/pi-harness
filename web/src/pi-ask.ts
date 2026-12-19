import type { QuestionForm } from "../../server/protocol.js";

export interface Control {
	id: string;
	label: string;
	kind: "button" | "input" | "item" | "toggle";
	disabled: boolean;
	value?: string;
}

export function askPanel(form: QuestionForm) {
	const { questions, index, note } = form;
	const q = questions[index];
	function control(command: string, label: string, kind: Control["kind"] = "button", disabled = false): Control {
		return { id: form.id + "/" + command, label, kind, disabled };
	}
	const steps = questions.map((question, i) => ({
		label: question.title, control: i === index ? undefined : control("step:" + i, question.title, "item"),
	}));
	const options = [...q.options, q.other ? "Other: " + q.other : "Other…"].map((label, i) => ({
		...control("option:" + i, label, q.multi ? "toggle" : "item"), selected: q.selected.includes(i), value: q.notes[i],
	}));
	const n = questions.filter(question => question.selected.length > 0).length;
	const editing = note !== undefined;
	const showInput = editing || form.custom || !q.options.length;
	const input = showInput ? { ...control("input", q.options.length ? "type your own" : "Ask", "input"),
		value: editing ? form.draftNote : q.other } : undefined;
	const actions = editing ? [control("keep", "Keep"), control("save", "Save")] : [
		...(q.selected.length ? [control("note", "Note")] : []), control("cancel", "Cancel"),
		control("submit", "Submit", "button", n < questions.length),
	];
	return {
		title: q.title, context: q.context ?? "", steps, index, progress: questions.length > 1 ? { n, total: questions.length } : undefined,
		answeredCount: n, totalCount: questions.length,
		currentAnswered: q.selected.length > 0,
		nonCustomSelected: q.selected.some(i => i < q.options.length),
		options: q.options.length ? options : [], input, note: editing, actions,
		noteFor: editing ? q.options[note] ?? q.other : undefined, draftNote: !!form.draftNote,
	};
}

export type AskPanel = ReturnType<typeof askPanel>;
