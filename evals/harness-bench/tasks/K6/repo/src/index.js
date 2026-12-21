export function legacyCss(doc) {
	return Object.keys(doc.colors).sort().map(name=>"--"+name+": "+doc.colors[name]+";").join("\n");
}
