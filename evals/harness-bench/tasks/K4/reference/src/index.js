import { parseFeed } from "./input.js";
import { apply } from "./stock.js";
import { summarize,toCsv } from "./report.js";
export const format = "waybill/1";
export function reconcile({text,kind,opening,from,to}) {
	const {records,issues} = parseFeed(text,kind);
	const result = apply(records,opening);
	const rows = summarize(result.applied,{from,to});
	return {format,issues,...result,rows,csv:toCsv(rows)};
}
