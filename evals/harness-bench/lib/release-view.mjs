import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { waveModels } from "./gateway.mjs";

const source=name=>readFileSync(new URL("../dashboard/"+name,import.meta.url),"utf8");
const hash=text=>createHash("sha256").update(text).digest("base64");
const escape=s=>String(s??"—").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const mdText=s=>escape(s).replaceAll("|","\\|").replace(/[\r\n]/g," ").replace(/([[\]_*])/g,"\\$1");
const pct=x=>Number.isFinite(x)?+(100*x).toFixed(2)+"%":"—";
const pp=x=>Number.isFinite(x)?(x>0?"+":"")+(100*x).toFixed(2)+" 个百分点":"—";
const num=(x,digits=1)=>Number.isFinite(x)?x.toLocaleString("zh-CN",{maximumFractionDigits:digits}):"—";
const ratio=x=>Number.isFinite(x)?x.toFixed(2)+"×":"—";
const fraction=(n,m)=>m?n+"/"+m:"—";
const name=model=>["Qwen4 Max","DeepSeek V4.1 Flash","Kimi K3.1 Pro"][waveModels.indexOf(model)]??model;
const metric=(title,value,note)=>'<div class="metric"><div>'+escape(title)+'</div><strong>'+escape(value)+'</strong><small>'+escape(note)+'</small></div>';
const titleFor={"P0":"P0 评分复核与性能复评","C3-D":"C3 四组诊断","VERIFY":"工具候选版验收"};
const notes={
	N:"原生 Pi",C:"Harness 核心",H000:"核心、Ask 和 Todo",H111:"完整 Harness",
	"H111-current":"完整 Harness 旧版","H111-next":"冻结候选版",
};
function decision(data) {
	const {suite,mode,arms}=data;
	if(mode!=="live") return "离线夹具演练，仅检查评测流程。";
	if(data.paused) return "样本未齐，暂不判断是否启动候选版。已完成 "+data.cases.length/4+" / 60 次运行，还有 "+data.paused.absent.length+" 次缺失。";
	if(suite==="P0") return "去掉计时后，原生 Pi 通过 "+arms.N.passed+"/"+arms.N.stages+"，H111 通过 "+arms.H111.passed+"/"+arms.H111.stages+"。";
	if(suite==="C3-D") return "H111 相对原生 Pi 为 "+pp(-data.gap)+"，"+(data.startCandidate?"进入候选版开发。":"保留当前版本。");
	return (data.canSwitch?"质量和组件护栏允许切换。":"暂缓切换。")+(data.meetsTarget?"已达到与原生 Pi 相差不超过 5 个百分点的目标。":"仍落后原生 Pi 超过 5 个百分点，需要继续迭代。");
}

