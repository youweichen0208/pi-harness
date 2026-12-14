/** Shared by the server and composer. This module must remain browser-safe. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const extensions = new Map([
	["audio/wav", "wav"], ["audio/mpeg", "mp3"], ["audio/mp4", "m4a"], ["audio/aac", "aac"],
	["audio/flac", "flac"], ["audio/ogg", "ogg"], ["audio/opus", "opus"], ["audio/webm", "webm"],
	["audio/pcm", "pcm"], ["audio/aiff", "aiff"], ["audio/x-caf", "caf"], ["audio/x-ms-wma", "wma"],
]);
const aliases = new Map([
	["audio/x-wav", "audio/wav"], ["audio/wave", "audio/wav"], ["audio/vnd.wave", "audio/wav"], ["audio/mp3", "audio/mpeg"],
	["audio/x-m4a", "audio/mp4"], ["audio/m4a", "audio/mp4"], ["audio/x-flac", "audio/flac"], ["audio/x-aiff", "audio/aiff"],
]);
const types = new Map([...extensions].map(([mime, ext]) => [ext, mime]));
types.set("oga", "audio/ogg");
types.set("aif", "audio/aiff");
types.set("opus", "audio/ogg");
// A WebM upload can also be video. Preserve the audio distinction in the
// file reference because OMP's persisted file tag has no MIME attribute.
types.delete("webm");

export function audioFormat(value: unknown) {
	if (typeof value !== "string") return;
	const raw = value.split(";", 1)[0].trim().toLowerCase();
	const mimeType = aliases.get(raw) ?? raw;
	const extension = extensions.get(mimeType);
	if (extension) return { mimeType, extension };
}

export function uploadAudioType(name: string) {
	if (/\.audio\.webm$/i.test(name)) return "audio/webm";
	const ext = /\.([^.\\/]+)$/.exec(name)?.[1];
	return ext && types.get(ext.toLowerCase());
}

/** Preserve a recognizable extension even after the upload filename cap. */
export function uploadFileName(name: string, mimeType?: string) {
	const known = uploadAudioType(name);
	const audio = audioFormat(known || mimeType);
	if (!audio || (known && name.length <= 80)) return name;
	const suffix = audio.mimeType === "audio/webm" ? ".audio.webm" : "." + audio.extension;
	const stem = name.replace(/(?:\.audio)?\.webm$/i, "");
	return stem.slice(0, 80 - suffix.length) + suffix;
}
