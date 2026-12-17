import type { OmpPanel } from "../../server/protocol.js";

type Control = OmpPanel["controls"][number];

function questionPanel(form: NonNullable<OmpPanel["form"]>) {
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
		options: q.options.length ? options : [], input, note: editing, actions,
		noteFor: editing ? q.options[note] ?? q.other : undefined, draftNote: false, timeout: undefined,
	};
}


/** OMP sends the open field in place among its folded siblings. Only
 * choices carry a selected flag (including false). Keep the native ids
 * for every action, including switching to another question. */
export function askPanel(panel: OmpPanel) {
	if (panel.form) return questionPanel(panel.form);
	if (panel.title !== "Ask" || panel.controls.some(c => c.guarded)) return;
	const actions = panel.controls.filter(c => c.kind === "button");
	// Put the note affordance beside the answers, separate from the final decision.
	const addNote = actions.findIndex(c => c.label === "Note");
	if (addNote > 0) actions.unshift(...actions.splice(addNote, 1));
	const field = panel.controls.filter(c => c.kind !== "button");
	const folded = (c: Control) => c.kind === "item" && c.selected === undefined;
	const index = field.findIndex(c => !folded(c));
	const inputs = field.filter(c => c.kind === "input");
	const input = inputs.at(0);
	const note = !!input && actions.some(c => c.label === "Keep") && actions.some(c => c.label === "Save");
	if (index < 0 || inputs.length > 1 || !note && !actions.some(c => c.label === "Submit")) return;

	const questions = field.filter(folded);
	const options = field.filter(c => c.kind === "toggle" || c.kind === "item" && !folded(c));
	const lines = panel.text.split("\n");
	// The pinned form renderer adds these lines only for multi-question
	// forms, timed answers and inline notes. Leave other text intact.
	const count = /^(\d+) of (\d+) answered$/.exec(lines[0]);
	const progress = count && questions.length > 0 && Number(count[2]) === questions.length + 1
		? { n: Number(count[1]), total: Number(count[2]) } : undefined;
	if (progress) lines.shift();
	const timeout = /^Submits these answers in (\d+)s$/.exec(lines.at(-1) ?? "")?.[1];
	if (timeout) lines.pop();
	let noteFor: string | undefined;
	let draftNote = false;
	if (note && lines.at(-2)?.startsWith("Note for ") && lines.at(-1)?.startsWith("enter save · blank removes · esc keep")) {
		draftNote = lines.pop()!.endsWith("sent only if chosen");
		noteFor = lines.pop()!.slice("Note for ".length);
	}
	const title = lines.pop() || panel.title;
	const steps: { label: string; control?: Control }[] = questions.map(control => ({
		label: control.label.replace(/ · type your answer$/, ""), control,
	}));
	steps.splice(index, 0, { label: title });
	return { title, steps, index, progress, context: lines.join("\n"), options, input, note, noteFor, draftNote, actions, timeout };
}

export type AskPanel = NonNullable<ReturnType<typeof askPanel>>;