function sections(data) {
	const {suite,arms,labels,telemetry,agreement,timing,cases}=data;
	const parts=[];
	const section=(title,paragraphs,head,rows)=>parts.push({title,paragraphs,head,rows});
	if (data.findings?.length) parts.push({title:"逐项复核",paragraphs:data.findings,head:[],rows:[]});
	if(data.paused) {
		const {paired,pairedBlocks,bounds,absent}=data.paused;
		section("缺失的样本",[
			"每次运行有四个阶段。基础设施失败导致整次运行无效，失败前已完成的阶段也不计分。保留全部已发请求和原始记录。",
			"如果把缺失阶段分别按最有利、最不利的情况计算，H111 相对 N 的质量差在 "+pp(bounds[0])+" 至 "+pp(bounds[1])+" 之间。这个范围只反映缺失值，不是统计置信区间。"
		],["模型","组别","重复","已尝试","原因"],absent.map(r=>[name(r.model),r.label,r.repeat,r.attempts.length,r.attempts.join(" / ")]));
		section("只比较四组都完整的配对",[
			"共有 "+pairedBlocks+" 个模型与重复组合保留了四组成绩。这里只用相同配对，后面的全体有效样本表包含未配齐的运行。两者均为描述性结果。",
		],["组别","配对数","功能＋回归","质量通过","公开功能分","严格交付","整题通过率"],
		labels.map(l=>[l,paired[l].runs,pct(paired[l].quality),fraction(paired[l].passed,paired[l].stages),pct(paired[l].functional),pct(paired[l].strict),pct(paired[l].allPassed)]));
	}
	const summary=labels.map(label=>{
		const r=arms[label], t=telemetry[label];
		return [label,pct(r.quality),pct(r.functional),fraction(r.passed,r.stages),fraction(t.checksOnly,r.stages),
			fraction(r.strictPassed,r.stages),r.timingOnly,r.episodes.length,pct(r.allPassed)];
	});
	section(data.paused?"全体有效样本的质量与交付":"质量与交付",[
		"功能＋回归按每阶段是否完整交付计分。通过全部非计时检查、正常结束、审计和清理合格才得 1 分。“只看检查”一列剔除结束与清理等过程条件。",
		"先对单次运行内的阶段等权平均，再对项目等权汇总。通过数与严格交付列展示阶段原始计数。公开功能分沿用 r3 的需求组权重，原严格交付保留当时的计时判定。",
	],["组别","功能＋回归","公开功能分","质量通过","只看检查","严格交付","仅计时失败","连续失败","整题通过率"],summary);
	if (cases.some(c=>!c.quality && (c.checksOnly || !c.clean || c.failure==="timeout"))) {
		const aborts=cases.filter(c=>c.localAbort).length;
		section("为什么没有交付",[
			"每个质量失败阶段只计一次。先看全部非计时检查，检查未过的阶段中也可能有超时。检查全过时按超时、资源残留和其他交付问题依次归类。",
			...(aborts?["其中 "+aborts+" 个阶段在命令超时后多写了一条本地取消消息。逐条核对命令、RPC、会话、发送记录和回执，确认消息为空、无响应 ID 且零用量。取消消息不增加请求数，超时照常计失败。"]:[]),
		],["组别","质量失败","检查未过","检查通过但超时","检查通过但有残留","其他交付问题","全部超时"],labels.map(label=>{
			const failed=cases.filter(c=>c.label===label && !c.quality);
			const pass=failed.filter(c=>c.checksOnly);
			const timeout=pass.filter(c=>c.failure==="timeout").length;
			const dirty=pass.filter(c=>c.failure!=="timeout" && !c.clean).length;
			return [label,failed.length,failed.length-pass.length,timeout,dirty,pass.length-timeout-dirty,
				failed.filter(c=>c.failure==="timeout").length];
		}));
	}
	if(suite==="C3-D") {
		const matched=data.paused?.paired??arms;
		section("相邻组对照",[
			data.paused?"仅比较四组都完整的配对，不能用来触发候选版。":"每组 15 次运行、60 个评分阶段。N 多通过 4 个或更多阶段才启动候选版。逐模型结果用于查找轨迹，不参与门槛判定。",
			"实际调用与质量的相关性只用于解释。若新增工具没有调用且系统、核心工具和生成参数一致，优先排查工具声明及缓存布局。"
		],["对比","质量差","诊断方向"],[["C","N","运行环境"],["H000","C","Ask 与 Todo"],["H111","H000","Plan、Subagent 与 Background"],["H111","N","完整工作台"]]
			.map(([l,r,t])=>[l+" − "+r,pp(matched[l].quality-matched[r].quality),t]));
		if(data.contrasts) {
			const span=(a,b)=>pp(a)+" 至 "+pp(b);
			section("配对结果有多稳定",[
				"四个阶段共享上下文，合成一条轨迹。以同一模型、同一重复的两条轨迹为一对，每项对照共 15 对。胜平负按左侧组的质量判断。",
				"每款模型各自有放回抽取 5 对，重复 10,000 次，取质量差的第 2.5 和 97.5 百分位。逐对剔除时也保持每款模型权重 1/3。",
				"假设配对差的正负可交换，穷举 32,768 种符号组合得到双侧 p 值。这里的区间和 p 值仅用于探索，未校正多重比较。每款只有 5 对，区间即使很窄也无法排除少见失误，结果限于 C3。",
			],["对比","质量差","胜 / 平 / 负","分层重采样区间","逐对剔除范围","双侧 p"],
			data.contrasts.map(c=>[c.left+" − "+c.right,pp(c.quality),[c.wins,c.ties,c.losses].join(" / "),
				span(c.lower,c.upper),span(...c.leaveOne),c.permutation.p<.0001?"< 0.0001":num(c.permutation.p,4)]));
			section("交付口径和过程差异",[
				"各列均为左侧组减右侧组。分钟和自测取每条四阶段轨迹合计后的配对均值。耗时包括模型在工具上等待的时间，超时按实际记录保留。",
			],["对比","功能＋回归","公开功能分","只看检查","严格交付","Agent 分钟差","自测次数差"],
			data.contrasts.map(c=>[c.left+" − "+c.right,pp(c.quality),pp(c.feature),pp(c.checksOnly),pp(c.strict),
				num(c.agentMinutes,2),num(c.selfTests,2)]));
		}
		const matrix=[];
		for(const model of waveModels) for(let repeat=1;repeat<=5;repeat++) {
			const block=cases.filter(c=>c.model===model && c.repeat===repeat);
			if(data.paused && block.length!==16) continue;
			const points=label=>block.filter(c=>c.label===label && c.quality).length;
			const mark=label=>{
				const failed=block.filter(c=>c.label===label && !c.quality).map(c=>"S"+c.stage);
				return failed.length?points(label)+"/4 · "+failed.join(" "):"4/4";
			};
			matrix.push([name(model),repeat,...labels.map(mark),points("H111")-points("N")]);
		}
		section("同一次运行内的四个阶段",[
			"每行是一组配对，格内列出质量通过数和未通过的阶段。四个阶段共享同一会话，前面出现的缺陷可能延续到后面。",
			"按整次运行观察，H111 比 N 多通过阶段的配对有 "+matrix.filter(r=>r.at(-1)>0).length+" 组，持平 "+
			matrix.filter(r=>r.at(-1)===0).length+" 组，少通过 "+matrix.filter(r=>r.at(-1)<0).length+" 组。"
		],["模型","重复",...labels,"H111 − N 阶段数"],matrix);
	}
	if(suite==="VERIFY") {
		const old=arms["H111-current"],next=arms["H111-next"];
		section("七题等权 · V1 单列",[
			"只纳入冻结后新跑的数据。K1–K6 参与过候选版选择。每个项目权重均为 1/7，V1 的四个连续阶段先在题内等权汇总。",
			"当前产物 "+data.provenance.productHash.slice(0,12)+"，候选产物 "+(data.candidate?.productHash.slice(0,12)??"未接入，仅演练流程")+"。",
			"候选版相对旧 H111 "+pp(data.delta)+"，相对原生 Pi "+pp(-data.gap)+"。按未舍入结果判断。",
			data.holdoutWarning?"V1 低于旧 H111，K 组结果可能偏乐观。保留七题判定，下轮更换保留题。":"本轮 V1 已使用，下轮更换新的保留题。"
		],["项目","N","C","旧 H111","候选版","候选 − 旧版"],Object.keys(next.projects).sort().map(k=>[k,...labels.map(l=>pct(arms[l].projects[k].quality)),pp(next.projects[k].quality-old.projects[k].quality)]));
		section("组件触发护栏",["按实际进入规划、启动子代理或创建后台任务的运行比例计数。查询、等待、取消不重复计数。"],
			["组件","探针","旧 H111","候选版","判断"],Object.entries(data.guards).map(([k,g])=>[k,g.tasks.join(" / "),fraction(g.current.hits,g.current.n),
				fraction(g.next.hits,g.next.n),g.collapsed?"暂缓切换":g.assessable?"未归零":"两版均未触发，证据不足"]));
	}
	section("逐模型对照",[
		suite==="P0"?"每款模型每组仅一次连续运行，四个阶段相互依赖。单次结果无法确定长期差距，也无法分离工具声明与运行环境的影响。":data.paused?
			"以下为全部有效运行，原计划每款模型每组 5 次。分母小于 20 个阶段的组别存在缺失。":"每款模型、每个条件固定 5 次重复。用同一组种子配对，不按中间结果增补样本。",
		"一个 Shell 调用含多次测试仍计一次。改后测试只统计能识别出最后一次编辑的阶段，命令执行成功也不能替代隐藏测试。",
	],["模型","组别","功能＋回归","质量通过","严格交付","自测调用","改后测试","Agent 中位分钟"],waveModels.flatMap(model=>labels.map(l=>{
		const r=arms[l].models[model];
		return [name(model),l,pct(r.quality),fraction(r.passed,r.stages),fraction(r.strictPassed,r.stages),r.selfTests,fraction(r.afterEdit,r.afterEditKnown),num(r.agentMedianMs/60000)];
	})));
	if(timing && suite==="P0") {
		const count=l=>timing.comparisons.reduce((n,r)=>n+r[l].passes,0);
		section("12 轮配对计时",[
			"40 条事件按固定负载重新校准的阈值复评，N 通过 "+count("N")+"/144 次，H111 通过 "+count("H111")+"/144 次。此处是同一批补丁的重复测量，不增加模型样本。",
			"40 与 80 两列是相对同机同阶段参考实现的耗时倍数，越小越快。增长列表示实现自身从 40 到 80 条的耗时倍数。每组先预热并取三次样本的中位数，再对 12 轮配对比值取中位数。",
			"原先的严格交付判定保留在上表。同一补丁的计时结果可能在阈值附近波动。标准负载每批还包括 12 次查询，双倍负载只翻倍事件数。"
		],["模型","阶段","N / 40","H111 / 40","N / 80","H111 / 80","N 增长","H111 增长","N 达线","H111 达线"],
			timing.comparisons.toSorted((x,y)=>waveModels.indexOf(x.model)-waveModels.indexOf(y.model)||x.stage-y.stage).map(r=>[name(r.model),"S"+r.stage,
				ratio(r.N.relative40),ratio(r.H111.relative40),ratio(r.N.relative80),ratio(r.H111.relative80),ratio(r.N.growth),ratio(r.H111.growth),fraction(r.N.passes,12),fraction(r.H111.passes,12)]));
	}
	if(timing && suite==="C3-D") {
		const rows=timing.comparisons.toSorted((a,b)=>waveModels.indexOf(a.model)-waveModels.indexOf(b.model)||a.stage-b.stage);
		section("四组配对计时",[
			cases.length+" 份补丁各测两档负载。同一模型、重复和阶段的四组共用一次参考测量，参考和四组轮流先跑。每档先预热再测三次，取中位数。",
			"40 和 80 两列是相对同机参考的耗时倍数，增长是同一实现的两档耗时之比。分别对每款模型实际测得的有效比值取中位数。倍数越小越快。每格计划五次，缺测不当作零耗时。",
			"达线指 40 条事件的中位耗时不超过本阶段冻结阈值。缺测不计入达线分母。计时只作诊断，保留首次严格交付结果。"
		],["模型","阶段","组别","相对参考 / 40","相对参考 / 80","增长","达线 / 有效","40 有效","80 有效"],
			rows.flatMap(r=>labels.map(l=>{
				const m=r[l];
				return [name(r.model),"S"+r.stage,l,ratio(m.relative40),ratio(m.relative80),ratio(m.growth),fraction(m.passes,m.count40),fraction(m.count40,5),fraction(m.count80,5)];
			})));
	}
	const normal=k=>{
		const r=agreement.normal[k];
		return r.known?fraction(r.equal,r.known):"未记录";
	};
	const pairedStages=data.paused?data.paused.pairedBlocks*4:agreement.pairs;
	section("工具声明与调用",[
		"同模型、同项目、同重复、同阶段配对。首个请求的系统提示哈希一致 "+fraction(agreement.systemHash,pairedStages)+"，题面一致 "+fraction(agreement.promptHash,pairedStages)+"，运行配置一致 "+fraction(agreement.settingsHash,pairedStages)+"。",
		"再核对每组普通父会话的全部请求。系统提示一致 "+normal("systemHash")+"，核心工具声明一致 "+normal("coreToolsHash")+"，模型生成参数一致 "+normal("generationHash")+"。各项分母只含该字段完整的配对，核心工具忽略缓存标记。",
		"声明体积按紧凑 JSON 的 UTF-8 字节数统计。旧归档只在完整工具哈希相同时复用首个请求的声明信息。尾注缺少记录时单独标明。",
	],["组别","工具数","声明字节","缓存标记","Ask","Todo","进入规划阶段","子代理数","后台启动","任务尾注"],labels.map(l=>{
		const t=telemetry[l];
		return [l,t.toolCounts.join(" / "),t.schemaBytes.map(x=>num(x)).join(" / "),t.breaks.join(" / "),t.calls.ask??0,t.calls.todo??0,t.plan,t.children,t.background,t.taskContexts??"未记录"];
	}));
	const extensions=["ask","todo","request_plan_mode","submit_plan","task","bash_task","task_status","task_output","task_wait","task_cancel"];
	section("扩展工具调用明细",[
		"按工具结束事件计数，包含返回错误的调用。实际启动数和触发率在组件统计中单列。submit_plan 仅在规划期出现。"
	],["工具",...labels],extensions.map(tool=>[tool,...labels.map(l=>telemetry[l].calls[tool]??0)]));
	section("有效运行的时间与用量",[
		"首 Token 等待来自宿主中继的逐请求计时，包含上游处理与传输等待。它与 Agent 时间存在重叠，不能直接当作可节约的时间。",
		"账本共发出 "+num(data.charges.requests)+" 个请求，含无效尝试 "+num(data.charges.excluded)+" 个。"+(data.charges.actual==null?"未冻结价格，费用留空。":"按归档价格计算费用。")
	],["组别","请求","总 Token","缓存读取","Agent 合计分钟","首 Token P50 秒","首 Token P95 秒","首 Token 累计分钟"],labels.map(l=>{
		const t=telemetry[l];
		return [l,num(t.requests),num(t.tokens),num(t.cacheRead),num(t.agentMs/60000),num(t.firstTokenP50/1000,2),num(t.firstTokenP95/1000,2),num(t.firstTokenMs/60000)];
	}));
	section("慢请求和重试",[
		"仅统计有效运行，包含同一会话内重试前的失败请求。上游错误按中继记录的 HTTP 400 及以上状态计数，取消的 499 单列。错误耗时可能与首 Token 等待重叠。",
		"收到成功响应头后在流内报错的请求单列，保留每次可核验的部分用量和实际耗时。首 Token 等待达到 60 秒的请求也单列。这些分组不改变成绩或重试规则。"
	],["组别","首 Token ≥ 60 秒","长等待合计分钟","首 Token 未记录","HTTP 错误","HTTP 错误分钟","流内错误","流内错误分钟","请求取消"],labels.map(l=>{
		const h=telemetry[l].health;
		return [l,h.slowWaits,num(h.slowFirstTokenMs/60000,2),h.missingTTFT,h.gatewayErrors,num(h.gatewayMs/60000,2),h.streamErrors,num(h.streamMs/60000,2),h.cancelled];
	}));
	const episodes=labels.flatMap(l=>arms[l].episodes);
	const checkNames={ordered_queries:"事件查询结果不符合契约",fifo_bounded_claims:"并发、领取状态或顺序",repo_tests_pass:"仓库测试"};
	if(data.causes) {
		const {confirmed,unassigned,affectedStages}=data.causes;
		section("补丁复核确认的根因",[
			"复核归并出 "+confirmed.length+" 项原因，影响 "+affectedStages+" 个不同阶段。"+
			(unassigned?"另有 "+unassigned+" 项连续失败尚未归因。":"所有非计时失败检查均已归因。"),
			"一个根因引发多项检查失败或跨阶段回归，只计一次。同一原因在独立运行中分别记录。评分口径、实现和自测问题按描述区分。未完成和资源残留另列。"
		],["模型","组别","项目","重复","受影响阶段","根因"],confirmed.map(c=>[
			name(c.model),c.label,c.task,c.repeat,c.stages.map(n=>"S"+n).join(" / "),c.description]));
	}
	section("缺陷与跨阶段回归",[
		"同一次运行内，同名检查从首次失败到修复记为一次连续失败。修复后再次失败另计。多项检查可能来自一个根因，表中按检查归并，根因需要结合补丁判断。",
		"质量失败 "+cases.filter(c=>!c.quality).length+" 个阶段。其中有 "+cases.filter(c=>c.checksOnly&&!c.quality).length+" 个阶段通过非计时检查，但没有满足完整交付条件。"
	],["模型","组别","项目","重复","首次","受影响阶段","检查"],episodes.map(r=>[name(r.model),r.label,r.task,r.repeat,"S"+r.first,r.affected.map(a=>"S"+a.stage).join(" / "),checkNames[r.name]??r.name]));
	return parts;
}

