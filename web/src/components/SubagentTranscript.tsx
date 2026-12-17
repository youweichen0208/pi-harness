import { memo, useMemo, useState } from "react";
import { thinkingText } from "../assistant-content";
import { buildTranscript } from "../chat-transcript";
import { executionText, useT } from "../i18n";
import type { UiMessage } from "../types";
import { ChatDisclosure } from "./ChatDisclosure";
import { Message } from "./Message";

export const ChildMessage = memo(function ChildMessage({ message }: { message: UiMessage }) {
	const t = useT();
	const role = message.role === "user" ? t("agentInstruction") : message.role === "assistant" ? t("agentReply")
		: message.role === "toolResult" ? executionText("agentToolResult") : message.role;
	const label = <>{role}{message.toolName && " · " + message.toolName}</>;
	const fold = (message.role === "user" || message.role === "toolResult") && message.content.some(b =>
		b.type === "text" && typeof b.text === "string" && (b.text.length > 120 || b.text.split("\n", 4).length >= 4));
	const body = message.content.map((b, i) => {
		if (b.type === "thinking") {
			if (b.redacted) return <p key={i}>{executionText("thinkingRedacted")}</p>;
			const text = thinkingText(b);
			return text && <details key={i}><summary>{executionText("waitThinking")}</summary><pre>{text}</pre></details>;
		}
		if (b.type === "toolCall" && typeof b.name === "string") return <p key={i}><code>{b.name}</code> {typeof b.argumentsText === "string" && b.argumentsText}</p>;
		if (b.type === "text" && typeof b.text === "string") return <p key={i}>{b.text}</p>;
		if (b.type === "image" && typeof b.dataUrl === "string") return <img key={i} src={b.dataUrl} alt={message.role} loading="lazy" />;
		if (b.type === "bash" && typeof b.command === "string") return <pre key={i}>{b.command}{"\n"}{typeof b.output === "string" && b.output}</pre>;
		if (b.type === "serverTool" && typeof b.preview === "string") return <pre key={i}>{b.preview}</pre>;
		return null;
	});
	return <div className="omp-subagent-msg">
		{fold ? <details className="agent-context"><summary>{label}</summary>{body}</details> : <><strong>{label}</strong>{body}</>}
		{message.errorMessage && <p role="alert">{message.errorMessage}</p>}
	</div>;
});

const empty: ReadonlyMap<string, never> = new Map<string, never>();
export const SubagentTranscript = memo(function SubagentTranscript({ messages, running, instruction }: { messages: UiMessage[]; running: boolean; instruction?: UiMessage }) {
	const [choices] = useState(() => new Map<string, boolean>());
	const model = useMemo(() => buildTranscript(messages), [messages]);
	const paired = new Set(Array.from(model.results.values(), match => match.result));
	// Reuse the chat renderer without the parent conversation ID, transport,
	// reply actions or interactive questions. An orphan result can begin a page.
	return <ChatDisclosure.Provider value={choices}>
		{messages.map(message => {
			if (message === instruction || paired.has(message) || model.owners.has(message.id)) return null;
			if (message.role === "user" || message.role === "toolResult") return <ChildMessage message={message} key={message.id} />;
			return <Message key={message.id} message={message} parts={model.parts.get(message.id)}
				toolStatuses={empty} liveOutputs={empty} callOccurrences={model.callOccurrences}
				turnContinues={message !== messages.at(-1)} streaming={running} />;
		})}
	</ChatDisclosure.Provider>;
});
