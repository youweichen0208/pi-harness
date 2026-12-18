#!/usr/bin/env node
// Runs before build. Never use dist as proof that an old server import is valid.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { isBuiltin, createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve as resolveImport } from "import-meta-resolve";
import ts from "typescript";
import { parse } from "yaml";

// Restrict this to discontinued wire operations. Protocol tests may deliberately
// send malformed inputs, old history records, or provider-specific event types.
const retired = new Set([
	"recall_queue", "pi_goal", "pi_stream_settings", "pi_prediction", "pi_prediction_result", "pi_audio", "pi_audio_event",
	"pi_btw_history", "pi_session_preview", "pi_session_preview_result", "pi_activity_open",
	"set_handoff", "load_handoff_history", "recover_handoff_input", "trace_get", "trace_result", "trace_chain_export",
	"list_models_config", "models_config", "save_model_config", "sync_model_sources", "fetch_models", "refresh_provider_models",
	"list_providers", "providers_status", "clone_provider", "set_provider_api_key", "clear_provider_api_key", "provider_auth",
	"get_image_models", "image_models", "set_thinking_mode", "check_component_updates", "update_component", "component_updates",
	"native_mcp_request", "native_mcp_result", "extensions_reload", "agent_silence", "retry_silent_prompt", "cancel_recovery",
]);

const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile() === true;
const read = path => readFileSync(path, "utf8");

function* sources(dir, pattern = /\.[cm]?[jt]sx?$/) {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, e.name);
		if (e.isDirectory() && !["scratch", "node_modules"].includes(e.name)) yield* sources(path, pattern);
		else if (e.isFile() && pattern.test(e.name)) yield path;
	}
}

function retiredKernel(specifier) {
	const path = specifier.replaceAll("\\", "/").split("?")[0];
	return path === "#omp-runtime" || /(?:^|\/)(?:@oh-my-pi|server\/omp)(?:\/|$)/i.test(path)
		|| /(?:^|\/)(?:ensure-omp|omp-[\w.-]+|remove-omp-fixture|bundle-omp)\.[\w.]+$/i.test(path)
		|| /(?:^|\/)omp\/[\w-]+\.[cm]?[jt]s$/i.test(path);
}

function moduleSpecifier(node) {
	const parent = node.parent;
	return (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) && parent.moduleSpecifier === node
		|| ts.isCallExpression(parent) && parent.arguments[0] === node &&
			["import", "require", "require.resolve", "import.meta.resolve"].includes(parent.expression.getText())
		|| ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)
		|| ts.isNewExpression(parent) && parent.expression.getText() === "URL" && parent.arguments?.[0] === node;
}

