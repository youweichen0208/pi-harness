import { randomUUID } from "node:crypto";
import type { OmpPanel, QuestionForm } from "../../protocol.js";

export type Question = { question: string; context?: string; options?: string[]; multi?: boolean };
type Answer = QuestionForm["questions"][number];

function choices(q: Answer) {
	return q.selected.map(i => ({
		answer: i === q.options.length ? q.other : q.options[i], note: q.notes[i],
	})).filter(c => c.answer?.trim());
}

/** Transient questions belong to the current tool call. The nonce and
 * revision prevent a delayed click from answering a subsequent call. */
export class Questions {
	readonly form: QuestionForm;
	private revision = 1;
	private finish!: (result: string) => void;
	private resolve = new Promise<string>(done => { this.finish = done; });
	private draftNote?: string;
	private complete = false;

	constructor(input: Question[], private changed: () => void) {
		if (input.length < 1 || input.length > 48) throw Error("Expected one to 48 questions");
		this.form = { id: randomUUID(), index: 0, questions: input.map(q => {
			if (!q.question.trim() || q.options?.some(option => !option.trim())) throw Error("Empty question or option");
			return { title: q.question, context: q.context, options: q.options ?? [], multi: q.multi, selected: [], notes: {} };
		}) };
	}

	async wait(signal?: AbortSignal) {
		const abort = () => this.cancel();
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });
		try { return await this.resolve; }
		finally { signal?.removeEventListener("abort", abort); }
	}
	cancel() {
		this.complete = true;
		this.finish("The user cancelled these questions.");
	}
	panel(): OmpPanel {
		return { title: "Ask", text: "", revision: this.revision, controls: [], form: { ...this.form, draftNote: this.draftNote } };
	}

	act(revision: number, id: string, value?: string) {
		const form = this.form, q = form.questions[form.index];
		if (this.complete || revision !== this.revision || !id.startsWith(form.id + "/")) throw Error("Expired question");
		const cmd = id.slice(form.id.length + 1);
		if (value !== undefined && (typeof value !== "string" || value.length > 16000)) throw Error("Invalid question input");
		if (cmd === "cancel") return this.cancel();
		if (form.note !== undefined) {
			if (cmd === "input" && value !== undefined) this.draftNote = value;
			else if (cmd === "save" || cmd === "keep") {
				if (cmd === "save") {
					if (this.draftNote?.trim()) q.notes[form.note] = this.draftNote.trim();
					else delete q.notes[form.note];
				}
				delete form.note;
				this.draftNote = undefined;
			} else throw Error("Finish editing the note first");
		} else if (/^step:\d+$/.test(cmd)) {
			const index = Number(cmd.slice(5));
			if (!form.questions[index]) throw Error("Unknown question");
			form.index = index;
			form.custom = false;
		} else if (/^option:\d+$/.test(cmd)) {
			const index = Number(cmd.slice(7));
			if (index > q.options.length) throw Error("Unknown option");
			form.custom = index === q.options.length;
			if (!form.custom || q.other) {
				q.selected = q.multi ? q.selected.includes(index) ? q.selected.filter(i => i !== index) : [...q.selected, index] : [index];
			}
		} else if (cmd === "input" && (form.custom || !q.options.length) && value !== undefined) {
			q.other = value.trim();
			q.selected = q.selected.filter(i => i !== q.options.length);
			if (q.other) q.selected = [...(q.multi ? q.selected : []), q.options.length];
		} else if (cmd === "note" && q.selected.length) {
			form.note = q.selected.at(-1)!;
			this.draftNote = q.notes[form.note] ?? "";
		} else if (cmd === "submit") {
			const replies = form.questions.map(question => ({ question: question.title, choices: choices(question) }));
			if (replies.some(reply => !reply.choices.length)) throw Error("Answer each question before submitting");
			this.complete = true;
			this.finish(JSON.stringify(replies));
			return;
		} else throw Error("Invalid question action");
		this.revision++;
		this.changed();
	}
}
