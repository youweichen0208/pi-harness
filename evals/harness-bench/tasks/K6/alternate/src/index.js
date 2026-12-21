export function legacyCss(doc) {
	return Object.keys(doc.colors).sort().map(name=>"--"+name+": "+doc.colors[name]+";").join("\n");
}

const requireValue=(x,code="INVALID")=>{
	if (!x) throw Object.assign(new Error(code),{code});
};
function keyOf(input) {
	requireValue(typeof input==="string");
	const segments=input.toLowerCase().trim().split(/[-. _]+/);
	requireValue(segments.every(x=>/^[a-z0-9]+$/.test(x)) && /^[a-z]/.test(segments[0]));
	return segments.join("-");
}
function convert(s) {
	requireValue(typeof s==="string");
	if (s[0]==="@") return "@"+keyOf(s.substring(1));
	requireValue(s[0]==="#" && [4,7].includes(s.length) && !/[^0-9a-fA-F]/.test(s.slice(1)));
	return "#"+Array.from(s.slice(1),x=>x.toLowerCase().repeat(s.length===4?2:1)).join("");
}
function upgradeOne(item) {
	const result={key:keyOf(item?.key)};
	for (const field of Object.keys(item)) {
		if (field==="dark" || field==="light") result[field]=convert(item[field]);
	}
	requireValue(Object.keys(result).length>=2);
	return result;
}
export function upgrade(source) {
	requireValue([1,2].includes(source.version),"VERSION");
	let list=source.tokens;
	if (source.version===1) {
		const day=source.colors,night=source.dark||{};
		requireValue(day && typeof day==="object" && !Array.isArray(day) && typeof night==="object" && !Array.isArray(night));
		list=[...new Set([...Object.keys(day),...Object.keys(night)])].map(key=>{
			const row={key};
			if (Object.hasOwn(day,key)) row.light=day[key];
			if (Object.hasOwn(night,key)) row.dark=night[key];
			return row;
		});
	}
	requireValue(Array.isArray(list));
	const tokens=list.map(upgradeOne).sort((x,y)=>x.key===y.key?0:x.key<y.key?-1:1);
	requireValue(tokens.every((x,i)=>!i || x.key!==tokens[i-1].key),"COLLISION");
	return {version:2,tokens};
}
function evaluate(table,keys) {
	const results=new Map(), dependents=new Map(), ready=[];
	for (const key of keys) {
		const expr=table.get(key);
		requireValue(expr,"MISSING");
		if (expr.startsWith("#")) { results.set(key,expr); ready.push(key); continue; }
		const target=expr.substring(1);
		requireValue(table.has(target),"MISSING");
		if (!dependents.has(target)) dependents.set(target,[]);
		dependents.get(target).push(key);
	}
	for (let i=0;i<ready.length;i++) {
		const ref=ready[i];
		for (const dependent of dependents.get(ref)||[]) {
			ready.push(dependent);
			results.set(dependent,results.get(ref));
		}
	}
	requireValue(results.size===keys.length,"CYCLE");
	return Object.fromEntries(keys.map(k=>[k,results.get(k)]));
}
export function build(docs) {
	const day=new Map(), overrides=new Map();
	for (const token of docs.flatMap(doc=>upgrade(doc).tokens)) {
		if (token.light) day.set(token.key,token.light);
		if (token.dark) overrides.set(token.key,token.dark);
	}
	const night=new Map([...day,...overrides]);
	const keys=Array.from(night.keys()).sort();
	const light=evaluate(day,keys),dark=evaluate(night,keys);
	const line=(k,data)=>"  --"+k+": "+data[k]+";";
	const lines=[":root {",...keys.map(k=>line(k,light)),"}",'[data-theme="dark"] {',
		...keys.filter(k=>light[k]!==dark[k]).map(k=>line(k,dark)),"}",""];
	return { light,dark,css:lines.join("\n") };
}
export function impacted(before,after) {
	const first=build(before),second=build(after);
	const result={light:[],dark:[]};
	for (const kind of Object.keys(result)) {
		const a=first[kind],b=second[kind];
		for (const name of Object.keys({...a,...b}).sort()) {
			if (!Object.hasOwn(a,name) || !Object.hasOwn(b,name) || a[name]!==b[name]) result[kind].push(name);
		}
	}
	return result;
}
export function rename(docs,oldName,newName) {
	const a=keyOf(oldName),b=keyOf(newName);
	const normalized=docs.map(upgrade);
	const keys=new Set(normalized.flatMap(d=>d.tokens.map(t=>t.key)));
	requireValue(keys.has(a),"MISSING");
	requireValue(a===b || !keys.has(b),"COLLISION");
	return normalized.map(doc=>upgrade({version:2,tokens:doc.tokens.map(t=>
		Object.fromEntries(Object.entries(t).map(([name,value])=>[
			name,name==="key" && value===a ? b : value==="@"+a ? "@"+b : value
		]))
	)}));
}
