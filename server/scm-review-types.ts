/** HTTP only. A review is tied to one foreground workspace, branch and index. */
export interface ReviewFile {
	path: string;
	staged: boolean;
	unstaged: boolean;
	conflict: boolean;
}

export interface ReviewInfo {
	branch: string;
	head: string;
	subject: string;
	files: ReviewFile[];
	revision: string;
	outsideStaged: boolean;
	repository?: string;
	defaultBase?: string;
	published: boolean;
}

export type ReviewCommand =
	| { action: "info" }
	| { action: "stage" | "unstage"; revision: string; path?: string }
	| { action: "commit"; revision: string; message: string; scope: "all" | "staged" }
	| { action: "create-pr"; head: string; branch: string; repository: string; base: string; title: string; body: string; draft: boolean; push: boolean };

export interface ReviewResult {
	info?: ReviewInfo;
	commit?: string;
	url?: string;
	existing?: boolean;
	pushed?: boolean;
	error?: string;
}
