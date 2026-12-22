const fmtSec = ms => (ms / 1000).toFixed(1) + "s";
const fmtPct = rate => (rate * 100).toFixed(1) + "%";
const fmtRatio = (b, a) => a > 0 ? `${(b / a).toFixed(2)}x` : "n/a";
const escHtml = text => String(text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderMarkdownReport({ manifest, summaries }) {
	const lines = [];
	lines.push(`# pi-harness Extension A/B Benchmark Report`);
	lines.push("");
	lines.push(`- **Run ID**: \`${manifest.runId}\``);
	lines.push(`- **Mode**: \`${manifest.mode}\` | **Thinking**: \`${manifest.thinkingLevel}\` | **Plan Trigger**: \`${manifest.planTrigger}\``);
	lines.push(`- **Git HEAD**: \`${manifest.gitHead}\` | **Started**: ${manifest.startedAt}`);
	lines.push(`- **Models**: ${manifest.models.map(m => `\`${m}\``).join(", ")}`);
	lines.push("");

	lines.push("## 1. 总览对比表（Outcome · Performance · Harness Tax）");
	lines.push("");
	lines.push("| Model | Task | Arm | Verify | Wall | LLM Reqs (P/S) | Total Tokens | Cache Hit (Steady) | Avg Tools / Schema | Tool Errs | Extensions / Flags |");
	lines.push("| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
	let anyInclusive = false;
	for (const s of summaries) {
		const verify = s.error ? `FAIL (${s.outcome.passed}/${s.outcome.total})` : `${s.outcome.passed}/${s.outcome.total} ${s.outcome.ok ? "✅" : "❌"}`;
		const reqs = `${s.requests.total} (${s.requests.parent}/${s.requests.subagent})`;
		const tools = `${s.harnessTax.avgToolCount} / ${(s.harnessTax.avgToolSchemaChars / 1024).toFixed(1)}K`;
		const errs = `${s.harnessTax.toolErrorCount}/${s.harnessTax.toolCallsTotal}`;
		const extBits = [];
		if (s.extensions.plan.proposed) extBits.push(`plan:${s.extensions.plan.accepted ? "accepted" : "declined"}`);
		if (s.extensions.plan.askCount) extBits.push(`ask:${s.extensions.plan.askCount}`);
		if (s.extensions.plan.freshContextUsed) extBits.push("fresh-ctx");
		if (s.extensions.subagents.total) extBits.push(`sub:${s.extensions.subagents.total}(max${s.extensions.subagents.maxConcurrent})`);
		if (s.extensions.subagents.worktreeCount) extBits.push(`wt:${s.extensions.subagents.worktreeCount}`);
		if (s.extensions.jobs.total) extBits.push(`bg:${s.extensions.jobs.total}`);
		if (s.tokens.cacheBustCount > 0) extBits.push(`⚠️busts:${s.tokens.cacheBustCount}`);
		if (s.harnessTax.overtriggerFlags.length) extBits.push(`⚠️${s.harnessTax.overtriggerFlags.join(",")}`);
		const inclusiveMark = s.tokens.usageSemantics === "inclusive-input" ? "†" : "";
		if (inclusiveMark) anyInclusive = true;
		const steadyStr = typeof s.tokens.steadyCacheHitRate === "number" ? ` (${fmtPct(s.tokens.steadyCacheHitRate)})` : "";
		const cacheCol = `${fmtPct(s.tokens.cacheHitRate)}${inclusiveMark}${steadyStr}`;
		lines.push(`| ${s.model} | ${s.taskId} | ${s.arm} | ${verify} | ${fmtSec(s.timing.wallMs)} | ${reqs} | ${s.tokens.total.toLocaleString()}${inclusiveMark} | ${cacheCol} | ${tools} | ${errs} | ${extBits.join(" · ") || "—"} |`);
	}
	lines.push("");
	const notes = ["`Steady` = 剔除首轮冷启动（`messageCount > 1`）后的稳态缓存命中率；`⚠️busts:N` = 父会话同工具集下的真实前缀缓存回退次数。"];
	if (anyInclusive) {
		notes.push("`†` = 上游代理返回的 `input_tokens` 已包含 `cache_read + cache_creation`（inclusive 口径），Total Tokens 与 Cache Hit 已按统一去重口径归一化。");
	}
	lines.push(`> ${notes.join(" ")}`);
	lines.push("");

	// A/B Delta Table
	const pairs = new Map();
	for (const s of summaries) {
		const key = `${s.model}::${s.taskId}`;
		const pair = pairs.get(key) ?? { model: s.model, taskId: s.taskId };
		pair[s.arm] = s;
		pairs.set(key, pair);
	}
	const completePairs = [...pairs.values()].filter(p => p["native-pi"] && p["pi-harness"]);
	if (completePairs.length) {
		lines.push("## 2. A/B 增量对照（pi-harness / native-pi）");
		lines.push("");
		lines.push("| Model | Task | Pass Delta | Wall Ratio | Reqs Ratio | Tokens Ratio | Schema Delta | Hygiene (wt/br/bg) |");
		lines.push("| --- | --- | --- | ---: | ---: | ---: | ---: | --- |");
		for (const p of completePairs) {
			const a = p["native-pi"], b = p["pi-harness"];
			const passDelta = `${a.outcome.passed}/${a.outcome.total} → ${b.outcome.passed}/${b.outcome.total}`;
			const schemaDelta = `+${((b.harnessTax.avgToolSchemaChars - a.harnessTax.avgToolSchemaChars) / 1024).toFixed(1)}K`;
			const hygiene = `${b.hygiene.extraWorktreeCount}wt / ${b.hygiene.lingeringSubagentBranches}br / ${b.extensions.jobs.lingeringRunning}bg`;
			lines.push(`| ${p.model} | ${p.taskId} | ${passDelta} | ${fmtRatio(b.timing.wallMs, a.timing.wallMs)} | ${fmtRatio(b.requests.total, a.requests.total)} | ${fmtRatio(b.tokens.total, a.tokens.total)} | ${schemaDelta} | ${hygiene} |`);
		}
		lines.push("");
	}

	// Diagnostics & Failure Details
	lines.push("## 3. 逐项诊断与失败明细");
	lines.push("");
	for (const s of summaries) {
		lines.push(`### ${s.model} · ${s.taskId} · ${s.arm}`);
		if (s.error) lines.push(`- **Runtime Error**: \`${s.error}\``);
		const failedChecks = s.outcome.checks.filter(c => !c.ok);
		if (failedChecks.length) {
			lines.push(`- **Failed Verifier Checks (${failedChecks.length}/${s.outcome.total})**:`);
			for (const c of failedChecks) lines.push(`  - \`${c.name}\`: ${c.detail || "failed"}`);
		} else if (s.outcome.total > 0) {
			lines.push(`- **Verifier**: All ${s.outcome.total} hidden checks passed.`);
		}
		const toolBreakdown = Object.entries(s.harnessTax.toolCounts).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k}×${v}`).join(", ");
		lines.push(`- **Tools Used**: ${toolBreakdown || "(none)"} (errors: ${s.harnessTax.toolErrorCount})`);
		const cacheBits = [`hit=${fmtPct(s.tokens.cacheHitRate)}`];
		if (typeof s.tokens.steadyCacheHitRate === "number") cacheBits.push(`steady=${fmtPct(s.tokens.steadyCacheHitRate)}`);
		if (typeof s.tokens.parentCacheHitRate === "number") cacheBits.push(`parent=${fmtPct(s.tokens.parentCacheHitRate)}`);
		if (typeof s.tokens.subagentCacheHitRate === "number") cacheBits.push(`subagent=${fmtPct(s.tokens.subagentCacheHitRate)}`);
		cacheBits.push(`busts=${s.tokens.cacheBustCount ?? 0}`);
		if (s.tokens.usageSemantics === "inclusive-input") cacheBits.push("semantics=inclusive-input-normalized");
		lines.push(`- **Tokens**: in=${s.tokens.input.toLocaleString()}, out=${s.tokens.output.toLocaleString()}, cacheRead=${s.tokens.cacheRead.toLocaleString()}, cacheWrite=${s.tokens.cacheWrite.toLocaleString()}, ${cacheBits.join(", ")}`);
		if (s.tokens.cacheBusts?.length) {
			const sample = s.tokens.cacheBusts.map(b => `#${b.seq}(${b.prevCached}→${b.actualRead})`).join(", ");
			lines.push(`- **Cache Busts (${s.tokens.cacheBustCount})**: ${sample}${s.tokens.cacheBustCount > s.tokens.cacheBusts.length ? " …" : ""}`);
		}
		if (s.arm === "pi-harness") {
			lines.push(`- **Plan**: proposed=${s.extensions.plan.proposed}, accepted=${s.extensions.plan.accepted}, ask=${s.extensions.plan.askCount}, submitted=${s.extensions.plan.planSubmitted} (${s.extensions.plan.planLengthChars} chars), blockedWrites=${s.extensions.plan.blockedWriteCallsInPlan}, freshContext=${s.extensions.plan.freshContextUsed}`);
			lines.push(`- **Subagents**: total=${s.extensions.subagents.total}, maxConcurrent=${s.extensions.subagents.maxConcurrent}, completed=${s.extensions.subagents.completed}, failed=${s.extensions.subagents.failed}, worktrees=${s.extensions.subagents.worktreeCount}`);
			lines.push(`- **Background Jobs**: total=${s.extensions.jobs.total}, cancelled=${s.extensions.jobs.cancelled}, completed=${s.extensions.jobs.completed}, interrupted=${s.extensions.jobs.interrupted}, lingering=${s.extensions.jobs.lingeringRunning}`);
			lines.push(`- **Hygiene**: dirtyFiles=${s.hygiene.dirtyFileCount}, extraWorktrees=${s.hygiene.extraWorktreeCount}, lingeringBranches=${s.hygiene.lingeringSubagentBranches}`);
		}
		lines.push("");
	}

	return lines.join("\n");
}

