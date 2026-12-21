export function fileLabel(asset) {
	return asset.name + " · " + asset.size + " B";
}

export async function openLibrary(directory) {
	throw new Error("No storage backend yet");
}
