import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { bench } from "./build.mjs";
import { saveJson, readJson } from "./evidence.mjs";
import { contrast, groupBy, mean, quantile, sum } from "./statistics.mjs";
import { defectEpisodes } from "./release.mjs";
import { qualityPass } from "./grading.mjs";
import { seal } from "./provenance.mjs";

const names={P0:"四阶段浸泡",P1:"六项目预试","P3-W1":"九项目主实验","P3-R":"C3 重置赛道",K:"组件探针",P4:"五项专题"};
const metrics=["quality","score","strict","qualityAll","agentMs","tokens","requests","selfTests","ttftOverMinute","afterEdit"];
const pairedId=r=>JSON.stringify([r.task,r.model,r.repeat]);
const date=v=>new Date(v).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false});
const number=n=>Number.isFinite(n)?n.toLocaleString("en-US",{maximumFractionDigits:2}):"—";
const pct=n=>Number.isFinite(n)?(100*n).toFixed(1)+"%":"—";
const diff=n=>Number.isFinite(n)?(n>0?"+":"")+(100*n).toFixed(2):"—";
const decimal=n=>Number.isFinite(n)?n.toFixed(4):"—";
const short=s=>({"qwen4-max":"Qwen 4 Max","volcengine/deepseek-v4.1-flash":"DeepSeek V4.1 Flash","moonshot/kimi-k3.1-pro":"Kimi K3.1 Pro"})[s]??s;
const esc=s=>String(s??"—").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const fmtTime=ms=>Number.isFinite(ms)?number(ms/60000):"—";
const count=(rows,test)=>rows.filter(test).length;
const avgProject=(rows,fn)=>mean([...groupBy(rows,r=>r.task).values()].map(p=>mean(p.map(fn))));
function put(path,contents) {
	const tmp=path+"."+randomUUID();
	writeFileSync(tmp,contents,{flag:"wx",mode:0o600});
	renameSync(tmp,path);
}
function index(runs,label) {
	const entries=runs.filter(r=>r.label===label).map(r=>[pairedId(r),r]);
	const map=new Map(entries);
	if(map.size!==entries.length) throw Error("Duplicate paired result "+label);
	return map;
}
export function paired(runs,left="H111",right="N") {
	const a=index(runs,left), b=index(runs,right);
	const items=[...a].filter(([id])=>b.has(id)).map(([id,x])=>[x,b.get(id)]);
	const projects=[...groupBy(items,p=>p[0].task)].map(([task,values])=>({
		task,n:values.length,
		...Object.fromEntries(metrics.map(k=>[k,mean(values.map(([x,y])=>
			x[k]!=null && y[k]!=null?Number(x[k])-Number(y[k]):null))])),
	}));
	const outcomes={win:0,tie:0,loss:0};
	for (const [x,y] of items) outcomes[x.quality===y.quality?"tie":x.quality>y.quality?"win":"loss"]++;
	return {left,right,pairs:items.length,unmatched:a.size+b.size-2*items.length,projects,outcomes,
		metrics:Object.fromEntries(metrics.map(k=>[k,contrast(projects.map(p=>p[k]))])),
		leaveOneOut:projects.length<=1?[]:projects.map(({task})=>{
			const others=projects.filter(p=>p.task!==task);
			return {omitted:task,quality:mean(others.map(p=>p.quality)),score:mean(others.map(p=>p.score))};
		})};
}
export function decompose(runs) {
	const chain=["N","C","H000","H111"];
	const full=[...groupBy(runs,pairedId).values()].filter(group=>chain.every(label=>group.some(r=>r.label===label))).flat();
	if (!full.length) return [];
	return [["C","N"],["H000","C"],["H111","H000"],["H111","N"]].map(([a,b])=>paired(full,a,b));
}
export function failureProfile(rows) {
	return [...groupBy(rows.filter(r=>r.valid),r=>r.label)].map(([label,items])=>{
		const episodes=defectEpisodes(items);
		const checks=[...groupBy(episodes,e=>e.task+"/"+e.name)].map(([test,parts])=>({
			test,episodes:parts.length,stages:sum(parts.map(p=>p.affected.length)),
			example:{model:parts[0].model,repeat:parts[0].repeat,stage:parts[0].first},
		})).sort((a,b)=>b.stages-a.stages || b.episodes-a.episodes);
		const passed=r=>r.qualityPass??qualityPass(r);
		return {label,n:items.length,quality:count(items,passed),strict:count(items,r=>r.strict),
			timingOnly:count(items,r=>passed(r) && !r.strict && r.outcome.checks.some(c=>!c.ok && c.name==="performance")),
			regressions:count(items,r=>r.outcome.checks.some(c=>!c.ok && (c.regression || c.name==="repo_tests_pass"))),
			features:count(items,r=>r.outcome.checks.some(c=>!c.ok && !c.regression && !["repo_tests_pass","performance"].includes(c.name))),
			timeout:count(items,r=>r.failure==="timeout"),budget:count(items,r=>r.failure==="budget"),
			dirty:count(items,r=>!r.hygiene?.clean),unfinished:count(items,r=>r.end!=="done"),
			harness:count(items,r=>r.failure==="harness"),checks};
	});
}
const byId=r=>JSON.stringify([r.experiment,r.runId]);
function activity(runs,rows) {
	const grouped=groupBy(rows,byId);
	return runs.map(r=>{
		const stages=grouped.get(byId(r));
		if (stages?.length!==r.stages) throw Error("Incomplete activity evidence");
		const observed=stages.map(s=>s.activity?.process);
		const editing=observed.filter(p=>p?.testsAfterEdit!=null);
		const requests=stages.flatMap(s=>s.traffic??[]).filter(t=>t[1]===200 && !t[3] && Number.isFinite(t[0]));
		return {...r,selfTests:observed.every(p=>p?.selfTests!=null)?sum(observed.map(p=>p.selfTests)):null,
			afterEdit:mean(editing.map(p=>+p.testsAfterEdit)),edits:editing.length,checked:count(editing,p=>p.testsAfterEdit),
			ttftOverMinute:count(requests,t=>t[0]>60000),ttftMs:requests.map(t=>t[0]),
			cacheRead:sum(stages.map(s=>s.cost.tokens.cacheRead)),output:sum(stages.map(s=>s.cost.tokens.output)),
			plan:observed.some(p=>p?.planEntered),child:observed.some(p=>p?.childrenStarted>0),background:observed.some(p=>p?.jobStarts>0)};
	});
}
function groups(runs) {
	return [...groupBy(runs,r=>r.label)].map(([label,items])=>{
		const n=items.length,latency=items.flatMap(r=>r.ttftMs);
		return {label,n,quality:avgProject(items,r=>r.quality),score:avgProject(items,r=>r.score),
			strict:avgProject(items,r=>+r.strict),all:avgProject(items,r=>+r.qualityAll),full:count(items,r=>r.qualityAll),
			agentMs:quantile(items.map(r=>r.agentMs),.5),agentP90:quantile(items.map(r=>r.agentMs),.9),
			requests:sum(items.map(r=>r.requests)),tokens:sum(items.map(r=>r.tokens)),output:sum(items.map(r=>r.output)),
			cacheRead:sum(items.map(r=>r.cacheRead)),ttftP95:quantile(latency,.95),long:count(latency,t=>t>60000),
			selfTests:mean(items.map(r=>r.selfTests)),edits:sum(items.map(r=>r.edits)),checked:sum(items.map(r=>r.checked)),
			plan:count(items,r=>r.plan),child:count(items,r=>r.child),background:count(items,r=>r.background)};
	}).sort((a,b)=>["N","C","H000","H111"].indexOf(a.label)-["N","C","H000","H111"].indexOf(b.label));
}
function diagnosis(data,freeze) {
	const focus=["P3-W1","P1","P0"].find(suite=>data.archives.some(a=>a.suite===suite));
	const source=data.rows.filter(r=>r.valid);
	const streamErrors=source.flatMap(s=>s.traffic??[]).filter(t=>t[3]);
	const runs=activity(data.projectRuns,source);
	const selected=runs.filter(r=>r.suite===focus);
	const main=selected.filter(r=>["H111","N"].includes(r.label));
	const pair=paired(main);
	if(!pair.pairs || pair.unmatched) throw Error("Incomplete local pairs");
	const excluded=freeze?.screening.filter(r=>!r.keep).map(r=>r.task)??[];
	const checks=failureProfile(source.filter(r=>r.suite===focus));
	const controls=decompose(selected);
	const strata=k=>[...groupBy(main,r=>r[k])].map(([key,part])=>({key,...paired(part)}));
	const c3=source.filter(r=>r.suite===focus && r.task==="C3" && ["N","H111"].includes(r.label));
	const c3Trajectory=[...groupBy(c3,r=>r.label)].map(([label,stages])=>{
		const patterns=[...groupBy(stages,byId).values()].map(run=>run.toSorted((a,b)=>a.stage-b.stage).map(r=>r.qualityPass?"✓":"×").join(""));
		return {label,n:patterns.length,patterns:Object.fromEntries([...groupBy(patterns,x=>x)].map(([k,v])=>[k,v.length])),
			passed:[1,2,3,4].map(i=>count(stages,r=>r.stage===i && r.qualityPass))};
	});
	const probes=[["Plan","plan",["K3","K6"]],["Subagent","child",["K2","K4"]],["Background","background",["K2","K5"]]].flatMap(([name,field,tasks])=>
		tasks.flatMap(task=>[...groupBy(runs.filter(r=>r.suite==="K" && r.task===task),r=>r.label)].map(([label,items])=>({
			name,task,label,hits:count(items,r=>r[field]),n:items.length,quality:mean(items.map(r=>r.quality)),
		}))));
	return {focus,pair,groups:groups(selected),checks,controls,c3Trajectory,probes,byModel:strata("model"),byTask:strata("task"),
		screened:excluded.length?{excluded,paired:paired(main.filter(r=>!excluded.includes(r.task)))}:null,
		unflagged:paired(main.filter(r=>r.pollution!==true)),unflaggedRemoved:count(main,r=>r.pollution===true),
		traffic:source.reduce((s,r)=>s+(r.audit?.matched??0),0),charges:data.charges,archiveCount:data.archives.length,
		streamErrors:streamErrors.length,streamMs:sum(streamErrors.map(t=>t[4])),localAborts:count(source,s=>s.audit?.localAbort),
		stages:source.length,valid:data.projectRuns.length,interventions:data.exploratory,
		cells:[...groupBy(main,r=>r.task+"/"+r.model)].map(([key,part])=>({key,...paired(part)})),
		replay:data.archives.map(a=>({suite:a.suite,...a.replays?.[0]}))};
}

