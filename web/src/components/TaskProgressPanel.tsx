import { FiClipboard } from "react-icons/fi";
import { BackgroundList, TodoList } from "./TaskLists";
import type { BackgroundCommand, EngineeringTodo, UiMessage } from "../types";
import { useT } from "../i18n";

interface Props {
	engineeringTodo?: EngineeringTodo | null;
	engineeringRequestId?: string | null;
	backgroundCommands?: BackgroundCommand[];
	messages: UiMessage[];
}

export function TaskProgressPanel({ engineeringTodo, engineeringRequestId, backgroundCommands, messages }: Props) {
	const t = useT();
	const commands = backgroundCommands?.filter(command => {
		if (command.state === "background") return true;
		if (command.detachedAt === undefined || command.state === "foreground") return false;
		return command.engineeringTaskId ? command.engineeringTaskId === engineeringTodo?.taskId
			: !engineeringTodo && !!engineeringRequestId && command.originatingUserEntryId === engineeringRequestId;
	});
	const todo = engineeringTodo?.items.length ? engineeringTodo : null;
	return <div className="task-progress task-sections" tabIndex={-1} aria-label={t("taskProgress")}>
		<div className="task-sections-scroll">
			{!todo && !commands?.length && <div className="task-panel-empty">
				<FiClipboard aria-hidden="true" />
				<strong>{t("taskPanelEmpty")}</strong>
				<p>{t("taskPanelEmptyHint")}</p>
			</div>}
			{todo && <TodoList key={todo.taskId} list={todo} />}
			{!!commands?.length && <BackgroundList commands={commands} messages={messages} />}
		</div>
	</div>;
}
