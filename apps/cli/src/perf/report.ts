import type { Data } from './index.ts';

export function render(data: Data[]) {
  return template.replace('/*DATA*/null', () => JSON.stringify(data).replaceAll('<', '\\u003c'));
}
const template = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Vibench 性能报告</title>
<style>
  :root {
    color-scheme: light;
    --page: #f5f5f4;
    --surface: #ffffff;
    --inset: #f7f7f6;
    --line: #e4e4e2;
    --ink: #191919;
    --ink-2: #5c5c5c;
    --blue: #257de0;
    --orange: #f47230;
    --aqua: #00b894;
    --yellow: #f2a600;
    --magenta: #ee7fac;
    --bad: #b4232a;
    --bad-bg: #fdecec;
    --good: #006c10;
    --good-bg: #e8f6ea;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--page);
    color: var(--ink);
    font: 15px/1.6 -apple-system, 'PingFang SC', 'Helvetica Neue', sans-serif;
    font-variant-numeric: tabular-nums;
  }
  main { max-width: 1040px; margin: 0 auto; padding: 28px 20px 64px; }
  h1 { font-size: 24px; line-height: 1.3; margin: 0; }
  h2 { font-size: 18px; margin: 0 0 2px; }
  h3 { font-size: 15px; margin: 0 0 2px; font-weight: 600; }
  p { margin: 0; }
  .sub { color: var(--ink-2); font-size: 14px; }
  .proto { display: inline-block; background: #fff4d6; border-radius: 6px; padding: 2px 10px; font-size: 13px; margin-bottom: 12px; }
  .tag { background: #fff4d6; border-radius: 4px; padding: 0 6px; font-size: 12px; font-weight: 400; white-space: nowrap; }
  section { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 20px 22px; margin-top: 16px; }
  .ranges { display: flex; gap: 6px; margin-top: 12px; font-size: 14px; flex-wrap: wrap; }
  .ranges span { border: 1px solid var(--line); background: var(--surface); border-radius: 999px; padding: 2px 12px; color: var(--ink-2); }
  .ranges .on { background: var(--ink); color: #fff; border-color: var(--ink); }

  table { width: 100%; border-collapse: collapse; margin-top: 10px; }
  th { text-align: left; font-size: 13px; font-weight: 500; color: var(--ink-2); padding: 4px 10px 6px 0; border-bottom: 1px solid var(--line); }
  td { padding: 9px 10px 9px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
  tr:last-child td { border-bottom: 0; padding-bottom: 0; }
  .n { text-align: right; white-space: nowrap; }
  td.now { font-weight: 600; }
  .state { display: inline-block; border-radius: 6px; padding: 0 8px; font-size: 13px; white-space: nowrap; }
  .state.bad { background: var(--bad-bg); color: var(--bad); }
  .state.good { background: var(--good-bg); color: var(--good); }

  .chart { position: relative; margin-top: 14px; }
  .chart svg { display: block; width: 100%; height: auto; overflow: visible; }
  .chart text { font-size: 12px; fill: var(--ink-2); }
  .chart .mark { fill: var(--ink); font-weight: 600; }
  .grid { stroke: var(--line); }
  .limit { stroke: var(--ink-2); stroke-width: 1.5; stroke-dasharray: 6 4; }
  .version { stroke: #bdbdba; }
  .tip { position: absolute; pointer-events: none; background: var(--ink); color: #fff; font-size: 13px; border-radius: 6px; padding: 5px 10px; white-space: nowrap; transform: translate(-50%, -100%); display: none; z-index: 2; }

  .slow { display: grid; grid-template-columns: 330px 1fr; gap: 22px; margin-top: 12px; }
  .list { display: flex; flex-direction: column; gap: 6px; }
  .list button { all: unset; cursor: pointer; border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; display: grid; grid-template-columns: 1fr auto; gap: 0 10px; }
  .list button:hover { background: var(--inset); }
  .list button:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
  .list button[aria-pressed='true'] { border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); }
  .list b { font-weight: 600; }
  .list small { color: var(--ink-2); font-size: 13px; }
  .bar { display: flex; gap: 2px; height: 28px; margin: 14px 0 10px; }
  .bar i { display: block; border-radius: 3px; min-width: 2px; }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 14px; }
  .legend i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 6px; }
  .road { background: var(--blue); }
  .stall { background: var(--orange); }
  .compute { background: var(--aqua); }
  .disk { background: var(--yellow); }
  .device { background: var(--magenta); }
  .why { background: var(--inset); border-radius: 8px; padding: 10px 14px; margin-top: 14px; }
  .why table { margin-top: 4px; font-size: 14px; }
  .why td { padding: 4px 10px 4px 0; border-bottom: 0; }
  @media (max-width: 760px) {
    main { padding: 18px 12px 48px; }
    section { padding: 16px 14px; }
    .slow { grid-template-columns: 1fr; }
    .opt { display: none; }
  }

  button {font:inherit;cursor:pointer}
  td,th,b {overflow-wrap:anywhere}
  .ranges button {background:white;border:1px solid var(--line);border-radius:24px;padding:4px 12px}
  .ranges button.on {background:var(--ink);color:white}
  .list {max-height:380px;overflow:auto;padding:2px}
  .list button {grid-template-columns:minmax(0,1fr) auto}
  .list small {grid-column:1/-1}
  .slow>* {min-width:0}
  .bar {gap:0;overflow:hidden}
  .bar i {min-width:0;border-radius:0}
  .agent {background:#9963da}
  .other {background:#94a3b8}
  details {border-bottom:1px solid var(--line)}
  details:last-child {border:0}
  summary {cursor:pointer;padding:11px 0;color:var(--ink)}
  summary strong {float:right}
  summary small {display:block;color:var(--ink-2);font-size:14px;margin-left:17px}
  .steps {padding:10px 14px;background:var(--inset);border-radius:8px;margin-bottom:12px}
  .step {display:grid;grid-template-columns:8em 1fr 7em;gap:10px;align-items:center;padding:3px 0;font-size:14px}
  .step span {text-align:right}
  .step i {height:8px;background:var(--blue);border-radius:2px}
  .step.gap i {background:var(--orange)}
  .step.gap {color:var(--ink-2)}
  #recordings table {margin-bottom:16px}
  #programs + h3 {margin-top:20px}
  #objects td:first-child {overflow-wrap:anywhere}
  #agent {margin-top:12px}
  @media(max-width:760px){
    table {font-size:13px}
    td,th {padding-right:5px}
    .list {max-height:215px}
    .state {padding:0 4px}
    h1 {font-size:21px}
    .steps {padding:8px}
    .step {font-size:13px;grid-template-columns:7em 1fr 6.5em;gap:6px}
  }
</style>
<main>
<h1></h1><p id="period" class="sub"></p>
<nav class="ranges"></nav>
<section><h2>和目标比</h2>
<p class="sub">即使没有请求在等待，Server 直接记录的停顿也算在内。</p>
<p class="sub">秒数取中位数。≤ 表示中位数所在档的上界。派工和新会话至少需要 5 次记录。</p><div id="targets"></div><p class="sub" id="coverage"></p><p class="sub" id="agent"></p></section>
<section><h2>每小时的变化</h2><div class="chart" id="stall"></div><div class="chart" id="refresh"></div></section>
<section><h2>最慢的几次操作</h2><div class="slow"><div class="list" id="list"></div><div id="detail"></div></div></section>
<section><h2>设备启动</h2><p class="sub" id="boot-count"></p><div id="boots"></div></section>
<section><h2>网页操作</h2><div id="pages"></div></section>
<section><h2>最费时间的查询</h2><div id="queries"></div></section>
<section><h2>最费时间的程序</h2><p class="sub">按停顿期间的 CPU 用时和采样占比估算。</p><div id="programs"></div>
<h3>按需录制</h3><p class="sub">录制时长是指定的秒数。样本覆盖从首个样本到末个样本，空闲时可能较短。</p><div id="recordings"></div></section>
<section id="compare"><h2>每一版的快慢</h2><p class="sub">按每千次请求比较停顿总时间。旧日志没有版本号。</p><div id="versions"></div></section>
<section><h2>报错</h2><p class="sub">最近 24 小时，与此前 7 天各自的最高次数和比例比较。</p><div id="errors"></div></section>
<section><h2>内存走势</h2><div class="chart" id="memory"></div><h3>各类对象的数量变化</h3><p class="sub">按来源比较时段内第一次和最后一次计数。只有一次时，增减显示为 —。</p><div id="objects"></div></section>
</main>
<script>
const ranges=/*DATA*/null;
const el=id=>document.getElementById(id);
const empty='这一版还没有记录';
const num=n=>Number(n.toFixed(2));
const text=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const time=t=>new Date(t).toLocaleString('sv-SE').slice(5,16);
const stamp=t=>new Date(t).toLocaleString('sv-SE').slice(5);
const seconds=n=>n<1000?num(n)+' 毫秒':num(n/1000)+' 秒';
const fmt=(n,unit)=>unit==='毫秒'?seconds(n):num(n)+' '+unit;
const reading=(r,u='毫秒')=>r?.value==null?'—':r.approx&&r.value===2501?'>2.5 秒':(r.approx?'≤':'')+fmt(r.value,u);
function table(id,headers,rows){
  const box=el(id);
  box.innerHTML=rows.length?'<table>'+[headers,...rows].map((row,i)=>{
    const tag=i?'td':'th';
    return '<tr>'+row.map((value,j)=>'<'+tag+' class="'+(headers[j].startsWith('*')?'opt ':'')+(j?'n ':'')+(j===1?'now':'')+'">'+(i?value:value.replace('*',''))+'</'+tag+'>').join('')+'</tr>';
  }).join('')+'</table>':'<p class="sub">'+empty+'</p>';
}
function chart(hours,id,title,limit){
  const box=el(id);
  box.innerHTML='<h3>'+title+'</h3>';
  const values=hours.map(h=>h[id]).filter(n=>n!=null);
  if(!values.length){box.innerHTML+='<p class="sub">'+empty+'</p>';return}
  const W=innerWidth<760?340:930,L=40,R=W-12;
  const max=Math.max(1,...values,limit||0)*1.1;
  const first=hours[0].at,span=hours.at(-1).at-first+3600000;
  const slot=(R-L)*3600000/span;
  const x=h=>L+(R-L)*(h.at-first)/span+slot/2,y=n=>148-116*n/max;
  let svg='',prev,mark=-100;
  for(let i=0;i<=4;i++){
    const v=max*i/4;
    svg+='<line class="grid" x1="'+L+'" y1="'+y(v)+'" x2="'+R+'" y2="'+y(v)+'"/><text x="34" y="'+(y(v)+4)+'" text-anchor="end">'+(max<10?num(v):Math.round(v))+'</text>';
  }
  for(const h of hours){
    const a=x(h),n=h[id];
    if(prev&&prev.v!==h.v){
      svg+='<line class="version" x1="'+a+'" x2="'+a+'" y1="20" y2="148"/>';
      if(a>mark+55){svg+='<text x="'+Math.min(R-44,a)+'" y="14">'+text(h.v)+'</text>';mark=a}
    }
    if(n!=null){
      if(id==='stall')svg+='<rect x="'+(a-Math.min(9,slot*.4))+'" width="'+Math.min(18,slot*.8)+'" y="'+y(n)+'" height="'+(148-y(n))+'" fill="#257de0"/>';
      else {
        if(prev?.[id]!=null&&h.at-prev.at===3600000)svg+='<line x1="'+x(prev)+'" y1="'+y(prev[id])+'" x2="'+a+'" y2="'+y(n)+'" stroke="#257de0" stroke-width="2"/>';
        svg+='<circle cx="'+a+'" cy="'+y(n)+'" r="1.8" fill="#257de0"/>';
      }
    }
    prev=h;
  }
  if(limit)svg+='<line class="limit" x1="'+L+'" x2="'+R+'" y1="'+y(limit)+'" y2="'+y(limit)+'"/>';
  box.insertAdjacentHTML('beforeend','<svg viewBox="0 0 '+W+' 155">'+svg+'</svg><p class="sub" style="display:flex;justify-content:space-between"><span>'+time(first)+'</span><b></b><span>'+time(hours.at(-1).at)+'</span></p>');
  box.querySelector('svg').onpointermove=e=>{
    const rect=e.currentTarget.getBoundingClientRect();
    const t=first+Math.floor(((e.clientX-rect.left)*W/rect.width-L)/slot)*3600000;
    const v=hours.find(h=>h.at===t)?.[id];
    box.querySelector('b').textContent=v==null?'':time(t)+' · '+num(v);
  };
}
function color(name){
  return name.includes('磁盘')?'disk':name.includes('计算')?'compute':name.includes('卡住')?'stall':name==='网络'?'road':name==='等设备'?'device':name==='等 Agent'?'agent':'other';
}
function show(slow){
  const list=el('list'),detail=el('detail');
  list.replaceChildren();detail.replaceChildren();
  if(!slow.length)list.textContent=empty;
  for(const r of slow){
    const b=document.createElement('button');
    b.innerHTML='<b>'+r.number+'. '+text(r.name)+'</b><span>'+seconds(r.ms)+'</span><small>'+time(r.at)+' · '+r.source+'</small>';
    b.onclick=()=>{
      for(const item of list.children)item.setAttribute('aria-pressed',String(item===b));
      const totals=new Map();
      for(const p of r.parts)totals.set(p.name,(totals.get(p.name)||0)+p.ms);
      detail.innerHTML='<h3>'+text(r.name)+' · '+seconds(r.ms)+'</h3><div class="bar">'+r.parts.map(p=>'<i class="'+color(p.name)+'" style="flex:'+p.ms+'"></i>').join('')+'</div><div class="legend">'+[...totals].map(([name,ms])=>'<span><i class="'+color(name)+'"></i>'+text(name)+' '+seconds(ms)+'</span>').join('')+'</div>';
      if(r.cpuMs!=null)detail.innerHTML+='<p class="sub">CPU '+seconds(r.cpuMs)+' · 读盘 '+(r.diskReadMb??'—')+' MB · 等 CPU '+(r.coreWaitMs==null?'—':seconds(r.coreWaitMs))+'</p>';
      if(r.work.length){
        detail.innerHTML+='<div class="why" id="work"></div>';
        table('work',['卡住时在做什么','用时'],r.work.map(p=>[text(p.name),seconds(p.ms)]));
      }
    };
    list.append(b);
  }
  list.firstElementChild?.click();
}
function showStarts(items){
  el('boot-count').textContent=items.length?'共 '+items.length+' 次，最近的在前。点开看每一步用时。':'这段时间没有设备启动记录。';
  el('boots').innerHTML=items.map((r,i)=>
    '<details'+(i?'':' open')+'><summary><strong>'+seconds(r.ms)+'</strong>'+stamp(r.at)+(r.cut?' · 启动中断':'')+'</summary>'+
    '<div class="steps">'+r.parts.map(p=>
      '<div class="step'+(p.name==='未分段'?' gap':'')+'">'+text(p.name)+'<i style="width:'+Math.min(100,100*p.ms/(r.ms||1))+'%"></i><span>'+seconds(p.ms)+'</span></div>'
    ).join('')+'</div></details>'
  ).join('');
}
function showRecordings(items){
  el('recordings').innerHTML=items.map((r,i)=>
    '<details'+(i?'':' open')+'><summary>'+r.source+' · '+stamp(r.at)+'<small>'+
    (r.seconds==null?'录制时长未记录':'录制时长 '+r.seconds+' 秒')+' · 样本覆盖 '+seconds(r.coverageMs)+'</small></summary>'+
    '<div id="profile'+i+'"></div></details>'
  ).join('')||'<p class="sub">这段时间没有按需录制的文件。</p>';
  items.forEach((r,i)=>table('profile'+i,['函数和位置','样本占比'],r.stack.map(([fn,file,line,pct])=>[text(fn+' · '+file+':'+line),pct+'%'])));
}
function select(i){
  const d=ranges[i];
  document.querySelector('h1').textContent=d.title;
  el('period').textContent=time(d.from)+' 到 '+time(d.to)+(d.versions.length?' · ':'')+d.versions.map(v=>v.v).join('、');
  document.querySelectorAll('nav button').forEach((b,j)=>b.classList.toggle('on',i===j));
  table('targets',['项目','现在','目标','*上一版','结果'],d.targets.map(t=>[text(t.name),reading(t,t.unit),fmt(t.limit,t.unit),reading(t.previous,t.unit),'<span class="state '+(t.missed==null?'':t.missed?'bad':'good')+'">'+(t.value==null?'暂无':t.status)+'</span>']));
  el('coverage').textContent=d.coverageText;
  el('agent').textContent=(d.targets.some(t=>t.value==null)?'暂无表示这一版还没有记录。':'')+(i?'Agent 指标见第一个时段。':'Dispatcher 看最近 7 天。')+(d.writeMs==null?'':'Router 写参数中位 '+seconds(d.writeMs))+(d.escapes?' · 转义 '+d.escapes.escaped+' / '+d.escapes.total:'');
  chart(d.hours,'stall','每小时一共卡住多少秒');
  chart(d.hours,'refresh','刷新一次 Coordinator 页面要多少毫秒',50);
  chart(d.hours,'memory','Server 内存（MB）',600);
  show(d.slow);
  showStarts(d.startups);
  showRecordings(d.recordings);
  table('versions',['版本','停顿与覆盖时间','请求','每千次卡住','刷新中位'],d.versions.map(v=>[text(v.v),text(v.coverageText),v.requests,v.stallPer1000==null?'—':num(v.stallPer1000)+' 秒',reading(v.values.refresh)]));
  table('errors',['操作与报错','次数','比例','变化'],d.errors.map(e=>[text([...new Set([e.source,e.operation,e.name,e.message,e.code].filter(Boolean))].join(' · ')),e.count,e.rate==null?'—':num(e.rate*100)+'%',e.status]));
  table('pages',['操作','次数','平均用时'],d.pages.map(p=>[text(p.name),p.n,seconds(p.ms)]));
  table('objects',['对象类型','最近数量','增减'],d.objects.map(p=>[text(p.name),p.count,p.delta==null?'—':(p.delta>0?'+':'')+p.delta]));
  for(const id of ['queries','programs'])table(id,[id==='queries'?'查询模板':'函数','合计用时'],d[id].map(p=>[text(p.name),seconds(p.value)]));
}
const nav=document.querySelector('nav');
ranges.forEach((d,i)=>{
  const b=document.createElement('button'),h=(d.to-d.from)/3600000;
  b.textContent=h%24===0?h/24+' 天':num(h)+' 小时';
  b.onclick=()=>select(i);nav.append(b);
});
const compare=document.createElement('button');
compare.textContent='和上一版比';
compare.onclick=()=>{select(ranges.findIndex(d=>d.to-d.from===30*86400000));el('compare').scrollIntoView()};
nav.append(compare);
select(0);
</script>
</html>`;
