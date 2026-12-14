// The left gutter targets a row and the header's top band targets a column.
// The opposite frame on a body cell selects the complete table.
export async function selectTableFrame(page, table) {
	const cell = table.locator("tbody td:not([data-rich-gutter])").last();
	await cell.scrollIntoViewIfNeeded();
	const rect = await cell.boundingBox();
	await page.mouse.click(rect.x + rect.width - 3, rect.y + rect.height / 2);
	await table.locator("xpath=self::*[@data-table-selected]").waitFor();
}