const style=readFileSync(join(bench,"dashboard/release.css"),"utf8")+
	"p,small,td{overflow-wrap:anywhere}.links{display:flex;gap:14px;flex-wrap:wrap;margin:12px 0 0}nav,footer{letter-spacing:0}"+
	"section p{line-height:1.8;margin-top:12px}section h3{margin:20px 0 2px}h2+p{margin-top:9px}.metric strong{font-size:clamp(19px,2.4vw,31px)}"+
	".phase{display:grid;grid-template-columns:minmax(142px,1fr) 2fr minmax(136px,1fr);align-items:center;gap:18px;padding:12px 0}.phase+.phase{border-top:1px solid var(--line)}"+
	".phase .rail{height:10px;border-radius:99px;overflow:hidden}.phase span{font-weight:600}.phase>div:last-child{text-align:right}"+
	"@media(max-width:680px){.phase{grid-template-columns:1fr auto;gap:6px}.phase .rail{grid-row:2;grid-column:1/3}.phase small{font-size:12px}.phase span{font-size:14px}.phase>div:last-child{font-size:13px}}";
const link=(href,name)=>'<a href="'+esc(href)+'">'+esc(name)+'</a>';
const frame=(title,nav,body)=>'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
	'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
	'<title>'+esc(title)+' · Pi Harness</title><style>'+style+'</style></head><body><main><nav><b>PI HARNESS　/　WAVE 1</b>'+nav+'</nav>'+body+'</main></body></html>\n';
