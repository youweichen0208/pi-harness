export function legacyCss(doc) {
	return Object.keys(doc.colors).sort().map(name=>"--"+name+": "+doc.colors[name]+";").join("\n");
}

function fail(code="INVALID") { throw Object.assign(Error(code),{code}); }
function normalize(name) {
	if (typeof name!=="string") fail();
	const value=name.trim().toLowerCase().replace(/[ _.-]+/g,"-");
	if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(value)) fail();
	return value;
}
function color(text) {
	if (typeof text!=="string") fail();
	if (text.startsWith("@")) return "@"+normalize(text.slice(1));
	if (!/^#([a-f\d]{3}|[a-f\d]{6})$/i.test(text)) fail();
	return (text.length===4 ? "#"+text.slice(1).replace(/./g,"$&$&") : text).toLowerCase();
}
const themes=["light","dark"];
function tokenList(doc) {
	if (doc.version===2 && Array.isArray(doc.tokens)) return doc.tokens;
	if (doc.version!==1) fail(doc.version===2 ? "INVALID" : "VERSION");
	const source=new Map();
	for (const [name,values] of [["light",doc.colors],["dark",doc.dark ?? {}]]) {
		if (!values || typeof values!=="object" || Array.isArray(values)) fail();
		for (const [key,v] of Object.entries(values)) {
			if (!source.has(key)) source.set(key,{key});
			source.get(key)[name]=v;
		}
	}
	return Array.from(source.values());
}
export function upgrade(doc) {
	const byName=new Map();
	for (const item of tokenList(doc)) {
		if (!item) fail();
		const key=normalize(item.key);
		if (byName.has(key)) fail("COLLISION");
		const token={key};
		for (const kind of themes) if (Object.hasOwn(item,kind)) token[kind]=color(item[kind]);
		if (!token.light && !token.dark) fail();
		byName.set(key,token);
	}
	return {version:2,tokens:[...byName.keys()].sort().map(key=>byName.get(key))};
}

function resolve(merged,theme) {
	const output=new Map();
	for (const top of merged.keys()) {
		const path=new Set();
		let key=top, value;
		while (true) {
			if (output.has(key)) { value=output.get(key); break; }
			if (path.has(key)) fail("CYCLE");
			path.add(key);
			const item=merged.get(key);
			if (!item?.light) fail("MISSING");
			value=item[theme] ?? item.light;
			if (!value.startsWith("@")) break;
			key=value.slice(1);
		}
		for (const name of path) output.set(name,value);
	}
	return Object.fromEntries(output);
}
function block(name,rows,other) {
	let css=name+" {\n";
	for (const key of Object.keys(rows).sort()) {
		if (other?.[key]!==rows[key]) css+="  --"+key+": "+rows[key]+";\n";
	}
	return css+"}\n";
}
export function build(docs) {
	const merged=new Map();
	for (const doc of docs) for (const row of upgrade(doc).tokens) {
		merged.set(row.key,{...merged.get(row.key),...row});
	}
	const light=resolve(merged,"light"), dark=resolve(merged,"dark");
	const css=block(":root",light)+block('[data-theme="dark"]',dark,light);
	return {light,dark,css};
}
export function impacted(before,after) {
	const left=build(before), right=build(after);
	const keys=[...new Set(Object.keys(left.light).concat(Object.keys(right.light)))].sort();
	const changed=theme=>keys.filter(k=>left[theme][k]!==right[theme][k]);
	return {light:changed("light"),dark:changed("dark")};
}
export function rename(docs,oldName,newName) {
	const source=docs.map(upgrade), from=normalize(oldName), to=normalize(newName);
	const all=source.flatMap(doc=>doc.tokens);
	if (!all.some(t=>t.key===from)) fail("MISSING");
	if (from!==to && all.some(t=>t.key===to)) fail("COLLISION");
	for (const row of all) {
		if (row.key===from) row.key=to;
		for (const theme of themes) if (row[theme]==="@"+from) row[theme]="@"+to;
	}
	return source.map(upgrade);
}
