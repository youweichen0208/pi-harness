import { join, relative, sep } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { saveJson } from "./evidence.mjs";
import { safeArtifact } from "./archive.mjs";
import { analyzeArchives } from "./reporting.mjs";
import { recommendation } from "./decisions.mjs";
import { groupBy, mean, sum } from "./statistics.mjs";
import { bench } from "./build.mjs";
import { functionalScore, qualityPass } from "./grading.mjs";

const percent = x=>Number.isFinite(x)?(100*x).toFixed(1)+"%":"—";
const number = x=>Number.isFinite(x)?x.toLocaleString("en-US",{maximumFractionDigits:2}):"—";
const minutes = ms=>Number.isFinite(ms)?(ms/60000).toFixed(2):"—";
const usd = x=>Number.isFinite(x)?"$"+x.toFixed(4):"未定价";
const point = x=>Number.isFinite(x)?(x*100).toFixed(2):"—";
const decimal=x=>Number.isFinite(x)?x.toFixed(4):"—";
const text = s=>String(s??"—").replaceAll("|","\\|").replaceAll("<","&lt;").replaceAll(">","&gt;").replace(/[\r\n]/g," ");
const failureNames={model:"任务未完成",gateway:"网关失败",environment:"环境失败",timeout:"时间耗尽",budget:"请求额度用尽",drift:"模型漂移",harness:"运行或审计异常"};
const failure=k=>failureNames[k]??k??"通过";
const verdict=value=>!Number.isFinite(value?.estimate) || !Number.isFinite(value.lower) || !Number.isFinite(value.upper)
	?"无法估计":value.lower<=0 && value.upper>=0 || (Object.hasOwn(value,"adjusted") && !(value.adjusted!=null && value.adjusted<.05))
		?"尚无明确差异":value.estimate>0?"正向差异":"负向差异";
