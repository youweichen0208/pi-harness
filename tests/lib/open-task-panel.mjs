// The Tasks tab shares the workspace file drawer on narrow screens.
export async function openTaskPanel(page, lang) {
	const toggle = page.locator('.workspace-files-toggle');
	if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
	const tab = page.getByRole('tab', { name: lang === 'zh' ? '任务' : 'Tasks', exact: true });
	await tab.click();
}

export async function expandExecution(page) {
	const heading = page.locator('.task-progress:visible .task-execution > .task-section-heading');
	if (await heading.getAttribute('aria-expanded') === 'false') await heading.click();
}
