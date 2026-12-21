import { existsSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { runGates } from "./gates.mjs";
import { measureCapacity } from "./capacity.mjs";
import { evidencePaths, qualify, pricesFor, readMapping, recallFor, verifyApproval } from "./qualification.mjs";
import { freezePilot } from "./pilot.mjs";
import { attachReplays, loadExperiment } from "./archive.mjs";
import { readJson, saveJson } from "./evidence.mjs";
import { verifySeal } from "./provenance.mjs";
import { bench } from "./build.mjs";
import { writeReports } from "./outputs.mjs";

const gateLabels={probes:"返回模型探测",mapping:"人工确认允许的模型名",parity:"十组工具、产品一致性及环境隔离",
	calibration:"题库与评分器校准",recall:"无工具污染探针",soak:"四阶段浸泡与独立对账",gates:"仓库与集成验证"};
const approvalLabels={mapping:"返回模型名",prices:"四类用量的美元单价和统计口径",tasks:"B 类题面与隐藏测试独立复核",rotation:"先前令牌已轮换"};
const mark=ok=>ok?"已通过":"待完成";
const pct=n=>n==null?"无法估计":(n*100).toFixed(1)+"%";
const rating = r => r===true?"已确认":"待确认";
export function qualificationReport(q,out) {
	saveJson(join(out,"p0.json"),q);
	if (q.template) saveJson(join(out,"approval.template.json"),q.template);
	const lines=["# Wave 1 · P0 验收","","P0 "+mark(q.ok)+"。正式实验条件"+mark(q.formal)+"。","",
		"本机源码 "+q.provenance.gitHead+"，Pi SDK "+q.provenance.sdk+"，协议 v"+q.provenance.protocol+"。",
		"构建产物 SHA-256 为 "+q.provenance.productHash+"。","",
		"| 验收项 | 状态 | 证据 |","|---|---|---|"];
	for (const [id,{ok,error,value}] of Object.entries(q.findings)) {
		const details=()=>({
			probes:"每款 20 次，共 "+value.requests+" 次",
			mapping:"允许表与 60 个返回值一致",
			parity:value.platforms+" 类镜像 × "+value.models+" 款模型 × 11 种配置",
			calibration:value.specs+" 份规格，"+value.cases+" 次验证",
			recall:(value.rows?.length??0)+" 个完整回答，"+(value.excluded?.length??0)+" 个排除记录",
			soak:value.valid+" 次有效运行，"+value.stages+" 个阶段，"+value.matched+" 次请求全部对账，"+value.droppedCount+" 条丢弃",
			gates:value.commands?.join("、"),
		})[id];
		lines.push("| "+[gateLabels[id],mark(ok),ok?details():String(error).replaceAll("|","/")].join(" | ")+" |");
	}
	lines.push("","## 正式运行准备","","| 事项 | 状态 |","|---|---|");
	for(const [k,v] of Object.entries(q.approval)) lines.push("| "+approvalLabels[k]+" | "+rating(v)+" |");
	lines.push("","[逐项复核 26 条 B 类测试]("+encodeURI(relative(out,join(bench,"review.md")))+")。请在本地副本上填写已核实的项目，审核文件不保存任何凭据。");
	const results=q.findings;
	if (results.probes.ok) {
		lines.push("","## 观测到的网关响应","","| 发送模型 | 返回模型 |","|---|---|");
		for(const [k,v] of Object.entries(results.probes.value.mapping)) lines.push("| "+k+" | "+v.join("、")+" |");
	}
	if (results.soak.ok) {
		const s=results.soak.value;
		lines.push("","## 四阶段 P0 运行","","每列内存值为阶段结束时的宿主评测进程 RSS，并发任务共享同一进程。功能测试失败保留在结果中。P0 检验运行与计量，不能用于 H1–H5 推断。",
			"","| 模型 | 组别 | 严格交付阶段 | 对账请求 | 各阶段 RSS（MiB） | 容器峰值（MiB） |","|---|---|---:|---:|---|---:|");
		for(const r of s.summary) lines.push("| "+[r.model,r.arm,r.strictStages+"/4",r.requests,r.rss.map(v=>Math.round(v/2**20)).join(" / "),Math.round(r.peakBytes/2**20)].join(" | ")+" |");
		lines.push("","原始账本共 "+s.attempts+" 次尝试、"+s.requests+" 个请求。其中 "+s.excluded+" 个请求来自无效尝试，保留用量，排除于有效成绩之外。");
		if (s.images.length>1) lines.push("","本轮 Docker 索引发生过替换。已核对平台清单摘要相同，原始证据随实验归档保留。");
	}
	if (results.recall.ok) {
		const flagged=results.recall.value.rows.filter(r=>r.flag);
		lines.push("","## 污染敏感性标记","","命中题面未给出的内部标识符会触发标记。标记只用于分层和敏感性分析，不能证明训练集污染。","",
			...flagged.map(r=>"- "+r.task+" · "+r.model+" · "+r.matches.length+" 个标识符"));
	}
	writeFileSync(join(out,"p0.md"),lines.join("\n")+"\n");
}
export function frozenReport(f,out) {
	const title=f.localWave?"本机全量 · 探索性分析。保留原矩阵，标记极端难度的项目，单列去掉这些项目后的结果。美元与 H5 暂无估计。":"校准"+mark(f.ok)+"。";
	const lines=["# P1 校准与冻结","",title+"预试运行不计入 H1–H5。","","## 筛题","",
		"| 项目 | 六个模型与组别组合的均分范围 | 结论 |","|---|---|"];
	for(const t of f.screening) {
		const values=t.cells.map(r=>r.score);
		const reason=(t.reason==="floor"?"过难":"过易")+(f.localWave?"，单列敏感性分析":"，修订并重新校准");
		lines.push("| "+[t.task,pct(Math.min(...values))+" 至 "+pct(Math.max(...values)),t.keep?"保留":reason].join(" | ")+" |");
	}
	lines.push("","未纳入预试的项目为 "+f.unscreened.join("、")+"。","","## 预算标尺与实际耗时","",
		"| 难度 | 有效阶段 | Token 第 75 百分位 | 中位分钟 | 第 90 百分位分钟 |","|---|---:|---:|---:|---:|");
	for(const [level,s] of Object.entries(f.timings)) lines.push("| "+[level,s.n,s.tokenLimit,(s.medianMs/60000).toFixed(2),(s.p90Ms/60000).toFixed(2)].join(" | ")+" |");
	lines.push("","预试不含 K 项目。K1 采用 L4，K2–K6 采用 L5 作为曲线和估算的近似值。Token 只决定预算曲线采样点。",
		"","实测可同时运行 "+f.concurrency+" 个 Agent 容器，上游并发为 "+f.upstreamConcurrency+"。"+
			(f.localWave && !f.capacityPassed?"三个并发档位均未满足延时条件，本机继续用最低档位。耗时受网关拥塞影响，不用于正式推断。":""),
		"","| 估算范围 | 次数 | 阶段 | 日历天数中位数 | 第 90 百分位天数 | 预计美元 |","|---|---:|---:|---:|---:|---:|");
	for(const r of [{suite:"原设计",...f.duration.full},...f.duration.phases,{suite:"冻结后",...f.duration.selected}]) {
		lines.push("| "+[r.suite,r.runs,r.stages,(r.medianHours/24).toFixed(1),(r.p90Hours/24).toFixed(1),r.cost?.toFixed(2)??"待定"].join(" | ")+" |");
	}
	for(const r of f.duration.reductions) lines.push("","+ "+r.suite+" 保留前 "+r.throughRepeat+" 次重复，减少 "+r.removed+" 次运行。");
	if(f.duration.exceeds) lines.push("","保留完整主实验和每项探索性实验至少一次重复后，预计仍超出 21 天。");
	lines.push("","## 功效模拟","","重复 "+f.power.iterations+" 次。H1 采用预试估计的方差。H2–H4 无直接预试对照，按预试残差和保守项目斜率模拟，整体组件标准差分别乘 1、1.5、2。",
		"线性模型按未截断正态响应模拟，每次使用与主分析相同的混合模型、小样本自由度和五项 Holm 校正。单独改变一个效应，其余效应取零，H5 的 p 值按 1 处理。拟合失败按未检出计。下表显示 10 个百分点处的功效和达到 80% 功效的最小效应，网格步长 1 个百分点。","",
		"| 项目 | 情景 | 假设 | 功效 | 蒙特卡洛标准误 | 最小效应 |","|---:|---:|---|---:|---:|---:|");
	for(const d of f.power.designs) for(const s of d.scenarios) for(const [h,v] of Object.entries(s.hypotheses)) {
		lines.push("| "+[d.projects,s.scale,h,pct(v.atTen),pct(v.mcse),pct(v.mde)].join(" | ")+" |");
	}
	lines.push("",f.power.wave1Meets?"第一波达到目标，可作为主要分析样本。":"第一波未在全部情景中达标。追加第二波需 1,134 次运行，由预算方另行决定。");
	writeFileSync(join(out,"freeze.md"),lines.join("\n")+"\n");
}
export async function operation(options,{output,connect}) {
	const out=output(options);
	console.log("Archive",out);
	if (options.action==="gates") {
		const result=runGates(out);
		if(!result.ok) process.exitCode=1;
		return;
	}
	if (options.action==="p0") {
		const q=qualify(options);
		qualificationReport(q,out);
		for (const [k,f] of Object.entries(q.findings)) console.log(k,f.ok?"PASS":f.error);
		if (!q.ok) process.exitCode=2;
		return;
	}
	if(options.action==="capacity") {
		const q=qualify(options);
		if (!q.formal) throw Error("Complete P0 and formal prerequisites before running P1 throughput probes");
		const connection=await connect(options);
		if (connection.gatewayId!==q.findings.probes.value.gatewayId) throw Error("Unexpected capacity probe gateway");
		const result=await measureCapacity(out,{connection,mapping:q.findings.mapping.value,prices:q.prices,budget:options.globalBudget,p0:q.fingerprint});
		console.log("Agents",result.concurrency,"Upstream",result.upstreamConcurrency);
		if(!result.ok) process.exitCode=2;
		return;
	}
	if(options.action==="freeze") {
		const result=freezePilot(options,out);
		frozenReport(result,out);
		if (!result.ok) process.exitCode=2;
		return;
	}
	if(options.action==="analyze") {
		const paths=evidencePaths(options.evidence);
		const file=options.approval??paths.approval;
		const approval=existsSync(file)?readJson(file):null;
		const observed=existsSync(join(paths.mapping,"mapping.json"))?readMapping(paths.mapping):null;
		const prices=verifyApproval(approval,observed).prices?pricesFor(approval):undefined;
		const pollution=observed && paths.recall.every(p=>existsSync(p))?recallFor(paths.recall,observed):undefined;
		const archives=paths.experiments.map(dir=>loadExperiment(dir,{refresh:true,prices}));
		if (!archives.length) throw Error("Add experiments to evidence.json");
		attachReplays(archives,paths.rescores);
		for(const archive of archives) {
			const id=archive.manifest.gatewayId??archive.manifest.observed?.gatewayId;
			if (id && observed && id!==observed.gatewayId) throw Error("Mismatched experiment gateway");
			for(const row of archive.rows) row.pollution??=pollution?.rows.find(p=>p.task===row.task && p.model===row.model)?.flag??null;
		}
		const freeze=join(paths.freeze,"freeze.json");
		const { analyzeArchives }=await import("./reporting.mjs");
		const analysis=analyzeArchives(archives,{freeze:existsSync(freeze)?verifySeal(readJson(freeze)):undefined});
		await writeReports(analysis,out);
		return;
	}
	throw Error("Unknown operation");
}
