"use strict";
const $=id=>document.getElementById(id);
const data=JSON.parse($("data").textContent);
const esc=value=>String(value??"—").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const each=(xs,fn)=>xs.map(fn).join("");
const uniq=xs=>[...new Set(xs)];
const group=(xs,fn)=>{
	const groups=new Map();
	for(const x of xs) {
		const k=fn(x);
		if(!groups.has(k))groups.set(k,[]);
		groups.get(k).push(x);
	}
	return [...groups.values()];
};
const fmt=n=>Number.isFinite(n)?n.toLocaleString("zh-CN",{maximumFractionDigits:1}):"—";
const pct=n=>Number.isFinite(n)?Math.round(n*100)+"%":"—";
const ms=n=>!Number.isFinite(n)?"—":n<1000?Math.round(n)+" ms":n<60000?(n/1000).toFixed(1)+" s":(n/60000).toFixed(1)+" min";
const usd=n=>Number.isFinite(n)?"$"+n.toFixed(4):"未定价";
const mean=xs=>xs.length && xs.every(Number.isFinite)?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const sum=xs=>xs.every(Number.isFinite)?xs.reduce((a,b)=>a+b,0):null;
const compact=n=>!Number.isFinite(n)?"—":n>=1e6?(n/1e6).toFixed(2)+"M":n>=1e3?(n/1e3).toFixed(1)+"k":fmt(n);
const short=model=>({"qwen4-max":"Qwen 4 Max","moonshot/kimi-k3.1-pro":"Kimi K3.1 Pro","volcengine/deepseek-v4.1-flash":"DeepSeek V4.1 Flash","dry-run-model":"离线模型"}[model]??model);
const phases={P0:"P0 · C3 浸泡",P1:"P1 · 六项目预试","P3-W1":"P3 · 主实验","P3-R":"P3-R · 重置赛道",K:"K · 组件探针",P4:"P4 · 专题",custom:"自定义",legacy:"历史实验"};
const tag=label=>'<span class="tag '+(label==="H111"?"primary":"")+'">'+esc(label)+'</span>';
const phase=r=>(r.mode==="live"?"真实":"离线")+" / "+(phases[r.suite]??r.suite);
const flagged=r=>r.pollution==null?"未探测":r.pollution?"有标记":"无标记";
const options=(id,entries,all)=>{
	const old=$(id).value;
	$(id).replaceChildren(...(all?[new Option(all,"")]:[]),...entries.map(([v,s])=>new Option(s,v)));
	if([...$(id).options].some(o=>o.value===old))$(id).value=old;
};
const distinct=(items,k,label)=>uniq(items.map(r=>r[k])).map(v=>[String(v),label?label(v):v]);
const rowList=data.cases.map((r,i)=>({...r,index:i}));
const names=uniq(rowList.map(phase));
const allPhases=[...names.filter(x=>x.includes("P3 ·")), ...names.filter(x=>!x.includes("P3 ·"))];
options("phase",allPhases.map(x=>[x,x]));
const currentPhase=()=>rowList.filter(r=>phase(r)===$("phase").value);
function filters() {
	const rows=currentPhase();
	options("task",distinct(rows,"task"),"全部项目");
	options("model",distinct(rows,"model",short),"全部模型");
	options("label",distinct(rows,"label"),"全部组别");
	options("wave",distinct(rows,"wave",v=>v?"Wave "+v:"历史"),"全部波次");
	options("pollution",uniq(rows.map(flagged)).map(v=>[v,v]),"全部状态");
	options("checkpoint",["time","tokens"].flatMap(unit=>[25,50,75,100].map(v=>[unit+"-"+v,(unit==="time"?"时间":"Token")+" "+v+"%"])),"最终代码");
}
function filtered() {
	return currentPhase().filter(r=>["task","model","label","wave"].every(k=>!$(k).value || String(r[k])===$(k).value) &&
		(!$("pollution").value || flagged(r)===$("pollution").value));
}
const preference=window.matchMedia("(prefers-color-scheme:dark)");
function theme(dark) {
	document.documentElement.dataset.mode=dark?"dark":"light";
	$("theme").setAttribute("aria-pressed",String(dark));
}
theme(preference.matches);
$("theme").onclick=()=>theme(document.documentElement.dataset.mode!=="dark");
preference.addEventListener("change",()=>theme(preference.matches));
$("version").textContent=data.revision?"git "+data.revision:"历史归档";
const budget=(r,name=$("checkpoint").value)=>name?r.checkpoints.find(c=>c.name===name):r;
const band=value=>value===1?4:value>=.75?3:value>=.5?2:value>0?1:0;
let view="results",page=0,selected=null;
const pageSize=14;
const limit=xs=>xs.slice(page*pageSize,(page+1)*pageSize);
const empty=message=>'<div class="empty">'+esc(message)+'</div>';
const table=(title,headers,rows,cls="")=>'<table aria-label="'+esc(title)+'" class="'+cls+'"><thead><tr>'+each(headers,h=>'<th scope="col"'+(h[1]?' class="'+h[1]+'"':"")+'>'+esc(h[0])+'</th>')+'</tr></thead><tbody>'+rows+'</tbody></table>';
const modelName=r=>'<td class="identity">'+esc(short(r.model))+'<small>'+esc([r.task,r.topic==="custom"||r.topic==="soak"||r.topic==="primary"?"":r.topic,"r"+r.repeat].filter(Boolean).join(" · "))+'</small></td>';
const timeKey=key=>key.startsWith("time")?"时间":"Token";
function drawRows(runs,stages) {
	const maxTime=Math.max(1,...runs.map(rows=>sum(rows.map(r=>budget(r)?.agentMs??0))));
	const header=[["模型与项目"],["组别"],...stages.map(i=>["S"+i,"cell"]),["均分"],["严格交付","secondary"],["Agent 时间","secondary"],["Token","secondary"]];
	const body=each(limit(runs),items=>{
		const first=items[0];
		const values=items.map(r=>budget(r));
		const score=mean(values.map(v=>v?.score));
		const duration=sum(values.map(r=>r?.agentMs));
		const strict=items.every(r=>r.strict);
		const full=items.every(r=>budget(r));
		const count=items.filter(r=>r.strict).length;
		const hasBudget=!!$("checkpoint").value;
		const rowpick=items.some(r=>r.index===selected)?selected:first.index;
		const buttons=each(stages,n=>{
			const item=items.find(r=>r.stage===n);
			if(!item)return '<td class="cell quiet">—</td>';
			const step=budget(item);
			const marker="S"+n+" "+short(item.model)+" "+item.label+" "+(step?pct(step.score):"未评分");
			const label=step?pct(step.score):"—";
			return '<td class="cell"><button aria-label="'+esc(marker)+'" data-pick="'+item.index+'" class="stage '+(step?"c"+band(step.score):"quiet")+(item.index===selected?" selected":"")+'">'+label+'</button></td>';
		});
		const time=duration==null?"—":ms(duration)+'<br><svg width="72" height="4" aria-hidden="true" viewBox="0 0 72 4"><rect width="72" height="4" rx="2" fill="var(--line)"/><rect x="0" width="'+Math.round(duration/maxTime*72)+'" height="4" rx="2" fill="var(--accent)"/></svg>';
		return '<tr data-pick="'+rowpick+'" class="'+(rowpick===selected?"current":"")+'">'+modelName(first)+'<td>'+tag(first.label)+'</td>'+buttons+
			'<td class="metric">'+pct(score)+'</td><td class="secondary '+(hasBudget?"quiet":strict?"good":"warn")+'">'+(hasBudget?"—":count+"/"+items.length)+'</td>'+
			'<td class="secondary">'+time+'</td><td class="secondary">'+(full?compact(sum(values.map(v=>v.tokens))):"—")+'</td></tr>';
	});
	return table("阶段功能完成率",header,body,"matrix");
}
function audits(rows) {
	return table("请求核验",[["模型与项目"],["组别"],["阶段"],["匹配 / 请求"],["丢弃"],["平均首 Token"],["缓存读"],["费用"]],each(limit(rows),r=>
		'<tr data-pick="'+r.index+'" class="'+(selected===r.index?"current":"")+'">'+modelName(r)+'<td>'+tag(r.label)+'</td><td><button data-pick="'+r.index+'">S'+r.stage+'</button></td>'+
		'<td class="'+(r.audited?"good":"warn")+'">'+(r.legacy?"历史估算":fmt(r.matched)+" / "+fmt(r.seen))+'</td><td>'+fmt(r.droppedCount)+'</td><td>'+ms(r.ttft)+'</td><td>'+compact(r.read)+'</td><td>'+usd(r.actual)+'</td></tr>'));
}
function curves(rows) {
	const points=[25,50,75,100];
	const charts=group(rows, r=>r.label);
	return '<div class="curves">'+each(limit(charts),items=>{
		const legend=["时间","Token"],colors=["var(--accent)","var(--teal)"];
		let lines="",valid=0;
		for(const [i,name] of ["time","tokens"].entries()) {
			let prev=null;
			for(const [j,p] of points.entries()) {
				const reached=items.map(r=>budget(r,name+"-"+p)).filter(Boolean);
				const value=mean(reached.map(r=>+r.ok));
				if(value==null) {prev=null;continue;}
				valid++;
				const x=45+j*81+i*5,y=165-143*value;
				if(prev)lines+='<line x1="'+prev.x+'" x2="'+x+'" y1="'+prev.y+'" y2="'+y+'" stroke="'+colors[i]+'" stroke-width="2.5"/>';
				lines+='<circle cx="'+x+'" cy="'+y+'" r="4" fill="'+colors[i]+'"><title>'+legend[i]+" "+p+"% · "+pct(value)+" · "+reached.length+" 个阶段</title></circle>";
				prev={x,y};
			}
		}
		const axes=each([0,.5,1],v=>'<line x1="42" x2="300" y1="'+(165-v*143)+'" y2="'+(165-v*143)+'" stroke="var(--line)"/><text x="1" y="'+(169-v*143)+'">'+pct(v)+'</text>')+
			each(points,(v,i)=>'<text text-anchor="middle" x="'+(47+i*81)+'" y="187">'+v+'%</text>');
		return '<div class="curve"><h3>'+tag(items[0].label)+"　"+items.length+' 阶段</h3>'+(valid?'<svg viewBox="0 0 322 199" role="img" aria-label="代码通过率随预算变化">'+axes+lines+'</svg><div class="curve-key"><span class="link"><i></i>时间</span><span class="good"><i></i>Token</span></div>':
			empty(items.some(r=>r.captured.length)?"已保存检查点，需独立重评。":"没有达到检查点的记录。"))+'</div>';
	})+'</div>';
}
function inspect(r) {
	if(!r) { $("detail").innerHTML="<h2>阶段详情</h2><p>调整筛选条件后选择阶段。</p>";return; }
	const point=budget(r);
	const step=$("checkpoint").value;
	const stage=step?timeKey(step)+" "+step.split("-")[1]+"%":"最终代码";
	const tools=Object.entries(r.tools??{}).sort((a,b)=>b[1]-a[1]).map(([k,v])=>k+" × "+v).join("　");
	const props=[
		["实验组",r.label],["重复 / 尝试","r"+r.repeat+" / a"+r.attempt],["Agent 时间",ms(point?.agentMs)],["总 Token",fmt(point?.tokens)],
		["整段请求",r.legacy?"历史估算":fmt(r.matched)+" / "+fmt(r.seen)],["整段用时",ms(r.wallMs)],["排队 / 审批",ms(r.queueMs)+" / "+ms(r.approvalMs)],
		["输入 / 输出",compact(r.input)+" / "+compact(r.output)],["缓存读 / 写",compact(r.read)+" / "+compact(r.write)],["实际 / 归一化",r.actual==null?"未定价":usd(r.actual)+" / "+usd(r.normalized)],
	];
	const cause=!r.valid?"已排除":step?(point?point.ok?"代码通过":"代码未通过":"缺少重评"):r.strict?"严格交付":r.cause;
	const missing=step && !point?(r.captured.includes(step)?"检查点已捕获，尚未重评。":"本阶段未捕获该检查点。"):"";
	const intro='<div class="aside-title"><div><small>阶段详情 · '+esc(r.task)+" / S"+r.stage+'</small><h2>'+esc(short(r.model))+'</h2></div>'+tag(r.label)+'</div>';
	const badges='<div class="tags"><span class="'+((step?point?.ok:r.strict)?"good":"warn")+'">'+esc(cause)+'</span><span class="quiet">'+esc(stage)+'</span>'+(r.pollution?'<span class="warn">污染标记</span>':"")+'</div>';
	const values='<div class="score-pair"><div><span>功能完成率</span><strong>'+pct(point?.score)+'</strong></div><div><span>检查项通过</span><strong>'+(point?fmt(point.passed)+" / "+fmt(point.total):"—")+'</strong></div></div>';
	const fails=!step && r.failed.length?'<h3>未通过的检查</h3><ul>'+each(r.failed,k=>"<li>"+esc(k)+"</li>")+'</ul>':"";
	const links=each(Object.entries(r.links),([k,url])=>'<a target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">'+esc(k)+" ↗</a>");
	$("detail").innerHTML=intro+badges+values+'<p>'+missing+'</p><dl>'+each(props.slice(1),([k,v])=>"<dt>"+esc(k)+"</dt><dd>"+esc(v)+"</dd>")+
		'</dl>'+fails+(tools?'<h3>工具调用</h3><p>'+esc(tools)+'</p>':"")+(links?'<h3>本地原始记录</h3><div class="links">'+links+'</div>':"");
}
function draw() {
	const rows=filtered().filter(r=>r.valid);
	const runs=group(rows,r=>JSON.stringify([r.experiment,r.task,r.model,r.label,r.repeat,r.topic])).sort((a,b)=>{
		const x=a[0],y=b[0],rank=s=>s==="N"?"0":s==="C"?"1":s;
		return x.task.localeCompare(y.task)||x.model.localeCompare(y.model)||x.repeat-y.repeat||rank(x.label).localeCompare(rank(y.label));
	});
	const stages=uniq(rows.map(r=>r.stage)).sort((a,b)=>a-b);
	const count=view==="results"?runs.length:view==="requests"?rows.length:uniq(rows.map(r=>r.label)).length;
	const pages=Math.ceil(count/pageSize);
	if(page>=pages)page=0;
	const visible=view==="results"?limit(runs).flat():view==="requests"?limit(rows):rows;
	if(!visible.some(r=>r.index===selected))selected=visible[0]?.index??null;
	const step=$("checkpoint").value;
	const valid=rows.filter(r=>budget(r));
	$("count").textContent=runs.length+" 次有效运行 · "+rows.length+" 个阶段"+(step?" · "+valid.length+" 个检查点已评分":" · "+rows.filter(r=>r.strict).length+" 个阶段严格通过");
	$("scope").textContent=data.localWave?"本机探索性分析 · 美元与 H5 缺失。筛选只影响描述性结果。":
		$("phase").value.includes("P3 ·") && data.confirmatory?"主分析已完成，筛选仅影响描述性结果。":"当前数据仅用于描述，不作确证性推断。";
	$("measure").textContent=({results:"功能完成率",requests:"上游请求与审计记录",budgets:"检查点代码通过率"})[view];
	$("legend").innerHTML=view==="results"?'低<div class="scale">'+each([0,1,2,3,4],i=>'<span class="c'+i+'"></span>')+'</div>满分':"";
	const note=({results:"选择色块查看原始证据。S 代表阶段，功能均分按阶段等权计算。严格交付还要求回归通过、按时结束且资源清理完毕。",
		requests:"按阶段核对每次上游请求。费用包含该阶段内的重试，排除的运行另列。",budgets:"分母为实际达到且已重评的阶段数。缺失的检查点不补零。横轴为预算百分比，纵轴为代码通过率。"})[view];
	$("note").textContent=step?note+" 只有功能分、Agent 时间与 Token 使用所选检查点，其他数据覆盖完整阶段。":note;
	$("plot").innerHTML=!rows.length?empty("没有符合条件的有效记录。请修改筛选或重置。"):view==="results"?drawRows(runs,stages):view==="requests"?audits(rows):curves(rows);
	$("pages").innerHTML=pages>1?'<button data-page="-1" '+(!page?"disabled":"")+'>上一页</button>'+(page+1)+' / '+pages+'<button data-page="1" '+(page+1===pages?"disabled":"")+'>下一页</button>':"";
	inspect(rowList[selected]);
}
function resetPage() {page=0;selected=null;draw();}
$("phase").onchange=()=>{filters();resetPage();};
$("filters").onreset=e=>{e.preventDefault();for(const el of document.querySelectorAll("#filters select"))el.value="";resetPage();};
$("filters").onchange=()=>{if($("checkpoint").value && view!=="results") setView("results");else resetPage();};
function setView(v) {
	view=v;
	if(view!=="results")$("checkpoint").value="";
	for(const b of document.querySelectorAll("[data-view]"))b.setAttribute("aria-pressed",String(b.dataset.view===view));
	resetPage();
}
document.querySelector(".tabs").onclick=e=>{if(e.target.dataset.view)setView(e.target.dataset.view);};
$("pages").onclick=e=>{if(e.target.dataset.page){page+=Number(e.target.dataset.page);draw();}};
$("plot").onclick=e=>{
	const button=e.target.closest("[data-pick]");
	if(!button)return;
	selected=Number(button.dataset.pick);
	const scroll=$("plot").scrollLeft;
	draw();
	$("plot").scrollLeft=scroll;
	if(window.innerWidth<=1000) {
		$("detail").focus({preventScroll:true});
		$("detail").scrollIntoView({block:"start"});
	} else {
		$("plot").querySelector("button[data-pick='"+selected+"']")?.focus({preventScroll:true});
	}
};
$("attempt-summary").textContent="全账本排除记录 · "+data.attempts.length+" 次尝试，"+fmt(data.totals.excluded)+" 次请求";
$("attempts").innerHTML=data.attempts.length?table("排除记录",[["模型"],["项目"],["组别"],["重复"],["尝试"],["原因"],["请求"],["Token"],["费用"]],each(data.attempts,r=>"<tr>"+each([short(r.model),r.task,r.label,r.repeat,r.attempt,r.reason,r.requests,fmt(r.tokens),usd(r.actual)],v=>"<td>"+esc(v)+"</td>")+"</tr>")):empty("没有排除记录。");
$("total").textContent="全账本　"+fmt(data.totals.requests)+" 次请求　"+fmt(data.totals.tokens)+" Token　"+usd(data.totals.actual);
if(data.confirmatory) {
	$("findings").innerHTML=table(data.localWave?"本机探索性估计":"确证性分析",[["主实验"],["估计值"],["95% 下限"],["95% 上限"],["Holm p"]],each(Object.entries(data.confirmatory),([k,h])=>
		"<tr><td>"+esc(k)+"</td>"+each([h.estimate,h.lower,h.upper,h.adjusted],v=>"<td>"+(Number.isFinite(v)?v.toFixed(4):"—")+"</td>")+"</tr>"));
}
filters();
draw();