const tr=(values,tag="td",format=escape)=>"<tr>"+values.map(v=>"<"+tag+">"+format(v)+"</"+tag+">").join("")+"</tr>";
function htmlTable(head,body) {
	return '<div class="scroll" tabindex="0"><table><thead>'+tr(head,"th")+"</thead><tbody>"+body+"</tbody></table></div>";
}
const tableText=(head,rows)=>[head,head.map(()=>"---"),...rows].map(values=>"| "+values.map(mdText).join(" | ")+" |").join("\n");
function listing(cases,labels) {
	const select=(key,caption,values)=>'<label>'+caption+'<select data-field="'+key+'"><option value="">全部</option>'+
		values.map(s=>'<option>'+escape(s)+'</option>').join("")+'</select></label>';
	const filters=select("model","模型",waveModels.map(name))+select("label","组别",labels)+select("task","项目",uniq(cases.map(c=>c.task)))+
		select("cause","结果",uniq(cases.map(c=>c.cause)));
	const body=cases.map(c=>{
		const attrs={model:name(c.model),label:c.label,cause:c.cause,task:c.task};
		const links='<a href="'+c.file+'.json">评分</a> · <a href="'+c.file+'.patch">补丁</a>';
		const cols=[name(c.model),c.label,c.task,"R"+c.repeat+" / S"+c.stage,c.attempt,pct(c.feature),c.quality?"通过":"失败",c.cause,num(c.agentMs/60000),c.requests,c.process.selfTests];
		return '<tr '+Object.entries(attrs).map(([k,v])=>'data-'+k+'="'+escape(v)+'"').join(" ")+' class="'+(c.quality?c.strict?"clean":"slow":"fail")+'">'+
			cols.map(item=>"<td>"+escape(item)+"</td>").join("")+"<td>"+links+"</td></tr>";
	}).join("");
	return '<section id="cases"><h2>逐阶段证据</h2><div id="filters">'+filters+
		'<button type="button">重置</button><output aria-live="polite">'+cases.length+' 个阶段</output></div>'+
		htmlTable(["模型","组别","项目","重复 / 阶段","尝试","功能分","质量","结果","分钟","请求","自测","证据"],body)+'</section>';
}
const uniq=values=>[...new Set(values)];
export function renderRelease(data) {
	const parts=sections(data);
	const {labels,arms,provenance,cases}=data;
	const title=titleFor[data.suite]+(data.paused?" · 暂停时复核":""),lead=decision(data);
	const subtitle=[data.mode==="live"?"真实模型":"离线夹具",data.experiment,"Pi "+provenance.sdk,"WS "+provenance.protocol,
		"构建 "+provenance.productHash.slice(0,12),"每容器 "+data.quota.cpus+" CPU / "+data.quota.memory.replace(/g$/," GiB")].join(" · ");
	const chart=labels.map(label=>{
		const r=arms[label];
		const bar=(fraction,cls)=>'<div class="rail"><span class="'+cls+'" style="width:'+(fraction*100)+'%"></span></div><b>'+pct(fraction)+'</b>';
		return '<div class="arm"><div><strong>'+escape(label)+'</strong><small>'+notes[label]+'</small></div><div class="bars">'+
			bar(r.quality,"quality")+bar(r.strict,"strict")+'</div></div>';
	}).join("");
	const css=source("release.css"), js=source("release.js");
	const links=[["报告正文","report.md"],["逐阶段 CSV","stages.csv"],["结构化结果","release.json"],["冻结设计","design.json"],
		...(data.timing?[["计时样本","timing.jsonl"],["计时摘要","timing.json"]]:[]),["文件校验","SHA256SUMS.txt"]];
	const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
		'<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\';script-src \'sha256-'+hash(js)+'\';base-uri \'none\';form-action \'none\'">'+
		'<title>'+escape(title)+' · Pi Harness</title><style>'+css+'</style></head><body><main><nav><b>PI HARNESS　/　LOCAL BENCHMARK</b><a href="#cases">逐阶段证据 ↓</a></nav>'+
		'<header><p class="stamp">'+escape(subtitle)+'</p><h1>'+escape(title)+'</h1><p class="lead">'+escape(lead)+'</p></header>'+
		'<div class="metrics">'+metric("有效运行",cases.reduce((n,c)=>n+Number(c.stage===1),0),cases.length+" 个阶段")+
		metric("有效请求",num(data.charges.requests-data.charges.excluded),"已剔除无效尝试")+
		metric("有效请求对账",fraction(cases.reduce((n,c)=>n+c.matched,0),data.charges.requests-data.charges.excluded),"逐请求核对")+
		metric(data.timing?"送测负载数":"完整配对区组",data.timing?(data.suite==="P0"?672:2*(60+cases.length)):(data.paused?.pairedBlocks??agreementCount(cases)),
			data.timing?(data.suite==="P0"?"12 轮 · 两档负载":"含参考 · 两档负载"):"固定样本与种子")+'</div>'+
		'<section class="comparison"><div class="titleline"><h2>同组质量与严格交付</h2><div><i></i>功能＋回归 <i class="strict"></i>严格交付</div></div>'+chart+'</section>'+
		parts.map(({title,paragraphs,head,rows},i)=>'<section><div class="titleline"><h2>'+escape(title)+'</h2><span class="idx">'+String(i+1).padStart(2,"0")+'</span></div>'+
			paragraphs.map(t=>"<p>"+escape(t)+"</p>").join("")+(!head.length?"":rows.length?htmlTable(head,rows.map(r=>tr(r)).join("")):"<p>本轮没有此类失败。</p>")+'</section>').join("")+
		listing(cases,labels)+'<footer>'+links.map(([text,file])=>'<a href="'+file+'">'+text+"</a>").join("")+'</footer></main><script>'+js+'</script></body></html>';
	const markdown=["# "+title,mdText(subtitle),"**"+lead+"**",...parts.map(s=>"## "+s.title+"\n\n"+s.paragraphs.map(mdText).join("\n\n")+"\n\n"+
		(!s.head.length?"":s.rows.length?tableText(s.head,s.rows):"本轮没有此类失败。")),"## 逐阶段证据",
		"[打开离线筛选表](index.html#cases) · [逐阶段明细](stages.csv) · [完整数据](release.json) · [冻结设计](design.json)"].join("\n\n")+"\n";
	return {html,markdown};
}
const agreementCount=cases=>new Set(cases.map(c=>c.blockId)).size;

