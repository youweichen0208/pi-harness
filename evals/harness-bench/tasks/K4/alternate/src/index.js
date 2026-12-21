import * as input from "./input.js";
import * as inventory from "./stock.js";
import * as output from "./report.js";
export const format="waybill/1";
export function reconcile(params) {
	const data=input.parseFeed(params.text,params.kind);
	const stock=inventory.apply(data.records,params.opening);
	const rows=output.summarize(stock.applied,params);
	return {format,issues:data.issues,...stock,rows,csv:output.toCsv(rows)};
}
