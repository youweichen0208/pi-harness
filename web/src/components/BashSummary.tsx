/** Render the supplied purpose as text. The command stays intact for details and copying. */
export function BashSummary({ command, description, className }: { command: string; description?: string; className?: string }) {
	return <span className={className} title={description ?? command}>{description ?? command}</span>;
}