function validModule(root, file, specifier, commonJS) {
	if (retiredKernel(specifier)) return false;
	// This also rejects private files reached via a relative node_modules path.
	const name = specifier.replaceAll("\\", "/");
	if (/(?:^|\/)@mariozechner\/pi(?:-|$)/.test(name)
		|| /(?:^|\/)node_modules\/@earendil-works\/pi-/.test(name)
		|| /^@earendil-works\/pi-[^/]+\/(?:src|dist|node_modules)(?:\/|$)/.test(name)) return false;
	if (isBuiltin(specifier)) return true;
	if (specifier.startsWith(".")) {
		const path = resolve(dirname(file), specifier);
		const output = relative(join(root, "dist"), path);
		if (output.startsWith("server" + sep)) return isFile(join(root, output.replace(/\.js$/, ".ts")));
		if (isFile(path)) return true;
		if (/\.[cm]?jsx?$/.test(file)) return false;
	}
	// TS tests import source with NodeNext .js specifiers and may import
	// types-only packages. Plain JS must have a real module at runtime.
	if (!commonJS && /\.[cm]?tsx?$/.test(file)) {
		return !!ts.resolveModuleName(specifier, file, { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys).resolvedModule;
	}
	try {
		const resolved = commonJS ? createRequire(file).resolve(specifier) : fileURLToPath(resolveImport(specifier, pathToFileURL(file).href));
		return isFile(resolved);
	} catch { return false; }
}

export function checkTestIntegrity(root) {
	const errors = [];
	function checkRuntime(file, body) {
		const retired = /(?:\bPI_(?:WEB_)?OMP[_A-Z]*\b|#omp-runtime|@oh-my-pi\/|bundleOmp\b|(?:bundle-omp|ensure-omp)\.mjs|omp-runtime\.lock\.json|\b(?:test:omp-|check:omp-))/i;
		if (retired.test(body)) errors.push(file + ": retired runtime dependency");
	}
	for (const file of ["package.json", "Dockerfile", "docker-compose.yml", "electron-builder.yml"]) {
		if (isFile(join(root, file))) checkRuntime(file, read(join(root, file)));
	}
	for (const dir of ["build", "deploy", "tests"]) {
		const path = join(root, dir);
		if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) continue;
		const pattern = dir === "tests" ? /\.(?:ps1|sh|cmd|bat)$/i : /\.(?:[cm]?js|ps1|sh|xml|plist|service|conf)$/i;
		for (const target of sources(path, pattern)) checkRuntime(relative(root, target).split(sep).join("/"), read(target));
	}
	const scripts = JSON.parse(read(join(root, "package.json"))).scripts;
	function invokes(command, pattern, visited = new Set()) {
		if (pattern.test(command)) return true;
		for (const [, name] of command.matchAll(/\bnpm (?:run(?:-script)?\s+)?([\w:.-]+)/g)) {
			if (visited.has(name) || !Object.hasOwn(scripts, name)) continue;
			visited.add(name);
			for (const hook of ["pre" + name, name, "post" + name]) {
				if (Object.hasOwn(scripts, hook) && invokes(scripts[hook], pattern, visited)) return true;
			}
		}
		return false;
	}
	function requireOffline(source, command, where) {
		if (invokes(command, /--claude-settings|--live-model\b|\btest:pi-live\b|pi-live-workbench-test\.mjs/)) {
			errors.push(source + ": live model invocation in " + where);
		}
		if (invokes(command, /--microphone\b/)) errors.push(source + ": physical microphone in " + where);
	}
	const entry = (file, name) => {
		if (!isFile(join(root, name))) errors.push(`${file}: missing entry ${name}`);
	};
	function commands(file, command) {
		for (const [, path] of command.matchAll(/(?:^|[\s"'])(?:\.\/)?(tests\/[\w./-]+\.(?:[mc]?[jt]sx?|ps1))\b/g)) entry(file, path);
		for (const [, name] of command.matchAll(/\bnpm run(?:-script)?\s+([\w][\w:.-]*)\b/g)) {
			if (!Object.hasOwn(scripts, name)) errors.push(`${file}: missing npm script ${name}`);
		}
	}
	for (const [name, command] of Object.entries(scripts)) commands("package.json#" + name, command);
	for (const name of ["test", "test:unit", "test:smoke", "test:pi-contract", "test:pi-browser", "test:context-eval", "test:pi-desktop"]) {
		if (Object.hasOwn(scripts, name)) requireOffline("package.json#" + name, "npm run " + name, "offline defaults");
	}
	const workflows = join(root, ".github/workflows");
	for (const name of readdirSync(workflows).filter(n => /\.ya?ml$/.test(n))) {
		const body = read(join(workflows, name));
		checkRuntime(name, body);
		const workflow = parse(body);
		for (const job of Object.values(workflow.jobs)) for (const step of job.steps ?? []) {
			if (!step.run) continue;
			commands(name, step.run);
			requireOffline(name, step.run, "CI");
		}
	}

	// Check the source tree too. Stale dist files and a package alias can
	// otherwise mask an accidental return to the retired kernel.
	for (const dir of ["server", "web/src", "electron", "dev", "scripts", "build", "bin", "runtime"]) {
		const path = join(root, dir);
		if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) continue;
		for (const target of sources(path)) {
			const body = read(target);
			if (!/(?:\bomp\b|@oh-my-pi)/i.test(body)) continue;
			const source = ts.createSourceFile(target, body, ts.ScriptTarget.Latest, true);
			function inspect(node) {
				if (ts.isStringLiteralLike(node) && moduleSpecifier(node) && retiredKernel(node.text)) {
					errors.push(relative(root, target).split(sep).join("/") + ": retired kernel import " + node.text);
				}
				ts.forEachChild(node, inspect);
			}
			inspect(source);
		}
	}

	let files = 0, smoke = 0;
	const defaults = new Set();
	for (const path of sources(join(root, "tests"))) {
		files++;
		const file = relative(root, path).split(sep).join("/");
		const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
		const error = (node, message) => errors.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${message}`);
		for (const d of source.parseDiagnostics) errors.push(`${file}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
		function visit(node) {
			if (file === "tests/run-smoke.mjs" && ts.isVariableDeclaration(node) && node.name.text === "ALL" && ts.isArrayLiteralExpression(node.initializer)) {
				for (const item of node.initializer.elements) {
					const name = item.text;
					if (!ts.isStringLiteralLike(item) || !/^[\w-]+$/.test(name) || defaults.has(name) || /(?:^|-)live(?:-|$)/.test(name)) {
						error(item, "invalid, repeated or live smoke default " + item.getText(source)); continue;
					}
					defaults.add(name);
					entry(file, `tests/${name}.mjs`); smoke++;
				}
			}
			if (ts.isPropertyAssignment(node) && node.name.text === "executablePath" && ts.isBinaryExpression(node.initializer)) {
				const { left, operatorToken, right } = node.initializer;
				if ([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(operatorToken.kind)
					&& ts.isIdentifier(left) && left.text === "CHROME_PATH"
					&& ts.isCallExpression(right) && right.expression.getText(source) === "chromium.executablePath") {
					error(node, "pass CHROME_PATH directly so Playwright can select its headless shell");
				}
			}
			if (ts.isPropertyAssignment(node) && node.name.text === "type" && ts.isStringLiteralLike(node.initializer)
				&& /^terminal_(create|input|resize|replay|kill|rename|output|exit|list)$/.test(node.initializer.text)
				&& node.parent.properties.some(property => property.name?.text === "conversationId")) {
				error(node, node.initializer.text + " must use workspaceId instead of conversationId");
			}
			if (ts.isPropertyAssignment(node) && ["piConfigured", "taskProgress", "omp"].includes(node.name.text)) {
				error(node, "retired snapshot field " + node.name.text);
			}
			if (ts.isPropertyAccessExpression(node) && ["piConfigured", "taskProgress", "omp"].includes(node.name.text)) {
				error(node, "retired snapshot field " + node.name.text);
			}
			if (ts.isCallExpression(node) && /(?:^|\.)(?:writeFileSync|writeFile)$/.test(node.expression.getText(source))) {
				const target = node.arguments[0];
				if (target && /(?:^|[/\\"'])models\.json["'\x60]\s*\)*$/.test(target.getText(source))) {
					const block = node.parent.parent;
					const guarded = file === "tests/lib/pi-profile.mjs" && ts.isBlock(block)
						&& ts.isFunctionDeclaration(block.parent) && block.parent.name?.text === "writeProfile"
						&& target.getText(source) === 'join(agentDir, "models.json")'
						&& block.statements.some(stmt => stmt.end < node.getStart(source)
							&& ts.isExpressionStatement(stmt) && stmt.expression.getText(source) === "isolatedDirectory(agentDir)");
					if (!guarded) error(node, "write models.json only through the isolated Pi fixture");
				}
			}
			if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateTail(node) || ts.isTemplateMiddle(node)) {
				const parent = node.parent;
				if (/\/api\/(?:extensions|system-prompt)(?:[/?#]|$)/.test(node.text)) {
					error(node, "retired HTTP endpoint " + node.text.slice(0, 120));
				}
				if (/(?:^|[\s,>+~(])(?:\.(?:view-switch|global-new-chat|dd-update|workspace-group-manager|workspace-group-actions|workspace-outside|wiki-chat-toggle|fp-modal|fp-save-state|thinking-segments|tree-hidden-toggle|project-chevron|fp-rich-toolbar)\b|\.scratch-head\s+\.primary\b|(?:button)?\.plugin-tab\b|\.setup-modal\s+\.modal-close\b)/.test(node.text)) {
					error(node, "retired selector " + node.text.slice(0, 120));
				}
				const imported = moduleSpecifier(node) && (!ts.isNewExpression(parent) || retiredKernel(node.text));
				if (imported && !validModule(root, path, node.text, ts.isCallExpression(parent) && parent.expression.getText(source) === "require")) error(node, "unresolved or retired import " + node.text);
				const dispatch = ts.isCaseClause(parent) ? parent.parent.parent.expression : undefined;
				if ((retired.has(node.text) || node.text.startsWith("omp_")) && (
					ts.isPropertyAssignment(parent) && parent.name.text === "type" ||
					dispatch && ts.isPropertyAccessExpression(dispatch) && dispatch.name.text === "type" ||
					ts.isBinaryExpression(parent) && [parent.left, parent.right].some(op => ts.isPropertyAccessExpression(op) && op.name.text === "type")
				)) error(node, "retired message " + node.text);
			}
			ts.forEachChild(node, visit);
		}
		visit(source);
	}
	if (!smoke) errors.push("tests/run-smoke.mjs: missing smoke defaults");
	return { errors, files, smoke };
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
	const { errors, files, smoke } = checkTestIntegrity(dirname(dirname(script)));
	for (const message of errors) console.error(message);
	console.log(`Checked ${files} test files, ${smoke} smoke defaults, npm and CI entries. ${errors.length} errors.`);
	if (errors.length) process.exitCode = 1;
}