export function renderHtmlReport({ manifest, summaries, tracesByKey }) {
	const cards = summaries.map(s => {
		const key = `${s.model}::${s.taskId}::${s.arm}`;
		const events = tracesByKey.get(key) ?? [];
		const maxMs = Math.max(1000, s.timing.wallMs);
		const lanes = [
			{ id: "llm", label: "LLM Requests", items: [] },
			{ id: "tools", label: "Tool Calls", items: [] },
			{ id: "plan", label: "Plan / Ask", items: [] },
			{ id: "sub", label: "Subagents", items: [] },
			{ id: "jobs", label: "Background Jobs", items: [] },
		];
		const starts = new Map();
		for (const ev of events) {
			if (ev.type === "llm_response") {
				const end = ev.elapsedMs;
				const start = Math.max(0, end - (ev.durationMs || 50));
				lanes[0].items.push({ start, end, text: `#${ev.seq} ${ev.actorHint} (${ev.durationMs}ms)`, cls: ev.status >= 400 ? "err" : ev.actorHint === "subagent" ? "sub" : "llm" });
			} else if (ev.type === "tool_start") {
				starts.set(ev.toolCallId, ev.elapsedMs);
			} else if (ev.type === "tool_end") {
				const start = starts.get(ev.toolCallId) ?? Math.max(0, ev.elapsedMs - (ev.durationMs || 20));
				lanes[1].items.push({ start, end: Math.max(start + 15, ev.elapsedMs), text: ev.toolName, cls: ev.isError ? "err" : "tool" });
			} else if (["plan_proposal", "ask_answered", "plan_submitted", "plan_approved"].includes(ev.type)) {
				lanes[2].items.push({ start: ev.elapsedMs, end: ev.elapsedMs + Math.max(80, maxMs * 0.015), text: ev.type, cls: "plan" });
			} else if (ev.type === "subagent_status") {
				if (ev.status === "running") starts.set("sub:" + ev.id, ev.elapsedMs);
				else {
					const start = starts.get("sub:" + ev.id) ?? Math.max(0, ev.elapsedMs - (ev.durationMs || 50));
					lanes[3].items.push({ start, end: Math.max(start + 20, ev.elapsedMs), text: `${ev.title || ev.id.slice(0, 6)} (${ev.status})`, cls: ev.status === "completed" ? "sub" : "err" });
				}
			} else if (ev.type === "job_status") {
				if (ev.status === "running") starts.set("job:" + ev.id, ev.elapsedMs);
				else {
					const start = starts.get("job:" + ev.id) ?? Math.max(0, ev.elapsedMs - (ev.durationMs || 50));
					lanes[4].items.push({ start, end: Math.max(start + 20, ev.elapsedMs), text: `${(ev.label || "job").slice(0, 22)} (${ev.status})`, cls: ev.status === "cancelled" || ev.status === "completed" ? "job" : "err" });
				}
			}
		}

		const laneRows = lanes.map(lane => {
			const bars = lane.items.map(it => {
				const left = ((it.start / maxMs) * 100).toFixed(2);
				const width = Math.max(0.8, ((it.end - it.start) / maxMs) * 100).toFixed(2);
				return `<div class="bar ${it.cls}" style="left:${left}%;width:${width}%" title="${escHtml(it.text)}"><span>${escHtml(it.text)}</span></div>`;
			}).join("");
			return `<div class="lane"><div class="lane-label">${escHtml(lane.label)}</div><div class="lane-track">${bars}</div></div>`;
		}).join("");

		const steadyMeta = typeof s.tokens.steadyCacheHitRate === "number" ? ` (steady <strong>${fmtPct(s.tokens.steadyCacheHitRate)}</strong>)` : "";
		const bustMeta = s.tokens.cacheBustCount > 0 ? ` · <span class="badge err">⚠️ ${s.tokens.cacheBustCount} busts</span>` : "";
		return `<section class="card">
			<header>
				<h2>${escHtml(s.model)} · ${escHtml(s.taskId)} · <span class="badge ${s.arm}">${escHtml(s.arm)}</span></h2>
				<div class="meta">Verify: <strong>${s.outcome.passed}/${s.outcome.total}</strong> · Wall: <strong>${fmtSec(s.timing.wallMs)}</strong> · Reqs: <strong>${s.requests.total}</strong> · Tokens: <strong>${s.tokens.total.toLocaleString()}</strong> · Cache: <strong>${fmtPct(s.tokens.cacheHitRate)}</strong>${steadyMeta}${bustMeta}</div>
			</header>
			<div class="timeline">${laneRows}</div>
		</section>`;
	}).join("\n");

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>pi-harness Benchmark · ${escHtml(manifest.runId)}</title>
<style>
	:root { color-scheme: light dark; --bg:#0f1115; --card:#171a21; --border:#2a2f3a; --fg:#e6e9ef; --muted:#9aa4b2; --llm:#3b82f6; --tool:#10b981; --plan:#f59e0b; --sub:#8b5cf6; --job:#06b6d4; --err:#ef4444; }
	@media (prefers-color-scheme: light) { :root { --bg:#f7f8fa; --card:#ffffff; --border:#e2e6ee; --fg:#1a1f29; --muted:#5c6675; } }
	body { margin:0; padding:24px; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--fg); }
	h1 { margin:0 0 8px; font-size:20px; }
	.subtitle { color:var(--muted); font-size:13px; margin-bottom:20px; }
	.card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px; margin-bottom:16px; }
	.card header { display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:8px; margin-bottom:12px; }
	.card h2 { margin:0; font-size:15px; }
	.meta { font-size:12px; color:var(--muted); }
	.badge { padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; }
	.badge.native-pi { background:rgba(148,163,184,0.2); }
	.badge.pi-harness { background:rgba(59,130,246,0.2); color:#60a5fa; }
	.badge.err { background:rgba(239,68,68,0.2); color:#f87171; }
	.timeline { display:flex; flex-direction:column; gap:6px; }
	.lane { display:grid; grid-template-columns:130px 1fr; align-items:center; gap:10px; }
	.lane-label { font-size:12px; color:var(--muted); text-align:right; }
	.lane-track { position:relative; height:22px; background:rgba(128,128,128,0.08); border-radius:4px; overflow:hidden; }
	.bar { position:absolute; top:2px; height:18px; border-radius:3px; font-size:10px; line-height:18px; color:#fff; padding:0 4px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; box-sizing:border-box; }
	.bar.llm { background:var(--llm); }
	.bar.tool { background:var(--tool); }
	.bar.plan { background:var(--plan); }
	.bar.sub { background:var(--sub); }
	.bar.job { background:var(--job); }
	.bar.err { background:var(--err); }
</style>
</head>
<body>
	<h1>pi-harness Extension A/B Benchmark Timeline</h1>
	<div class="subtitle">Run ${escHtml(manifest.runId)} · Mode: ${escHtml(manifest.mode)} · Models: ${escHtml(manifest.models.join(", "))} · Git: ${escHtml(manifest.gitHead)}</div>
	${cards}
</body>
</html>`;
}