const cards=items=>'<div class="metrics">'+items.map(([title,value,note])=>'<div class="metric"><small>'+esc(title)+'</small><strong>'+esc(value)+'</strong><small>'+esc(note)+'</small></div>').join("")+'</div>';
const statusName=step=>names[step]??({preflight:"准备中",paused:"暂停核查",power:"功效模拟",capacity:"容量测量",complete:"已完成"})[step]??
	(step.startsWith("replay-")?"离线复评":step.startsWith("audit-")?"逐请求复核":"整理报告");
export function publishStatus(out,wave,progress) {
	const p=progress;
	const stamp=date(p.updatedAt??wave.startedAt);
	const hasReport=existsSync(join(out,"深度分析.html"));
	const nav=hasReport?link("深度分析.html","查看已核验结果 ↗"):link("progress.json","进度明细");
	const title=p.complete?"本机全量评测已完成":"本机全量评测 · "+statusName(p.step);
	const content=['<header><span class="stamp">'+esc(stamp)+' 上海时间　·　Mac 本地 Docker　·　Pi SDK '+esc(wave.provenance.sdk)+'</span><h1>'+esc(title)+'</h1>',
		'<p class="lead">原生 Pi 与 pi-harness 在三款模型上使用同一网关。每个实验阶段完成对账和独立复评后，才展示对应的分数。</p></header>',
		cards([["终态运行",number(p.finished)+" / "+number(p.planned.runs),"包含有效失败，按规则跳过 "+number(p.skipped)+" 次"],
			["评分阶段",number(p.stages)+" / "+number(p.planned.stages),number(p.running.length)+" 路在执行"],
			["任务请求",number(p.requests),"等待回执 "+number(p.pendingReceipts)+" 次"],
			["网关错误",number(p.gatewayErrors),"可重试的尝试 "+number(p.retryable)+" 次"]])];
	if (hasReport) content.push('<section><h2>已核验的结果</h2><div class="links">'+
		[link("深度分析.html","阅读深度分析"),link("深度分析.md","Markdown"),link("summary/dashboard.html","交互图表"),link("summary/report.md","详细报表"),
			link("summary/components.md","组件分析"),link("summary/decisions.md","产品决策"),link("summary/cases.md","案例与补丁")].join("")+"</div></section>");
	content.push('<section><h2>实验进度</h2>');
	for (const row of p.phases) {
		const percent=Math.min(100,100*(row.finished+row.skipped)/row.planned.runs);
		const label=row.suite+" · "+names[row.suite];
		const status=row.reviewed?"已核验":row.finished===row.planned.runs?"正在复核":row.running.length?"运行中":row.finished?"已记录部分样本":"尚无终态样本";
		content.push('<div class="phase"><div><span>'+(row.reviewed?link(row.suite+"/dashboard.html",label):esc(label))+'</span><small>'+status+'</small></div>'+
			'<div class="rail"><span class="quality" style="width:'+percent.toFixed(3)+'%"></span></div><div>'+number(row.finished)+' / '+number(row.planned.runs)+' 次运行<small>'+
			number(row.stages)+' / '+number(row.planned.stages)+' 个阶段</small></div></div>');
	}
	content.push('</section><section><h2>范围与限制</h2><p>本机六路并发，每容器 2 CPU、1 GiB，另有一个独立评分器。三款模型均使用 high。单题预算、固定重复和区组顺序沿用预登记。P3 平衡轮次受预定停止规则约束。</p>'+
		'<p>这是发版前本地全量评测。美元单价和凭据轮换尚未确认，H5 留空。计数不包含映射、污染、容量探测和独立的 C3-D 发版研究。刷新文件可查看最新已写入的阶段进度。</p>'+
		'<small>本地构建 '+esc(wave.provenance.productHash)+'</small></section>');
	const foot=[["wave.json","版本与设计"],["progress.json","进度数据"],["P0/p0.md","P0 核验"],["P1/freeze.md","预试与功效"],["SHA256SUMS.txt","校验值"]];
	content.push("<footer>"+foot.filter(([path])=>path==="progress.json" || path==="SHA256SUMS.txt" && p.complete || existsSync(join(out,path))).map(([path,name])=>link(path,name)).join("")+"</footer>");
	saveJson(join(out,"progress.json"),seal(p));
	put(join(out,"index.html"),frame(title,nav,content.join("")));
}