export function writeComparison(reports,out) {
	const intro="先看各组质量变化，再看 H111 相对同期原生 Pi 的变化。单次运行的多阶段先等权汇总，再按项目等权。正负号均为当前版减上版，差值只描述本轮观测。";
	const markdown=["# 发版前后对照",intro];
	const blocks=[];
	const section=(title,paragraphs,head=[],rows=[])=>{
		markdown.push("## "+mdText(title),...paragraphs.map(mdText));
		if(rows.length) markdown.push(tableText(head,rows));
		blocks.push("<section><h2>"+escape(title)+"</h2>"+paragraphs.map(p=>"<p>"+escape(p)+"</p>").join("")+
			(rows.length?htmlTable(head,rows.map(r=>tr(r)).join("")):"")+"</section>");
	};
	const diff=x=>Number.isFinite(x)?(x>0?"+":"")+num(x,2):"—";
	for(const r of reports) {
		if(!r.comparable) {
			section(r.suite+" · 无法比较",r.reasons);
			continue;
		}
		const labels=Object.entries(r.labels).sort(([a],[b])=>a.localeCompare(b));
		const context=[
			"配对 "+num(r.matched)+" 个阶段。上版构建 "+r.before.product.slice(0,12)+"，当前版 "+r.after.product.slice(0,12)+"。"+
			(r.before.product===r.after.product?"两边使用相同产物，不能据此断言版本改善。":""),
			"回归列为至少一项回归或仓库测试失败的阶段比例变化。修复和新增失败按阶段计数，同一根因可能跨阶段。"
		];
		if(r.adjustedQuality!=null) context.push("H111 相对 N 的质量差变化 "+pp(r.adjustedQuality)+"。");
		if(!r.timing) context.push("两版计时阈值不同，严格交付差留空。");
		section(r.suite+" · 质量",context,
			["组别","上版质量","当前质量","质量差","功能差","回归失败差","严格交付差","修复","新增失败"],
			labels.map(([l,v])=>[l,pct(v.quality.before),pct(v.quality.after),pp(v.quality.delta),pp(v.feature.delta),pp(v.regression.delta),
				pp(v.strict?.delta),v.fixed,v.lost]));
		section(r.suite+" · 资源变化",[
			"时间按整次运行计。请求、Token 和美元按有效样本求和。计价标准缺失、不同或用量不完整时，成本差留空。",
			"上版发出 "+num(r.before.requests)+" 个请求，其中排除 "+num(r.before.excluded)+" 个。当前版发出 "+num(r.after.requests)+" 个，其中排除 "+num(r.after.excluded)+" 个。"
		],["组别","中位分钟差","P90 分钟差","请求差","Token 差","缓存读取差","美元差"],
			labels.map(([l,v])=>[l,diff(v.median.delta),diff(v.p90.delta),diff(v.requests?.delta),diff(v.tokens?.delta),diff(v.cacheRead?.delta),diff(v.cost?.delta)]));
		const projectEntries=labels.filter(([l])=>!r.labels.H111 || ["N","C","H111"].includes(l));
		section(r.suite+" · 分项质量",["每行代表一个项目或一款模型的配对观测。所有组件组、用量分项和补丁所在路径保留在结构化数据中。"],
			["组别","项目或模型","阶段数","上版质量","当前质量","质量差","修复","新增失败"],
			projectEntries.flatMap(([label,v])=>[...Object.entries(v.projects),...Object.entries(v.models)].map(([k,p])=>
				[label,name(k),p.stages,pct(p.quality.before),pct(p.quality.after),pp(p.quality.delta),p.fixed,p.lost])));
		if(r.changes.length) section(r.suite+" · 交付变化",[],["项目","模型","组别","重复","阶段","变化","未通过检查"],
			r.changes.map(c=>[c.task,name(c.model),c.label,c.repeat,c.stage,c.quality>0?"修复":"新增失败",c.failed.join(" · ")||"完成或清理条件"]));
	}
	const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
		'<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\';base-uri \'none\';form-action \'none\'">'+
		'<title>发版前后对照 · Pi Harness</title><style>'+source("release.css")+'</style></head><body><main><nav><b>PI HARNESS　/　LOCAL BENCHMARK</b>'+
		'<a href="comparison.json">结构化结果</a></nav><header><h1>发版前后对照</h1><p class="lead">'+intro+'</p></header>'+
		blocks.join("")+'<footer><a href="report.md">报告正文</a></footer></main></body></html>';
	writeFileSync(join(out,"index.html"),html,{mode:0o600,flag:"wx"});
	writeFileSync(join(out,"report.md"),markdown.join("\n\n")+"\n",{mode:0o600,flag:"wx"});
}
