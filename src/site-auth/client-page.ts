/** The public shell contains no project data. Only the session-gated endpoint can populate it. */
export function clientPage(head:string, nav:string){
return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Clients · Shipyard Inference</title>${head}
<style>
.clients{font-variant-numeric:tabular-nums}
.clients h1{font-size:clamp(44px,6vw,72px);margin:0}
.clients button{margin:0}
.clients .quiet{background:transparent;color:var(--fg);padding:8px 0}
.clients .quiet:hover{text-decoration:underline}
.clients .filters,.clients .stats{display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:12px;margin:22px 0}
.clients .stats{grid-template-columns:repeat(4,minmax(0,1fr));margin:0 0 22px}
.clients .stats b{display:block;font:400 clamp(27px,3vw,42px)/1.3 var(--serif);letter-spacing:-.045em}
.clients .stats span{font-size:14px;color:#d2dce3}
.clients .plot{background:var(--fg);color:var(--bg);padding:clamp(18px,3vw,32px);border-radius:16px}
#bars{height:96px;display:flex;gap:clamp(2px,.6vw,8px);align-items:end;background:repeating-linear-gradient(to top,#ffffff19 0 1px,transparent 1px 32px)}
#bars i{background:#ff8049;border-radius:3px 3px 0 0;flex:1;min-height:2px;max-width:100%;cursor:crosshair}
#bars i:hover,#bars i:focus{background:white}
#legend{margin-top:12px;color:#d2dce3;font:12px var(--mono)}
.clients .group{margin-top:30px;gap:18px}
.group button[aria-pressed=true]{box-shadow:0 2px var(--orange);font-weight:600}
.clients .columns{display:grid;grid-template-columns:minmax(0,2fr) .55fr .65fr .8fr .9fr .9fr;gap:12px;align-items:center;text-align:right}
.clients .columns>*:first-child{text-align:left}
.clients .entry{border-top:1px solid var(--line)}
.clients .entry summary{list-style:none;padding:19px 0;font-size:15px}
.clients summary::-webkit-details-marker{display:none}
.clients .entry summary:hover,.clients .entry[open] summary{color:var(--term)}
.clients small{font-weight:400;display:block;color:var(--muted);font-size:13px}
.clients .entry .card{margin:0 0 18px}
.clients .entry .bar{padding:8px 0;border-bottom:1px solid var(--line);font-size:14px}
.clients .entry h3{margin-top:14px}
.clients .columns.th{font:11px var(--mono);text-transform:uppercase;letter-spacing:.08em;margin:24px 0 10px}
.clients .mark{font:bold 18px var(--mono);color:var(--term);margin-right:8px}
.clients .entry[open] .mark{display:inline-block;transform:rotate(90deg)}
.clients .entry summary span[data-label]::before{display:none}
@media(max-width:800px){
.clients .filters,.clients .stats{grid-template-columns:repeat(2,minmax(0,1fr))}
.clients .columns.th{display:none}
.clients .entry summary{grid-template-columns:repeat(3,minmax(0,1fr));text-align:left;font-size:14px}
.clients .entry summary>*:first-child{grid-column:1/-1;font-size:16px}
.clients .entry summary span[data-label]::before{display:block;content:attr(data-label);font:11px var(--mono);color:var(--muted)}
.clients .entry summary span:last-child{grid-column:span 2}
.clients .group{margin-bottom:12px}
}
</style></head><body>${nav}
<main class="wrap clients">
<div class="bar"><span class="pill">Administration</span><a href="/dashboard/">My dashboard →</a></div>
<div class="bar"><h1>Client <em>activity.</em></h1><button id="refresh" class="quiet">Refresh ↻</button></div>
<p id="state" role="status" class="note">Checking access…</p>
<a href="/login" data-signin class="btn" id="login" hidden>Sign in</a>
<section id="content" hidden>
<div class="filters">
<input type="search" aria-label="Search projects, emails or key names" id="query" placeholder="Search projects, emails or keys">
<select aria-label="Model" id="model"><option value="">All models</option></select>
<select aria-label="Provider" id="provider"><option value="">All providers</option></select>
<select aria-label="Period" id="days"><option value="30">Last 30 days</option><option value="7">Last 7 days</option><option value="1">Today</option></select>
</div>
<div class="plot">
<div class="stats"><span>Projects in use<b id="active"></b></span><span>Requests<b id="requests"></b></span><span>Tokens<b id="tokens"></b></span><span>Provider cost<b id="cost"></b></span></div>
<div id="bars" role="group" aria-label="Requests by day"></div><div id="legend" aria-live="polite"></div>
</div>
<div class="bar group">
<div class="bar"><button class="quiet" id="projects" aria-pressed="true">Projects</button><button class="quiet" id="signups" aria-pressed="false">Signups</button></div>
<div class="bar"><button class="quiet" id="reset">Clear filters</button><select aria-label="Order by" id="order" style="width:auto"><option value="last">Last request</option><option value="requests">Most requests</option><option value="cost">Highest cost</option><option value="joined">Newest first</option></select></div>
</div>
<p class="note" id="clientHint"></p>
<div class="columns th"><span>Project</span><span>Live keys</span><span>Requests</span><span>Tokens</span><span>Cost</span><span>Last request</span></div>
<div id="list"></div>
</section></main>
<script>
const $=id=>document.getElementById(id);
const number=n=>n.toLocaleString('en-US');
const usd=n=>n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6});
const day=t=>new Date(t).toISOString().slice(0,10);
const date=t=>t?new Date(t).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}):'—';
const el=(tag,text,cls)=>{const e=document.createElement(tag);e.textContent=text??'';if(cls)e.className=cls;return e};
const total=(rows,k)=>rows.reduce((n,r)=>n+r[k],0);
let data,signups=false;
function group(rows){
  return {requests:total(rows,'requests'),tokens:total(rows,'tokens'),cost:total(rows,'cost'),last:rows.reduce((n,r)=>Math.max(n,r.last),0)};
}
function detail(label,value,box){
  const line=el('div','','bar');line.append(el('span',label),el('span',value));box.append(line);
}
function renderRow(p){
  const entry=el('details','','entry'),summary=el('summary','','columns'),name=el('span');
  name.append(el('span','›','mark'),el('strong',p.name),el('small',p.signup?'Joined '+date(p.signup.joined):p.wallet?'Wallet project':p.project?'Existing project':'No matching project'));
  summary.append(name);
  for(const [label,v] of [['Live keys',p.keys.filter(k=>k.status==='active').length],['Requests',number(p.requests)],['Tokens',number(p.tokens)],['Cost',usd(p.cost)],['Last request',date(p.last)]]){
    const cell=el('span',v);cell.dataset.label=label;summary.append(cell)
  }
  const box=el('div','','card');
  if(p.project)detail('Project ID',p.project,box);
  if(p.signup){
    detail('Email',p.signup.verified?'Verified':'Unconfirmed',box);
    detail('Last sign-in',date(p.signup.last_login),box);
  }
  if(p.keys.length){
    box.append(el('h3','API keys'));
    for(const k of p.keys)detail((k.label||'Unnamed key')+(k.suffix?' · …'+k.suffix:''),k.status+' · '+date(k.created),box);
  }
  box.append(el('h3','Model usage'));
  if(!p.rows.length)box.append(el('p','No matching requests for this period.','note'));
  const models=new Map();
  for(const r of p.rows){
    const key=r.model+' · '+r.provider;
    if(!models.has(key))models.set(key,[]);
    models.get(key).push(r);
  }
  for(const [name,rows] of models){
    const m=group(rows);detail(name,number(m.requests)+' requests · '+number(m.tokens)+' tokens · '+usd(m.cost),box);
  }
  entry.append(summary,box);return entry;
}
function render(){
  if(!data)return;
  const days=Number($('days').value),start=day(data.now-(days-1)*86400000),q=$('query').value.trim().toLowerCase();
  const model=$('model').value,provider=$('provider').value,sort=$('order').value;
  const byId=new Map();
  for(const r of data.activity){
    if(r.day<start||model&&model!==r.model||provider&&provider!==r.provider)continue;
    if(!byId.has(r.project))byId.set(r.project,[]);
    byId.get(r.project).push(r);
  }
  const source=data.projects.slice();
  if(byId.has(''))source.push({project:'',keys:[]});
  const results=[];
  for(const p of source){
    if(signups&&!p.signup)continue;
    const name=p.signup?.email||p.keys.find(k=>k.label)?.label||(p.project?'Project · '+p.project.slice(-8):'Unattributed activity');
    const rows=byId.get(p.project)||[];
    if((model||provider)&&!rows.length)continue;
    if(q&&![name,p.project,...p.keys.flatMap(k=>[k.label,k.suffix])].join(' ').toLowerCase().includes(q))continue;
    const joined=p.signup?Date.parse(p.signup.joined):p.keys.reduce((n,k)=>Math.max(n,k.created),0);
    results.push({...p,name,rows,joined,...group(rows)});
  }
  results.sort((a,b)=>b[sort]-a[sort]||b.joined-a.joined);
  $('projects').textContent='Projects ('+data.projects.length+')';
  $('signups').textContent='Signups ('+data.projects.filter(p=>p.signup).length+')';
  $('projects').setAttribute('aria-pressed',String(!signups));
  $('signups').setAttribute('aria-pressed',String(signups));
  $('clientHint').textContent=signups?'Registered accounts, including those without API keys.':'Expand a project to see key names and model usage. Unattributed requests are grouped separately.';
  const rows=results.flatMap(p=>p.rows),stats=group(rows);
  $('active').textContent=results.filter(p=>p.requests&&p.project).length;
  $('requests').textContent=number(stats.requests);$('tokens').textContent=number(stats.tokens);$('cost').textContent=usd(stats.cost);
  const series=Array.from({length:days},(_,i)=>{
    const d=day(data.now-(days-1-i)*86400000);
    return {d,n:total(rows.filter(r=>r.day===d),'requests')};
  });
  const max=Math.max(1,...series.map(s=>s.n)),legend=start+' → '+day(data.now)+' · Requests per day, UTC';
  $('legend').textContent=legend;
  $('bars').replaceChildren(...series.map(({d,n})=>{
    const bar=el('i');bar.style.height=(100*n/max)+'%';bar.title=d+' · '+number(n)+' requests';bar.tabIndex=0;
    bar.setAttribute('aria-label',bar.title);bar.setAttribute('role','img');
    bar.onmouseenter=bar.onfocus=()=>{$('legend').textContent=bar.title};
    bar.onmouseleave=bar.onblur=()=>{$('legend').textContent=legend};return bar
  }));
  $('list').replaceChildren(...results.map(renderRow));
  if(!results.length)$('list').append(el('p','No matches. Try another filter.','note'));
}
async function load(){
  $('refresh').disabled=true;$('content').hidden=true;$('login').hidden=true;
  $('state').textContent='Loading activity…';
  try{
    const r=await fetch('/api/account/admin/clients',{headers:{'X-Shipyard-Site':'1'},cache:'no-store'});
    if(!r.ok){
      $('login').hidden=r.status!==401;
      $('state').textContent=r.status===401?'Sign in to continue.':r.status===403?'This page requires administrator access.':'Activity unavailable. Please retry.';return;
    }
    data=await r.json();
    for(const key of ['model','provider']){
      const select=$(key),before=select.value;select.length=1;
      for(const value of [...new Set(data.activity.map(r=>r[key]))].sort())select.add(new Option(value,value));
      select.value=before;if(select.selectedIndex<0)select.selectedIndex=0;
    }
    $('state').textContent='Read-only · Updated '+new Date(data.now).toLocaleTimeString()+' · Costs reflect recorded provider usage.';
    render();$('content').hidden=false;
  }catch{$('state').textContent='Activity unavailable. Please retry.'}
  finally{$('refresh').disabled=false}
}
$('projects').onclick=()=>{signups=false;$('order').value='last';render()};
$('signups').onclick=()=>{signups=true;$('order').value='joined';render()};
$('reset').onclick=()=>{for(const id of ['query','model','provider'])$(id).value='';$('days').value='30';render()};
for(const id of ['query','days','model','provider','order'])$(id).oninput=render;
$('refresh').onclick=load;
load();
</script></body></html>`
}