function narrative(result,data,freeze) {
	const {focus,pair,groups:labels,checks,controls,c3Trajectory,probes,byModel,byTask}=result;
	const sections=[];
	const part=(title,...paragraphs)=>{
		const item={title,paragraphs,tables:[]};
		sections.push(item);
		return (headers,rows)=>{if (rows.length) item.tables.push({headers,rows});};
	};
	const arm=k=>labels.find(x=>x.label===k);
	const native=arm("N"), full=arm("H111");
	const estimates=pair.metrics;
	const main=focus==="P3-W1";
	const scope=main?"九项目主样本":focus==="P1"?"六项目预试":"单题四阶段浸泡";
	const signed=k=>diff(estimates[k].estimate);
	const delta=(metric,label)=>label+"为 "+signed(metric)+" 个百分点";
	const strength=pair.leaveOneOut.map(x=>x.quality);
	const sensitivity=strength.length?"每次拿掉一道题重算，质量差从 "+diff(Math.min(...strength))+" 到 "+diff(Math.max(...strength))+
		" 个百分点。"+(Math.min(...strength)<0 && Math.max(...strength)>0?"移除单题就可能改变方向，结论依赖题目构成。":"这些删题结果没有同时出现正值和负值。"):
		"本批只有一道题，无法估计跨项目的不确定性。";
	const intro=scope+"共有 "+pair.pairs+" 对 N 与 H111。按项目等权，H111 的功能＋回归为 "+pct(full.quality)+"，原生 Pi 为 "+pct(native.quality)+
		"。"+delta("quality","差值")+"，"+delta("score","公开功能分差值")+"。";
	const headline="H111 相对原生 Pi 的质量差为 "+signed("quality")+" 个百分点";
	const counts=pair.outcomes;
	const display=part("读数与适用范围",intro,
		"逐对看，H111 质量较高 "+counts.win+" 对，持平 "+counts.tie+" 对，较低 "+counts.loss+" 对。配对单位是同题、同模型、同重复编号的一次运行。C3 先平均四阶段，再与其他项目等权。",
		(main?"本地 H1–H4 保留 r3 公开需求功能分，功能＋回归用于发版和敏感性分析。":"当前只展示已结束的"+scope+"，不作主实验推断。")+
		"美元价格尚未冻结，H5 缺失。P0、P1 和探索性阶段始终与主样本分开。",sensitivity);
	display(["组别","运行","功能＋回归","公开功能分","整题全过","整题严格交付","中位分钟","P90 分钟"],
		labels.map(r=>[r.label,r.n,pct(r.quality),pct(r.score),pct(r.all),pct(r.strict),fmtTime(r.agentMs),fmtTime(r.agentP90)]));
	const uncertainty=part("配对差值与不确定性",
		"正数表示 H111 的该项数值更高。耗时、Token 和请求量的负数表示用量更小。表中为项目均值差的 t 区间和按项目精确符号翻转的双侧 p 值，均属探索性描述。有效独立单位是项目，不能把同一项目的重复视为新项目。");
	uncertainty(["指标","项目数","差值","95% 下限","95% 上限","置换 p"],[
		["quality","功能＋回归（百分点）",diff],["score","公开功能分（百分点）",diff],["strict","严格交付（百分点）",diff],
		["qualityAll","整题全过（百分点）",diff],["agentMs","每次运行分钟数",fmtTime],["tokens","每次运行 Token",number],
		["requests","每次运行请求",number],["selfTests","每次运行自测指令",number],["ttftOverMinute","首 Token 超过 60 秒的请求数",number],
	].map(([k,title,fmt])=>{const m=estimates[k];return [title,m.projects,fmt(m.estimate),fmt(m.lower),fmt(m.upper),decimal(m.permutation?.p)];}));
	const tasks=part("哪些项目和模型拉开差距",
		"按质量差从低到高排列。最后一列剔除当前项目后重新估算，便于判断单题对总体判断的影响。逐模型结果只用于定位差异。");
	const tableRows=items=>items.toSorted((a,b)=>a.metrics.quality.estimate-b.metrics.quality.estimate).map(r=>[
		short(r.key),r.pairs,diff(r.metrics.quality.estimate),diff(r.metrics.score.estimate),diff(r.metrics.strict.estimate),
		fmtTime(r.metrics.agentMs.estimate),number(r.metrics.tokens.estimate),
	]);
	const headings=["项目","配对","质量差","功能差","严格差","分钟差","Token 差"];
	tasks([...headings,"删题后质量差"],tableRows(byTask).map(row=>[...row,diff(pair.leaveOneOut.find(r=>r.omitted===row[0])?.quality)]));
	tasks(["模型",...headings.slice(1)],tableRows(byModel));
	if(controls.length) {
		const d=part("从原生 Pi 到完整 Harness",
			"只取 N、C、H000、H111 都存在的相同配对，前三项差值之和等于第四项。C 与 N 的差异覆盖宿主运行方式，H000 相比 C 增加基础扩展，H111 再启用三项组件。相邻组同时改变可用工具和模型选择，不能单凭差值判定工具调用的因果效应。");
		d(["对比","配对","质量差","功能差","自测次数差","Token 差","分钟差"],controls.map(r=>[
			r.left+" − "+r.right,r.pairs,diff(r.metrics.quality.estimate),diff(r.metrics.score.estimate),number(r.metrics.selfTests.estimate),
			number(r.metrics.tokens.estimate),fmtTime(r.metrics.agentMs.estimate),
		]));
	}
	const fails=part("把交付失败拆开看",
		"下表按有效阶段计数。公开功能失败、回归、超时、清理问题可能重叠，不能相加。仅计时失败要求所有质量条件已经满足。每次重跑中连续失败的同名检查合并为一个持续段，供定位使用，持续段数不等于独立根因数。");
	fails(["组别","阶段","质量通过","严格通过","仅计时失败","功能失败","回归失败","超时","额度耗尽","清理问题","运行异常"],
		checks.map(r=>[r.label,r.n,r.quality,r.strict,r.timingOnly,r.features,r.regressions,r.timeout,r.budget,r.dirty,r.harness]));
	fails(["组别","常见失败检查（每组前三）","影响阶段","持续段","首个例子"],
		checks.flatMap(g=>g.checks.slice(0,3).map(r=>[g.label,r.test,r.stages,r.episodes,short(r.example.model)+" · r"+r.example.repeat+" · S"+r.example.stage])));
	if(c3Trajectory.length) {
		const trajectory=part("C3 连续四阶段",
			"每个位置代表一次运行中的一个阶段，✓ 表示功能和回归通过，× 表示质量条件未满足。连续失败可能来自同一个早期错误。需结合补丁和重置赛道区分缺陷延续与后续新增问题。");
		trajectory(["组别","运行","S1 通过","S2 通过","S3 通过","S4 通过","各轨迹次数"],c3Trajectory.map(r=>[
			r.label,r.n,...r.passed,Object.entries(r.patterns).map(([k,n])=>k+" × "+n).join("　"),
		]));
	}
	const process=part("速度、用量与完成前验证",
		"首 Token 时延取成功且有记录的请求。自测只统计父会话中可识别的 npm、Node、pnpm、pytest 测试命令。编辑后自测的分母为可定位最后一次写入的阶段，未识别到写入的阶段标为未知。测试次数只反映做法，不能替代交付质量。",
		"组件使用按每次运行是否实际进入规划、启动子代理或创建后台任务统计。使用者通常面对更难的子问题，不能用使用组和未使用组的分差推断组件收益。");
	process(["组别","请求","总 Token","缓存读取","输出 Token","首 Token P95 秒","首 Token >60秒","次均自测","编辑后自测","规划","子代理","后台"],
		labels.map(r=>[r.label,number(r.requests),number(r.tokens),number(r.cacheRead),number(r.output),
			number(Number.isFinite(r.ttftP95)?r.ttftP95/1000:null),r.long,number(r.selfTests),r.edits?r.checked+"/"+r.edits:"—",r.plan,r.child,r.background]));
	if(probes.length) {
		const probe=part("K 组组件探针","按预先指定的项目集合检查实际触发。K 阶段有独立重复编号与种子，不能替代冻结候选版的七题配对验收。");
		probe(["组件","题目","组别","触发次数","运行数","功能＋回归"],probes.map(r=>[r.name,r.task,r.label,r.hits,r.n,pct(r.quality)]));
	}
	if(data.confirmatory) {
		const model=part("本机主实验的混合效应估计",
			"项目与项目×模型使用随机截距。功能分是公开需求组的均分。H1 取五次配对，H2–H4 取前 "+data.confirmatory.repeats+" 个完整平衡轮次，Holm 校正保留五项。功能＋回归的敏感性结果按项目计算，不参与筛题或停止。");
		model(["假设","功能分差","95% 下限","95% 上限","自由度方法","Holm p","质量敏感性差"],["H1","H2","H3","H4"].map((key,i)=>{
			const h=data.confirmatory.hypotheses[key];
			return [[key," · ",["完整组","Plan","Subagent","Background"][i]].join(""),diff(h.estimate),diff(h.lower),diff(h.upper),h.method,decimal(h.adjusted),diff(data.confirmatory.qualitySensitivity?.[key].estimate)];
		}));
		const rec=data.confirmatory.hypotheses.H1;
		const clear=Number.isFinite(rec.adjusted) && rec.adjusted<.05 && (rec.lower>0 || rec.upper<0);
		part("如何用于发版决策",clear?
			"本地估计在校正后仍有方向性，公开需求功能分较高的一方是 "+(rec.estimate>0?"H111":"原生 Pi")+"。应结合质量敏感性与任务类别评估，不能由单次工具调用决定默认配置。":
			"校正后的本地 H1 没有提供足够证据断定整体方向。未检出差异也不能说明等效，保留默认配置判断所需的独立候选版验收。",
			"本机全量保留预试发现的极端难度项目。"+(result.screened?
				"去掉 "+result.screened.excluded.join("、")+" 后，质量差为 "+diff(result.screened.paired.metrics.quality.estimate)+" 个百分点。":"未触发极端难度标记。")+
			"污染标记仅用于敏感性。剔除标记后还有 "+result.unflagged.pairs+" 对，质量差为 "+diff(result.unflagged.metrics.quality.estimate)+" 个百分点。");
	}
	if(result.interventions.length) {
		const explorations=part("重置赛道与专题",
			"仅保留相同项目、模型、重复和所需阶段都存在的配对。重置将代码和对话一起替换，无法单独归因为上下文。以下结果只用于探索，单题没有跨项目区间。");
		explorations(["对比","配对","功能分差（百分点）","Token 差","分钟差"],result.interventions.map(r=>[r.name,r.n,diff(r.score.estimate),number(r.tokens.estimate),fmtTime(r.agentMs.estimate)]));
	}
	const costs=result.charges;
	const evidence=part("审计、重跑与可复现性",
		"已核验 "+result.archiveCount+" 个实验阶段，共 "+number(result.valid)+" 次有效运行、"+number(result.stages)+" 个评分阶段。任务账本有 "+number(costs.requests)+" 次请求，其中排除 "+number(costs.excluded)+" 次，有效对账 "+number(result.traffic)+" 次。"+
			"记录 "+number(costs.tokens)+" Token，"+number(costs.unreceipted)+" 次缺回执，"+number(costs.unmeasured)+" 次回执无用量。探测流量另计。",
		"有效尝试中，收到成功响应头后流内报错的请求有 "+number(result.streamErrors)+" 次，合计 "+number(result.streamMs/60000)+" 分钟，已计入实际用量和 Agent 时间。另有 "+number(result.localAborts)+" 条命令超时引起的空取消记录，没有新增上游请求。",
		"独立复评从冻结初始仓库恢复补丁，比较通过与失败的逐项判定。原始成绩保持不变。只有性能判定变化的条目单列，其他差异需检查复评记录。");
	evidence(["阶段","已复评","判定一致","仅性能变化","其他变化","预算检查点"],result.replay.map(r=>[
		r.suite,r.count,r.identical,r.performanceOnly,Number.isFinite(r.count)?r.count-r.identical-r.performanceOnly:"—",r.checkpoints,
	]));
	return {headline,scope,sections};
}
function renderAnalysis(out,wave,result,data,freeze) {
	const {headline,scope,sections}=narrative(result,data,freeze);
	const links=[["summary/dashboard.html","交互图表"],["summary/report.md","详细报表"],["summary/components.md","组件分析"],["summary/cases.md","案例与补丁"],
		["summary/decisions.md","产品决策"],["配对明细.csv","逐题逐模型配对"],["分析数据.json","分析数据"]];
	const local="已核验 "+result.archiveCount+"/6 个套件　·　"+scope+"　·　本机探索性结果";
	const html=['<header><span class="stamp">'+esc(local)+'</span><h1>'+esc(headline)+'</h1><div class="links">'+links.map(([href,title])=>link(href,title)).join("")+"</div></header>"];
	const md=["# "+headline,"",local,"",links.map(([href,title])=>"["+title+"]("+href+")").join(" · "),""];
	const safe=v=>String(v??"—").replaceAll("|","\\|").replaceAll("<","&lt;").replaceAll(">","&gt;").replace(/[\n\r]/g," ");
	for (const s of sections) {
		html.push("<section><h2>"+esc(s.title)+"</h2>",...s.paragraphs.map(p=>"<p>"+esc(p)+"</p>"));
		md.push("## "+s.title,"",...s.paragraphs.flatMap(p=>[safe(p),""]));
		for (const {headers,rows} of s.tables) {
			html.push('<div class="scroll"><table><thead><tr>'+headers.map(h=>"<th>"+esc(h)+"</th>").join("")+"</tr></thead><tbody>"+
				rows.map(row=>"<tr>"+row.map(v=>"<td>"+esc(v)+"</td>").join("")+"</tr>").join("")+"</tbody></table></div>");
			md.push(...[headers,headers.map(()=>"---"),...rows].map(r=>"| "+r.map(safe).join(" | ")+" |"),"");
		}
		html.push("</section>");
	}
	const identity="构建 "+wave.provenance.productHash+" · 固定调度种子 "+wave.seed;
	html.push("<footer><small>"+esc(identity)+"</small></footer>");
	md.push(identity,"");
	put(join(out,"深度分析.md"),md.join("\n"));
	put(join(out,"深度分析.html"),frame(headline,link("index.html","返回实验进度"),html.join("")));
}
export function checksumReport(out) {
	const files=readdirSync(out,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile() && !entry.name.startsWith("."))
		.map(e=>relative(out,join(e.parentPath,e.name))).filter(f=>f!=="SHA256SUMS.txt").sort();
	put(join(out,"SHA256SUMS.txt"),files.map(f=>createHash("sha256").update(readFileSync(join(out,f))).digest("hex")+"  "+f+"\n").join(""));
}
export async function publishAnalysis(out,wave,archives,freeze,{analyzeArchives,writeReports}) {
	if (!archives.every(a=>a.manifest.localWave && a.manifest.mode==="live" && a.manifest.localStudy===wave.fingerprint)) {
		throw Error("Mixed local study archive");
	}
	const summary=join(out,"summary");
	mkdirSync(summary,{recursive:true,mode:0o700});
	const analysis=analyzeArchives(archives,{freeze});
	const report=diagnosis(analysis,freeze);
	await writeReports(analysis,summary);
	saveJson(join(out,"分析数据.json"),seal(report));
	const cells=report.cells.map(r=>[r.key,r.pairs,r.outcomes.win,r.outcomes.tie,r.outcomes.loss,...metrics.map(k=>r.metrics[k].estimate)]);
	const csv=[["task/model","pairs","win","tie","loss",...metrics],...cells].map(row=>row.join(",")).join("\r\n");
	put(join(out,"配对明细.csv"),"\ufeff"+csv+"\r\n");
	renderAnalysis(out,wave,report,analysis,freeze);
}
