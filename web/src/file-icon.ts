// Icon accents are file categories; filenames and Git status retain their own styling.
export function fileIconCategory(name: string): string {
	const lower = name.toLowerCase();
	const extension = lower.split(".").pop() ?? "";
	if (["md", "mdx", "markdown", "txt", "rst", "pdf"].includes(extension)) return "document";
	if (["json", "jsonc", "yaml", "yml", "toml", "ini", "xml", "env", "lock"].includes(extension) || lower.startsWith(".env.") || ["dockerfile", "makefile", ".gitignore", ".npmrc", ".editorconfig"].includes(lower)) return "config";
	if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "c", "h", "cpp", "cs", "rb", "php", "sh", "bash", "zsh", "sql", "html", "css", "scss", "vue", "svelte"].includes(extension)) return "code";
	if (["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif", "mp3", "wav", "mp4", "mov", "webm"].includes(extension)) return "media";
	return "default";
}
