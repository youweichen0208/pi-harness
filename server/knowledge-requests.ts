export type KnowledgeSourceKind = "repository" | "knowledge";

export interface KnowledgeSource {
	id: string;
	kind: KnowledgeSourceKind;
	name: string;
	root: string;
}

export interface KnowledgeScope {
	requestCwd: string;
	workspaceId?: string;
	workspaceSourceIds: string[];
	sourceIds: string[];
	sources: KnowledgeSource[];
}

export interface KnowledgeEvidence {
	id: string;
	requestId: string;
	conversationId: string;
	requestCwd: string;
	workspaceId?: string;
	scopeSourceIds: string[];
	source: KnowledgeSource;
	path: string;
	startLine: number;
	endLine: number;
	fingerprint: string;
	/** Canonical root at issuance, including when the registered path is an alias. */
	canonicalRoot?: string;
	revision?: string;
	workingTree: "clean" | "modified" | "untracked" | "unknown";
}