const names={H1:"H111 相对 N",H2:"Plan 主效应",H3:"Subagent 主效应",H4:"Background 主效应",H5:"每美元功能分的对数比"};
const line=cells=>"| "+cells.map(text).join(" | ")+" |";
const table=(headers,rows)=>[line(headers),line(headers.map(()=>"---")),...rows.map(line),""];
const ci=(v,format=point)=>Number.isFinite(v?.lower)&&Number.isFinite(v?.upper)?"["+format(v.lower)+", "+format(v.upper)+"]":"无法估计";
const groupLabel=s=>[s.mode==="live"?"真实":"夹具",s.suite,s.topic,s.label].join(" · ");
const link=(out,path)=>relative(out,path).split(sep).map(s=>encodeURIComponent(s).replaceAll("(","%28").replaceAll(")","%29")).join("/");
const evidence = {
	"规格":"manifest.json","题面":"prompt.md","补丁":"changes.patch","会话":"session.jsonl","监控":"monitor-export.json",
	"镜像记录":"mirror","时间线":"trace.jsonl","对账":"audit.json","评分":"score.json","资源":"resources.json","检查点":"checkpoints.json",
};
function filesFor(out,r) {
	const paths={};
	if(!r.origin || !r.artifact) return paths;
	const dir=safeArtifact(r.origin,r.artifact);
	if (!existsSync(dir)) return paths;
	for(const [label,name] of Object.entries(evidence)) {
		const file=safeArtifact(dir,name);
		if(existsSync(file)) paths[label]=link(out,file);
	}
	return paths;
}
function compact(r,out) {
	const {key,mode,suite,topic,task,model,wave,stage,arm,label,repeat,attempt,position,strict,valid,legacy,pollution,level,startedAt}=r;
	const {passed,total,ok,regressionRate,checks=[]}=r.outcome;
	const score=functionalScore(r.outcome);
	const {agentMs,wallMs,queueMs,approvalMs,coldStartMs}=r.timing??{};
	const {matched,total:seen,ok:audited,droppedCount}=r.audit??{};
	const {tokens,actual,normalized,peakContext}=r.cost;
	const checkpoints=(r.rescore?.checkpoints??[]).map(({name,score,ok,agentMs,tokens,passed,total})=>({name,score,ok,agentMs,tokens,passed,total}));
	const {toolCallsTotal,toolErrorCount,toolCounts}=r.harnessTax??{};
	return {key,experiment:r.experiment,mode,suite,topic,task,model,wave,stage,arm,label,repeat,attempt,position,strict,valid,legacy,pollution,level,startedAt,
		qualityPass:qualityPass(r),score,passed,total,code:ok,regressionRate,failed:checks.filter(c=>!c.ok).map(c=>c.name),cause:r.voidReason?"区组作废":failure(r.failedAttempt&&!r.valid?r.failedAttempt:r.failure),
		agentMs,wallMs,queueMs,approvalMs,coldStartMs,ttft:r.timing?.avgTtftMs,matched,seen,audited,droppedCount,requests:r.requests?.total,
		tokens:tokens.total,input:tokens.input,output:tokens.output,read:tokens.cacheRead,write:tokens.cacheWrite,actual,normalized,peakContext,
		tools:toolCounts,toolCallsTotal,toolErrorCount,clean:r.hygiene?.clean,oom:r.hygiene?.oom,links:filesFor(out,r),checkpoints,
		captured:(r.snapshots?.checkpoints??[]).map(c=>c.name),regraded:r.rescore?.identical,interaction:r.interactions};
}
function dashboard(data,out,cases) {
	const read=name=>readFileSync(join(bench,"dashboard",name),"utf8").trim();
	const script=read("client.js"),style=read("dashboard.css");
	const hash=source=>createHash("sha256").update(source).digest("base64");
	const payload={cases,totals:data.charges,revision:data.manifest.provenance?.gitHead?.slice(0,8),localWave:!!data.manifest.localWave,
		confirmatory:data.confirmatory?.hypotheses??null,
		attempts:data.runs.filter(r=>!r.valid).map(({label,model,task,repeat,attempt,failure:reason,requests,cost})=>({
			label,model,task,repeat,attempt,reason:failure(reason??"未完成"),requests,tokens:cost?.tokens?.total,actual:cost?.actual,
		}))};
	const json=JSON.stringify(payload).replaceAll("<","\\u003c").replaceAll(">","\\u003e").replaceAll("&","\\u0026");
	const html=read("index.html").replace("{{SCRIPT_HASH}}",hash(script)).replace("{{STYLE_HASH}}",hash(style))
		.replace("{{STYLE}}",()=>style).replace("{{SCRIPT}}",()=>script).replace("{{DATA}}",()=>json);
	writeFileSync(join(out,"dashboard.html"),html+"\n",{mode:0o600});
}
const header=["# Pi 与 pi-harness · Wave 1 评测","","[查看本地交互图表](dashboard.html) · [组件贡献](components.md) · [案例索引](cases.md) · [产品决策](decisions.md)",""];
function report(d) {
	const lines=[...header];
	const local=d.manifest.localWave;
	if(local) lines.push("**本机全量评测，结果用于探索。** 本机 Docker 每个容器 1 GiB，最多 6 个受测容器和 1 个评分器。沿用已获授权的网关，未确认轮换和美元单价。筛题标记只用于敏感性分析。不能据此宣称通过 r3 正式验收。","");
	const live=d.rows.filter(r=>r.mode==="live" && r.valid && !r.legacy);
	const strict=d.projectRuns.filter(r=>r.strict).length;
	if(!d.confirmatory) lines.push("**尚无确证性结论。** "+d.reason+" P0、预试、重置赛道、组件探针、专题和离线数据均不参加 H1–H5 检验。","");
	lines.push("收录 "+d.archives.length+" 份实验归档、"+d.projectRuns.length+" 次有效运行、"+live.length+
		" 个有效真实模型阶段。严格交付 "+strict+" 次。每个 C3 自然赛道运行先将四个阶段等权平均，时间、用量和费用按阶段增量相加。","");
	if(d.rows.some(r=>r.legacy)) lines.push("历史格式只提供描述性估算，缺少严格审计证据的运行不计入项目样本。","");
	lines.push("## 功能表现与交付","",
		...table(["实验与组别","运行","功能＋回归","整题全通过","功能均分","严格交付","代码正确","回归率","重复全成功","Agent 中位分钟","P90 分钟"],
			d.descriptive.map(s=>[groupLabel(s),s.n,percent(s.quality),percent(s.qualityAll),percent(s.score),s.delivered+"/"+s.n,percent(s.code),percent(s.regression),
				percent(s.allSucceeded),minutes(s.medianMs),minutes(s.p90Ms)])));
	lines.push("功能＋回归要求阶段完成、通过所有非计时检查、审计与清理。整题全通过要求所有阶段均通过。功能分按公开需求组等权计算，再按阶段、项目等权汇总。C 类三倍耗时阈值单独决定性能是否达标，不参与功能均分。代码正确率要求冻结补丁通过全部检查，包含回归和性能。超时或预算耗尽的补丁也独立评分。严格交付还要求阶段正常结束、在预算内且无资源残留。重复全成功只统计至少有两次重复的项目、模型和实验组组合。","");
	if (d.rows.some(r=>r.outcome.groups?.performance!==undefined)) {
		lines.push("这批历史成绩包含将耗时并入功能分的旧记录。本报告从原始检查逐项重算公开需求的均分。保留当时记录的总检查数、严格交付与性能判定。","");
	}
	if(d.byTask.length) lines.push("### 分项目、模型与组别","",
		...table(["项目","模型","实验与组别","重复","功能＋回归","功能均分","严格通过","请求","Token","Agent 中位分钟"],
			d.byTask.map(s=>[s.task,s.model,groupLabel(s),s.n,percent(s.quality),percent(s.score),s.delivered,number(s.requests),number(s.tokens),minutes(s.medianMs)])));
	lines.push(local?"## 本机 H1–H4 探索性估计与 H5 缺项":"## 预登记的五项检验","");
	if(!d.confirmatory) lines.push(...table(["假设","比较","结论"],Object.entries(names).map(([k,n])=>[k,n,"待完整 P3-W1 数据"])));
	else {
		const c=d.confirmatory;
		lines.push((local?"H1":"H1、H5")+" 每格五次，H2–H4 每格前 "+c.repeats+" 次。H1–H4 以百分点表示，区间为混合效应模型的 95% 区间。Holm 校正保留全部五项的位置。","",
			...table(["假设","比较","估计","95% 区间","方法","原始 p","Holm p","置换 p","结论"],
				Object.entries(c.hypotheses).map(([k,h])=>{const format=k==="H5"?decimal:point;
					return [k,names[k],format(h.estimate),ci(h,format),h.method??"精确置换",decimal(h.p),decimal(h.adjusted),
						decimal(h.permutation?.p??h.test?.p),verdict(h)];})));
		const h=c.hypotheses.H5;
		if(Number.isFinite(h.estimate)) lines.push("H5 在每个项目内同时交换 N、H111 的标签。精确双侧检验枚举 "+h.test.n+" 种排列。非有限排列占 "+percent(h.test.undefinedRate)+"，保守地计入分子。项目聚类 BCa 抽样 "+
			h.interval.samples+" 次，无法估计的比例为 "+percent(h.interval.undefinedRate)+"。只有 9 个项目，区间可能偏窄。","");
		else lines.push("H5 缺少可用的美元成本或有效分母，不报告单位成本效益及其显著性。","");
		if (c.qualitySensitivity) lines.push("### 功能＋回归敏感性分析","",
			"沿用同一批 P3 配对运行和相同项目权重。H1–H4 报项目差值与精确符号翻转检验，H5 以每美元阶段质量替换每美元功能分。敏感性结果单列，不参与 Holm 校正、筛题和停止决策。","",
			...table(["假设","公开需求功能分估计","功能＋回归估计","敏感性 95% 区间","敏感性置换 p"],Object.keys(names).map(k=>{
				const alt=c.qualitySensitivity[k],fmt=k==="H5"?decimal:point;
				return [k,fmt(c.hypotheses[k].estimate),fmt(alt.estimate),ci(alt.interval??alt,fmt),decimal(alt.permutation?.p??alt.test?.p)];
			})));
		lines.push("### 模型、类别与顺序敏感性","","项目级差值的探索性 95% 区间以百分点计。A、B 类在本波均没有 L6 项目。","",
			...table(["分层","比较","差异","95% 区间","结论"],[...c.models,...c.categories,...(c.unflagged?[{...c.unflagged,category:"排除污染标记"}]:[])]
				.flatMap(s=>["H1","H2","H3","H4"].map(k=>[s.model??s.category,k,point(s[k].estimate),ci(s[k]),verdict(s[k])]))));
		lines.push("控制实际执行位置及重跑状态后的估计如下。若重跑或位置没有变化，模型会省去该常量。","",
			...table(["假设","估计","95% 区间","自由度","奇异拟合"],["H1","H2","H3","H4"].map(k=>{
				const h=c.hypotheses[k].sensitivity;return [k,point(h.estimate),ci(h),number(h.df),h.singular?"是":"否"];
			})));
		const logistic=c.engine.strict;
		lines.push(logistic.estimable?"探索性严格成功混合模型的对数优势比为 "+decimal(logistic.logOdds)+"，95% 区间 "+ci(logistic,decimal)+"。":"严格成功的混合模型无法稳定估计。","");
	}
	lines.push("## 用量、费用与时间","","共记录 "+number(d.charges.requests)+" 个已发请求。其中 "+number(d.charges.excluded)+
		" 个来自无效或尚未完成的运行。全账本已知用量为 "+number(d.charges.tokens)+" Token，实际费用 "+usd(d.charges.actual)+"，缓存读取按未命中输入价计算后为 "+usd(d.charges.normalized)+"。","");
	if(d.charges.unreceipted || d.charges.unmeasured) lines.push("缺少回执 "+d.charges.unreceipted+" 次，未返回用量 "+d.charges.unmeasured+" 次。上述汇总只覆盖已记录用量。","");
	if(d.charges.actual===null) lines.push("未取得完整的冻结价格表。费用、每次严格交付成本和 H5 均不作零值处理。","");
	lines.push("组别费用只使用有效尝试。每次严格交付成本为组内有效尝试总费用除以严格交付次数，没有成功交付时留空。","",
		...table(["组别","请求","Token","实际费用","归一化费用","每次严格交付","墙钟分钟"],
			d.descriptive.map(s=>[groupLabel(s),number(s.requests),number(s.tokens),usd(s.cost),usd(s.normalized),s.perDelivery==null?"—":usd(s.perDelivery),minutes(s.wallMs)])),
		...table(["组别","非缓存输入","输出","缓存读","缓存写","峰值上下文","首请求命中率","首请求缓存读"],
			d.process.map(s=>[groupLabel(s),...Object.values(s.tokens).map(number),number(s.peakContext),percent(s.meanFirstHit),number(s.firstCacheRead)])),
		...table(["组别","首 Token 中位毫秒","首 Token P95 毫秒","冷启动分钟","审批分钟","排队分钟"],
			d.process.map(s=>[groupLabel(s),number(s.ttftMedian),number(s.ttftP95),minutes(s.times.coldStartMs),minutes(s.times.approvalMs),minutes(s.times.queueMs)])));
	if(d.spans.length) {
		const values=d.spans.map(s=>s.spanMs).filter(Number.isFinite);
		lines.push("首请求命中率只取每次运行开场请求的命中比例后求均值。区组跨度包含失败尝试，从最早启动到最后结束，共 "+d.spans.length+
			" 个区组，已结束区组平均 "+minutes(mean(values))+" 分钟，最长 "+minutes(Math.max(...values))+" 分钟。[逐区组明细](blocks.json)仅用于诊断。","");
	}
	lines.push("## 失败、重跑和归属核验","",
		...table(["组别","可核对阶段","已归属请求","丢弃","OOM","残留阶段","互动次数"],
			d.process.map(s=>[groupLabel(s),s.audited+"/"+s.n,s.monitored+"/"+s.total,s.dropped,s.oom,s.residue,s.interactions])));
	const failures=groupBy(d.runs.filter(r=>r.failure||r.reason||!r.valid),r=>r.reason?"区组作废":failure(r.failure??r.status));
	for(const [f,items] of failures) lines.push("- "+text(f)+"共 "+items.length+" 次，其中 "+items.filter(r=>!r.valid).length+" 次未计入有效成绩。");
	lines.push("","整体作废 "+d.voids.length+" 个区组。无效尝试的用量与费用保留在总账，H5 只使用最终有效尝试。","");
	for(const r of d.voids) lines.push("- "+text(r.blockId)+" · "+text(r.reason));
	const invalid=d.runs.filter(r=>!r.valid);
	if(invalid.length) lines.push(...table(["项目","模型","组","重复","尝试","原因","请求","Token","费用"],invalid.map(r=>[r.task,r.model,r.label,r.repeat,r.attempt,
		failure(r.reason??r.failure??r.status),r.requests,number(r.cost.tokens.total),usd(r.cost.actual)])));
	const failedChecks=groupBy(d.rows.filter(r=>r.valid).flatMap(r=>(r.outcome.checks??[]).filter(c=>!c.ok)
		.map(c=>({task:r.task,check:c.name,kind:c.name==="performance"?"性能":c.regression||c.name==="repo_tests_pass"?"回归":"功能"}))),
		c=>JSON.stringify([c.task,c.kind,c.check]));
	if(failedChecks.size) lines.push("### 未通过的检查","","同一阶段可以有多个未通过项。这里只统计有效尝试。","",
		...table(["项目","维度","检查项","阶段次数"],[...failedChecks.values()].map(rows=>[rows[0].task,rows[0].kind,rows[0].check,rows.length])));
	const replays=d.archives.flatMap(a=>(a.replays??[]).map((r,i)=>[a.experiment,i+1,r.updated?"更新后":"原版",r.count,r.identical,r.performanceOnly,
		r.count-r.identical-r.performanceOnly,r.checkpoints]));
	if(replays.length) {
		lines.push("### 独立重评","","每轮均从原始补丁重新构建提交，包含已评分的无效尝试。下表比较每轮与原始逐项判定。换评分器的结果单独保留。预算曲线只使用首份相同评分器的重评。","",
			...table(["实验","轮次","评分器","补丁","完全一致","仅性能变化","其他变化","检查点"],replays));
		const unstable=d.rows.filter(r=>new Set((r.replays??[]).filter(p=>p.updated && p.thresholdMs>0).map(p=>p.elapsed!=null && p.elapsed<=p.thresholdMs)).size>1);
		if(unstable.length)lines.push("重复计时跨过阈值的阶段如下，功能均分不受影响。","",
			...table(["模型","组","项目","阶段","尝试","各轮耗时（毫秒）","各轮阈值（毫秒）"],unstable.map(r=>{
				const times=r.replays.filter(p=>p.updated && p.thresholdMs>0);
				return [r.model,r.label,r.task,r.stage,r.attempt,times.map(p=>number(p.elapsed)).join(" / "),times.map(p=>number(p.thresholdMs)).join(" / ")];
			})));
	}
	const flags=[...new Set(d.rows.filter(r=>r.pollution).map(r=>r.task+" · "+r.model))];
	if(flags.length) lines.push("污染探针标记了 "+flags.map(text).join("、")+"。命中标识符无法证明训练集污染。","");
	lines.push("## 版本和数据范围","");
	for(const a of d.archives) lines.push("- "+text(a.experiment)+" · "+text(a.mode)+" · "+text(a.provenance?.gitHead??"历史版本未知")+" · "+text(a.provenance?.productHash??"没有构建摘要"));
	return lines;
}
function components(d) {
	const lines=["# 组件贡献与运行轨迹","","只有平衡分配的实验组间差异可用于估计组件效应。实际工具调用次数、Token 和时间重叠均为过程描述。",""];
	if(d.confirmatory) {
		lines.push("## 主效应、交互与边际收益","","下表为项目等权的探索性对比，单位为百分点。混合模型主检验详见[主报告](report.md)。","",
			...table(["比较","差异","项目级 95% 区间","结论"],Object.entries({...d.confirmatory.factors,...d.confirmatory.core}).map(([k,v])=>[k,point(v.estimate),ci(v),verdict(v)])));
	} else lines.push("缺少完整的 P3-W1 平衡设计，尚不能估计组件主效应、交互作用和边际收益。","");
	lines.push("## 规划、子代理和后台命令","",
		...table(["组别","阶段","提交规划","审批后交付","新会话","规划分钟","规划 Token","父代理 Token","子代理 Token","最大并发","重复读文件","重复写文件"],
			d.process.map(s=>[groupLabel(s),s.n,s.planStages,s.approved?s.afterApproval+"/"+s.approved:"—",s.fresh,minutes(s.activity.planningMs),
				number(s.activity.planningTokens),number(s.activity.parentTokens),number(s.activity.childTokens),s.maxConcurrency,s.activity.repeatedReads,s.activity.repeatedWrites])),
		...table(["组别","普通命令","后台启动","等待与查询","后台重叠分钟","子代理重叠分钟","尾注请求","尾注请求命中率","缓存中断","残留阶段","工作树诊断"],
			d.process.map(s=>[groupLabel(s),s.activity.shell,s.activity.backgroundCommands,s.activity.jobPolls,minutes(s.activity.backgroundOverlapMs),
				minutes(s.activity.childOverlapMs),s.activity.taskContexts,percent(s.activity.taskContextCacheRead/s.activity.taskContextPrompt),s.cacheBusts,s.residue,s.activity.diagnostics])));
	lines.push("尾注按实际请求最后一段的任务状态标记计数。旧记录没有采集这一字段时显示为破折号。命中率由附带尾注的请求的缓存读取量除以提示总量得出，不能单独说明尾注对缓存的因果影响。","");
	lines.push("规划用量是父代理用量的一部分。重叠时间基于请求时段的并集。重复读写按同一阶段不同代理显式访问的文件路径计算，无法覆盖 Shell 内的间接访问。重叠时长不能直接换算成节约的墙钟时间。","",
		"## 工具与代码变更","","分支词数量和重复长行只描述补丁形态，不参加打分。","",
		...table(["组别","工具调用","新增行","删除行","分支词变化","重复长行","Ask","文本提问","续写"],
			d.process.map(s=>[groupLabel(s),Object.entries(s.tools).map(([t,n])=>t+" × "+n).join("，")||"—",s.activity.linesAdded,s.activity.linesRemoved,
				s.activity.branchDelta,s.activity.repeatedLongLines,s.activity.ask,s.activity.questions,s.activity.continuations])));
	if(d.exploratory.length) lines.push("## 专题、探针与重置赛道","","以下为同项目、模型、重复和阶段配对后的项目均值差异。仅覆盖单项目的比较无法估计项目间区间。","",
		...table(["比较","配对","功能差异（百分点）","95% 区间","Token 差值和区间","Agent 毫秒差值和区间","成本差值和区间"],
			d.exploratory.map(s=>[s.name,s.n,point(s.score.estimate),ci(s.score),...[s.tokens,s.agentMs,s.cost].map(v=>number(v.estimate)+" "+ci(v,number))])));
	return lines;
}
function decisions(d) {
	const effect = v => Number.isFinite(v?.estimate) ? point(v.estimate) + (v.projects > 1 ? " " + ci(v) : "（单项目）") : "—";
	const lines=["# 产品决策记录","","[主报告](report.md) · [组件与运行轨迹](components.md) · [原始案例](cases.md)","",
		"## 按任务类型选择配置","",
		"原生 Pi 和完整 Harness 两列为公开需求的功能均分。各差值以百分点表示，方括号为项目级 95% 区间。正值表示完整 Harness 或开启相应组件的组得分更高。","",
		...table(["任务类型","样本来源","每组运行数","原生 Pi","完整 Harness","H111 − N","Plan 收益","子代理收益","后台任务收益","推荐配置"],
			d.decisionTable.map(r => [r.name,r.source,r.perArm||"—",percent(r.native),percent(r.harness),effect(r.difference),
				...["Plan","Subagent","Background"].map(k=>effect(r.components?.[k])),
				r.recommendation ?? (r.perArm ? "暂不推荐" : "待正式对照")])),
		"任务与样本的对应关系用于探索。成熟仓库取 A、B 两类项目等权平均。前后端场景仅覆盖 C3 第四阶段的管理界面与 API，持续开发取 C3 四阶段均分，两行使用同一批项目。64K 是上下文上限，不能表明实际写满。","",
		"主实验的 N 与 H111 各取五次重复，组件效果仅取八组平衡轮次。K 探针与 64K 专题只展示已冻结、完整配对的真实样本。没有八组对照时组件收益留空。单项目无法估计项目间区间，也不据此推荐配置。","",
		"## 按项目类别复核","",
		"仅在整体 H1 经校正有明确差异、分层区间同向且离开零时，记录有依据的功能配置建议。成本取舍另见主报告。",""];
	const main=d.confirmatory?.hypotheses?.H1;
	const rows=["A","B","C"].map(category=>{
		const s=d.confirmatory?.categories?.find(r=>r.category===category)?.H1;
		const config=recommendation(main,s)??"暂不推荐";
		return [category,point(s?.estimate),ci(s),config,!s?"待正式对照":config==="暂不推荐"?"尚无一致证据":"仅供该类任务验证"];
	});
	lines.push(...table(["类别","功能差异（百分点）","项目级 95% 区间","配置","依据"],rows),"分层比较属于探索性分析。不会根据单个案例、工具调用频率或浸泡分数调整默认设置。");
	return lines;
}
export async function writeReports(archive,out) {
	const d=archive.archives?archive:analyzeArchives([archive],{fit:false});
	const {rows,runs,charges,archives,voids,confirmatory,reason,descriptive,byTask,process:metrics,exploratory,decisionTable}=d;
	const cases=rows.map(r=>compact(r,out));
	saveJson(join(out,"summaries.json"),rows.map(({traffic,origin,...row})=>row));
	saveJson(join(out,"analysis-inputs.json"),{archives,charges,runs,voids});
	saveJson(join(out,"blocks.json"),d.spans);
	saveJson(join(out,"analysis.json"),{confirmatory,reason,descriptive,byTask,process:metrics,exploratory,decisionTable});
	saveJson(join(out,"cases.json"),cases);
	const links=["# 可复现案例库","","目录中的链接指向原始本地证据。会话和日志可能包含模型输出，分享前请先检查。原始结果不会被离线重评改写。",""];
	for(const a of archives) {
		links.push("- ["+text(a.experiment)+"]("+link(out,join(a.dir,"manifest.json"))+")");
		for(const [i,r] of (a.replays??[]).entries()) links.push("  - [重评 "+(i+1)+"]("+link(out,join(r.dir,"rescore.json"))+")");
	}
	links.push("","| 项目 | 模型 | 组别 | 重复 / 阶段 / 尝试 | 状态 | 材料 |","|---|---|---|---|---|---|");
	for(const r of cases) links.push(line([r.task,r.model,r.label,[r.repeat,r.stage,r.attempt].join(" / "),r.valid?r.cause:"排除",
		Object.entries(r.links).map(([k,url])=>"["+k+"]("+url+")").join(" · ")]));
	for(const [file,lines] of Object.entries({"report.md":report(d),"components.md":components(d),"decisions.md":decisions(d),"cases.md":links})) {
		writeFileSync(join(out,file),lines.join("\n")+"\n",{mode:0o600});
	}
	dashboard(d,out,cases);
}
