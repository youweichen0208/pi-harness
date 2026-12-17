import { PlanHistory } from "./PlanHistory";
import { OmpInteractive } from "./OmpInteractive";
import { ChatDisclosure, ChatFollowing, SearchReveal } from "./ChatDisclosure";
import { TurnLinks, useReviewTurns } from "../changes-context";
import { buildTranscript, streamTranscript } from "../chat-transcript";
import { useTranscriptViewport } from "./use-transcript-viewport";
import { Message } from "./Message";
import { asText } from "./MessageBody";
import { Fragment, memo, useMemo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { estimateMessageHeight } from "../lazy-window";
import { questionTitle } from "../question-markers";
import { isEmptyReply } from "../assistant-content";
import { ChatWelcome } from "./ChatWelcome";
import { UiIcon } from "./UiIcon";
import { ReplyActions } from "./ReplyActions";
import { turnChangeSummaries } from "../changes";
import { ChangeSummaryCard } from "./ChangeSummaryCard";
import { withoutRetiredPlans } from "../retired-plan";
import { ConversationWorkingStatus } from "./WorkingStatus";
import { goalEventText, goalCompletedText, groupGoalEvents } from "../goal-events";
import { FiArrowDown } from "react-icons/fi";
import type {
	PromptAttachment,
	ToolStatus,
	UiMessage,
	UiState,
} from "../types";
import type { PendingEcho, ReloadStatus } from "../use-chat";
import type { LiveToolOutput } from "../live-tool-output";
import { collectQuestionAttachments } from "../question-attachments";
import { repeatedUserMessages } from "../user-message-presentation";
import { repeatedAssistantErrors } from "../assistant-error-presentation";
import { messageTimeGaps } from "../time-gaps";
import { LazyMount } from "./LazyMount";
import { SearchBar } from "./SearchBar";
import { useT } from "../i18n";

const EMPTY_LIVE = new Map<string, LiveToolOutput>();
const EMPTY_STATUSES = new Map<string, ToolStatus>();
const NO_RELOADS: ReloadStatus[] = [];

interface MessageListProps {
	active?: boolean;
	welcomeKey: number;
	connected?: boolean;
	silenceNotified?: boolean;
	state: UiState;
	liveOutputs: ReadonlyMap<string, LiveToolOutput>;
	toolStatuses: ReadonlyMap<string, ToolStatus>;
	/** Edit-and-re-ask handler (forwarded to user message bubbles). */
	onEdit?: (
		messageId: string,
		text: string,
		attachments?: PromptAttachment[],
		options?: { entryId?: string; newSession?: boolean },
	) => void;
	onStop?: () => void;
	/** 是否默认展开思考全文。 */
	thinkingWrap?: boolean;
	/** 工具调用是否默认展开（设置面板开关；false = 默认折叠）。 */
	toolsWrap?: boolean;
	/** 乐观本地回显（见 ChatState.pendingEcho）——服务端确认前立即显示的
	 *  用户消息幻影气泡，与 state.conversationId 匹配时才渲染。 */
	pendingEcho?: PendingEcho | null;
	reloadEvents?: ReloadStatus[];
}

function ReloadEvent({ event }: { event: ReloadStatus }) {
	const t = useT();
	const errors = event.errors ?? [];
	const failed = event.phase === "done" && errors.length > 0;
	const summary = event.phase === "running" ? t("reloadRunning")
		: failed ? t("reloadPartial", { count: errors.length }) : t("reloadDone");
	const counts = event.extensions === undefined ? "" : t("reloadCounts", {
		extensions: event.extensions, skills: event.skills ?? 0, prompts: event.prompts ?? 0,
	});
	const duration = event.durationMs === undefined ? "" : ` · ${(event.durationMs / 1000).toFixed(1)}s`;
	const names = (items: string[]) => items.length > 8 ? `${items.slice(0, 8).join(", ")} +${items.length - 8}` : items.join(", ");
	const detail = event.resources ? [
		t("reloadExtensionList", { names: names(event.resources.extensions) || "—" }),
		t("reloadSkillList", { names: names(event.resources.skills) || "—" }),
		t("reloadPromptList", { names: names(event.resources.prompts) || "—" }),
	].join("\n") : "";
	return <div className={`reload-event${failed ? " failed" : ""}`} role="status" title={counts ? `${counts}${duration}\n${detail}` : undefined}>
		<div className="reload-command"><code>/reload</code></div>
		<div className="reload-event-line">
			<span className={event.phase === "running" ? "reload-dots" : "reload-mark"} aria-hidden="true">{event.phase === "running" ? <><i /><i /><i /></> : failed ? "!" : "✓"}</span>
			<span>{summary}{event.phase === "done" && counts ? ` · ${counts}${duration}` : duration}</span>
		</div>
		{failed && <details className="reload-errors"><summary>{t("reloadDetails")}</summary><ul>{errors.map((error, index) => <li key={`${error.path}-${index}`}><strong>{error.path || t("reloadGeneralError")}</strong><span>{error.message}</span></li>)}</ul></details>}
	</div>;
}

export const MessageList = memo(function MessageList(props: MessageListProps) {
	return <Conversation key={props.state.conversationId + ":" + props.state.sessionId} {...props} />;
} , (prev, next) => {
	if (prev.active === false && next.active === false && prev.state.conversationId === next.state.conversationId) return true;
	return Object.keys(next).every((key) => prev[key as keyof MessageListProps] === next[key as keyof MessageListProps]);
});

function Conversation({ state, welcomeKey, connected = true, silenceNotified = false, liveOutputs, toolStatuses, onEdit, onStop, thinkingWrap, toolsWrap, pendingEcho, reloadEvents = NO_RELOADS }: MessageListProps) {
	const t = useT();
	const projectedMessages = useMemo(() => withoutRetiredPlans(state.messages), [state.messages]);
	state = { ...state, messages: projectedMessages };
	const timeline = useMemo(() => {
		const events = [
			...reloadEvents.filter((event) => event.conversationId === state.conversationId).map((event) => ({ kind: "reload" as const, event })),
			...state.cwdEvents.filter((event) => event.cwd === state.cwd).map((event) => ({ kind: "cwd" as const, event })),
		].sort((a, b) => a.event.timestamp - b.event.timestamp);
		const items: ({ kind: "message"; message: UiMessage; index: number } | (typeof events)[number])[] = [];
		let next = 0;
		state.messages.forEach((message, index) => {
			while (next < events.length && events[next].event.timestamp <= (message.timestamp ?? 0)) items.push(events[next++]);
			items.push({ kind: "message", message, index });
		});
		while (next < events.length) items.push(events[next++]);
		return items;
	}, [state.messages, state.conversationId, state.cwd, state.cwdEvents, reloadEvents]);
	/** Persisted messages + the live in-progress assistant message (if any). */
	const messages = useMemo(() => (state.streamingMessage
		? [...state.messages, state.streamingMessage]
		: state.messages).filter(message => message.role !== "system"), [state.messages, state.streamingMessage]);
	const questionAttachments = useMemo(
		() => collectQuestionAttachments(state.messages),
		[state.messages],
	);
	const goalEvents = useMemo(() => groupGoalEvents(state.messages), [state.messages]);
	const timeGaps = useMemo(() => messageTimeGaps(state.messages), [state.messages]);
	const repeatedUsers = useMemo(() => repeatedUserMessages(state.messages), [state.messages]);
	const repeatedErrors = useMemo(() => repeatedAssistantErrors(state.messages, new Set(timeGaps.keys())), [state.messages, timeGaps]);
	/** Empty retries render nothing; repeated questions fold into the copy that is shown. */
	const emptyReplies = useMemo(() => new Set(state.messages.filter(isEmptyReply).map(message => message.id)), [state.messages]);

	const history = useMemo(() => {
		const barriers = new Set(timeGaps.keys());
		for (const [i, item] of timeline.entries()) if (item.kind === "message" && timeline[i - 1]?.kind !== "message") barriers.add(item.index);
		return buildTranscript(state.messages, barriers, state.activity?.agents, state.activity?.jobs);
	}, [state.messages, timeGaps, timeline, state.activity?.agents, state.activity?.jobs]);
	const model = useMemo(() => streamTranscript(history, state.streamingMessage), [history, state.streamingMessage]);
	const turns = useReviewTurns();
	const turnById = useMemo(() => new Map(turns.map(turn => [turn.id, turn])), [turns]);
	const summaries = useMemo(() => {
		const byOwner = new Map<string, typeof turns[number]>();
		if (!state.wiki) for (const [anchor, turn] of turnChangeSummaries(turns, state.isStreaming)) {
			byOwner.set(history.owners.get(anchor) ?? repeatedErrors.hidden.get(anchor) ?? anchor, turn);
		}
		return byOwner;
	}, [turns, history, repeatedErrors, state.isStreaming, state.wiki]);
	const current = model.current;
	// A completed tool does not end the run. Only the unbroken tail can still
	// absorb the next thought or call, even when its owner is an older message.
	const interaction = state.plan;
	const continuing = state.isStreaming && !interaction?.review && !interaction?.panel ? model.tail : undefined;
	const lastId = current.lastReply?.id;
	const lastOwner = lastId && (model.owners.get(lastId) ?? repeatedErrors.hidden.get(lastId) ?? lastId);
	const interactive = !state.isStreaming && !state.plan && connected && !state.tree?.verifying && !state.tree?.busy && !state.tree?.externallyModified;
	const visibleTimeline = state.streamingMessage?.content.length && !history.parts.has(state.streamingMessage.id)
		? [...timeline, { kind: "message" as const, message: state.streamingMessage, index: state.messages.length }] : timeline;
	// All user questions of the current conversation — the source for the
	// floating question-nav rail (memoized on the stable messages array).
	const questions = useMemo(() => {
		const qs: { id: string; text: string }[] = [];
		for (const m of state.messages) {
			if (m.role !== "user" || repeatedUsers.hidden.has(m.id) || goalEventText(m) || goalCompletedText(m)) continue;
			const text = questionTitle(m);
			if (!text) continue;
			qs.push({ id: m.id, text });
		}
		return qs;
	}, [state.messages, repeatedUsers]);

	/** Question ordinal by message id — each user question renders its own tag. */
	const qnIndex = useMemo(() => {
		const m = new Map<string, number>();
		questions.forEach((q, i) => m.set(q.id, i));
		return m;
	}, [questions]);

	const {
		choices, reveal, following, scrollRef, endRef, farFromBottom, scrollToBottom, searchOpen, closeSearch, ensureExpanded,
		onScroll, onWheelCapture, onPointerDown, onTouchStart, onTouchMove, storeHeight, attachEl, heightsRef,
		jumpTo, virtualOn, alwaysSet, pinned, hidden, activeIdx, positionedQuestions, markerGroups, railRef, navOpen, setNavOpen, many,
	} = useTranscriptViewport(state, messages, questions, liveOutputs, model.owners, model.toolOwners, repeatedErrors.hidden, lastOwner);

	return (
		<ChatDisclosure.Provider value={choices}><SearchReveal.Provider value={reveal}><ChatFollowing.Provider value={following}>
		<div className="messages-wrap">
			<div className="messages normal-chat-tools" ref={scrollRef} onScroll={onScroll} onWheelCapture={onWheelCapture} onPointerDown={onPointerDown} onTouchStart={onTouchStart} onTouchMove={onTouchMove}>
				{state.planParent && <PlanHistory key={state.conversationId} connected={connected} conversationId={state.conversationId} />}
				{timeline.length === 0 && !state.streamingMessage && !state.plan && <ChatWelcome key={welcomeKey} />}
				{visibleTimeline.map((item) => {
					if (item.kind === "reload") return <ReloadEvent key={`reload-${item.event.requestId}`} event={item.event} />;
					if (item.kind === "cwd") return <div key={`cwd-${item.event.timestamp}`} className="goal-event cwd-event" role="status"><UiIcon name="turn" /><span>{t("cwdSwitchEvent", { path: item.event.cwd.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~") })}</span></div>;
					const { message: m, index: i } = item;
					if (goalEvents.absorbed.has(m.id)) return null;
					const withGap = (content: ReactNode) => {
						const label = timeGaps.get(i);
						return label ? <Fragment key={m.id}><div className="time-gap" aria-label={t("timeGapAt", { time: label })} title={m.timestamp ? new Date(m.timestamp).toLocaleString() : undefined}><span>{label}</span></div>{content}</Fragment> : content;
					};
					const event = goalEvents.groups.get(m.id);
					if (event) return withGap(<div key={m.id} className={`goal-event ${event.kind}`} data-msg-id={m.id}>
						<span aria-hidden="true">{event.kind === "complete" ? "✓" : "◎"}</span><span>{t(event.kind === "complete" ? "goalEventComplete" : "goalEventSet", { text: event.text })}</span>
						{event.ids.length > 1 && <span className="goal-event-count">×{event.ids.length}</span>}
						{event.kind === "complete" && <details className="goal-event-details"><summary>{t("goalReviewDetails")}</summary><pre>{m.content.map(block => block.type === "text" ? block.text : "").join("\n")}</pre></details>}
						{event.ids.slice(1).map((id) => <span key={id} data-msg-id={id} />)}
					</div>);

					// Repeats keep an anchor so search and question jumps still land on the shown copy.
					if (repeatedUsers.hidden.has(m.id) || repeatedErrors.hidden.has(m.id) || emptyReplies.has(m.id) && m.id !== state.streamingMessage?.id) return <span key={m.id} data-msg-id={m.id} hidden />;
					if (model.owners.has(m.id) || m.role === "toolResult" || m.role === "system") return null;
					const from = model.turns.get(m.id);
					const currentTurn = from === history.current || from === current;
					const turn = currentTurn ? current : from;
					const user = turn?.user;
					const review = user && !state.wiki ? turnById.get(user.id) : undefined;
					const summary = summaries.get(m.id);
					const reply = turn?.lastReply;
					const endsTurn = reply && (model.owners.get(reply.id) ?? repeatedErrors.hidden.get(reply.id) ?? reply.id) === m.id;
					const live = state.streamingMessage?.id === m.id;
					const running = currentTurn && state.isStreaming;
					const qIdx = m.role === "user" ? qnIndex.get(m.id) : undefined;
					const show = live || !virtualOn || alwaysSet.has(m.id) || pinned.has(m.id) || !hidden.has(m.id);
					const parts = model.parts.get(m.id);
					const first = parts?.[0];
					const canAct = interactive && !m.archived && !user?.archived;
					return withGap(
						<LazyMount key={first?.kind === "work" ? first.slot : m.id} id={m.id} show={show} live={running && m.role === "assistant"}
							height={heightsRef.current.get(m.id) ?? estimateMessageHeight(m.role, m.customType)}
							containerRef={scrollRef} onMeasured={storeHeight} lazyRef={attachEl}>
							<TurnLinks turn={review}>
								<Message message={m} parts={parts} live={live} connected={connected}
									turnId={user?.id} latestWork={turn?.lastWork} currentTurn={currentTurn && !state.wiki}
									continuingWork={continuing?.owner === m.id ? continuing.key : undefined}
									todos={currentTurn ? state.activity?.todos ?? turn?.todos : turn?.todos}
									agents={currentTurn ? state.activity?.agents : undefined}
									agentOwners={currentTurn ? model.agentOwners : undefined}
									callOccurrences={currentTurn ? model.callOccurrences : undefined}
									qnIndex={qIdx} qnActive={qIdx !== undefined ? qIdx === activeIdx : undefined} onJump={jumpTo}
									liveOutputs={currentTurn ? liveOutputs : EMPTY_LIVE} toolStatuses={currentTurn ? toolStatuses : EMPTY_STATUSES}
									streaming={running} toolsWrap={toolsWrap} thinkingWrap={thinkingWrap} isLast={m.id === lastOwner}
									onEdit={canAct ? onEdit : undefined} conversationId={state.conversationId}
									questionAttachments={questionAttachments.get(m.id)} repeatCount={repeatedUsers.counts.get(m.id)}
									errorRepeatCount={repeatedErrors.counts.get(m.id)} questionsActive={!state.isStreaming && m.id === lastOwner}
									turnContinues={!endsTurn} canOpenSession={!!state.activity && !state.wiki} />
								{summary && <ChangeSummaryCard turn={summary} latest={currentTurn} />}
								{endsTurn && !running && reply && <ReplyActions message={reply} last={m.id === lastOwner}
									branch={canAct && !state.wiki && state.runtime?.ready ? state.conversationId : undefined}
									regenerate={canAct && user && onEdit ? () => {
										const text = user.questionText ?? user.content.map(b => asText(b)?.text ?? "").join("\n");
										onEdit(user.id, text, questionAttachments.get(user.id), { entryId: user.entryId });
									} : undefined} />}
							</TurnLinks>
						</LazyMount>
					);
				})}
				<div className="trailing-working"><ConversationWorkingStatus onStop={onStop} state={state} connected={connected} silenceNotified={silenceNotified} toolStatuses={toolStatuses} /></div>
				{/* 乐观本地回显：刚点发送、服务端确认（snapshot_delta 追加）之前，
				 *  立刻把用户刚输入的文字显示出来，避免等待服务端往返的空白期。
				 *  一旦真实消息落地（reducer 里 appended.length>0）就会清空 pendingEcho，
				 *  这里绝不会与随后的真实气泡重复显示。 */}
				{pendingEcho && pendingEcho.conversationId === state.conversationId && (
					<div className="msg msg-user pending-echo" data-role="user">
						<div className="msg-body">
							<div className="msg-text">{pendingEcho.text}</div>
						</div>
						<span className="pending-echo-tag" role="status">{t("sending")}</span>
					</div>
				)}
				{state.plan && !state.wiki && <OmpInteractive session={state.plan} conversationId={state.conversationId} connected={connected} />}
				{/* 贴底跟随的探测哨兵：被挤出视口即内容变高（见 IntersectionObserver）。 */}
				<div className="messages-end" ref={endRef} aria-hidden="true" />

			</div>
			{farFromBottom && (() => {
				const button = <button type="button" className="scroll-bottom" title={t("backToBottom")} aria-label={t("backToBottom")} onClick={scrollToBottom}><FiArrowDown aria-hidden="true" /></button>;
				const composer = scrollRef.current?.closest(".main")?.querySelector<HTMLElement>(":scope > .inputbar");
				return composer ? createPortal(button, composer) : button;
			})()}
			<SearchBar
				containerRef={scrollRef}
				messages={messages}
				open={searchOpen}
				onClose={closeSearch}
				onEnsureExpanded={ensureExpanded}
			/>
			{questions.length > 0 && (
				<div
					className={`qn-rail ${many ? "many" : ""} ${navOpen ? "open" : ""}`}
					ref={railRef}
					aria-label={t("questionNavTitle")}
					onPointerEnter={() => setNavOpen(true)}
					onPointerLeave={() => setNavOpen(false)}
					onFocusCapture={() => setNavOpen(true)}
				>
					{markerGroups.map((group) => {
						const q = positionedQuestions.find((question) => question.id === group.ids[0])!;
						return (
						<button
							type="button"
							key={group.ids.join(":")}
							className={`qn-bar ${group.ids.length > 1 ? "cluster" : ""} ${group.ids.includes(questions[activeIdx]?.id ?? "") ? "active" : ""}`}
							style={{ top: `${group.position * 100}%` }}
							aria-label={group.ids.length > 1 ? t("questionMarkerGroup", { n: group.ids.length }) : `${questions.indexOf(q) + 1}. ${q.text}`}
							onClick={() => { jumpTo(q.id); setNavOpen(false); }}
						>
							<span className="qn-bar-text">{questions.indexOf(q) + 1}. {q.text}</span>
						</button>
						);
					})}
					{many && (
						<div className="qn-list">
							{questions.map((q, i) => (
								<button
									type="button"
									key={q.id}
									className={`qn-list-item ${i === activeIdx ? "active" : ""}`}
									aria-label={`${i + 1}. ${q.text}`}
									onClick={() => { jumpTo(q.id); setNavOpen(false); }}
								>
									<span className="qn-list-idx">{i + 1}</span>
									<span className="qn-list-text">{q.text}</span>
								</button>
							))}
						</div>
					)}
				</div>
			)}
		</div>
		</ChatFollowing.Provider></SearchReveal.Provider></ChatDisclosure.Provider>
	);
}
