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
.clients .columns{display:grid;grid-template-columns:minmax(0,2fr) .65fr .9fr .9fr .9fr 1fr;gap:12px;align-items:center;text-align:right}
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
#editor{width:min(92%,470px);max-width:none;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:18px;padding:clamp(20px,4vw,32px)}
#editor::backdrop{background:#11284080}
#editor h2{margin:12px 0;font-size:36px}
#editor .bar{margin-top:20px}
#editor #warning{color:var(--term)}
#editor #issued{font:14px var(--mono);resize:none}
#editor button.danger{background:#a33214}
.clients .actions{display:flex;gap:16px;align-items:center;flex-wrap:wrap}
.clients .actions button{padding:6px 0}
.clients .actions button.danger{color:var(--term)}
.clients .entry .identity{align-items:baseline;border:0;padding:0}
.clients .entry .identity strong{font:26px var(--serif);letter-spacing:-.04em}
.clients .entry .identity .mono{color:var(--muted)}
.clients .entry .keyline{gap:6px 20px}
.clients .entry .section{margin-top:20px;border-bottom:0}
.clients .entry .section h3{margin:0}
.clients .entry .section button{padding:9px 13px}
.clients .entry .block{margin-top:20px;padding:14px 18px;background:var(--panel2);border-radius:10px}
.clients .block b{font:26px var(--serif);letter-spacing:-.04em}
.clients .block span{font-size:13px;display:block;color:var(--muted)}
.clients .block .bar{border:0;align-items:flex-start}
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
<div class="bar"><span class="pill">Owner console</span><a href="/dashboard/">My dashboard →</a></div>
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
<div class="columns th"><span>Project</span><span>Requests</span><span>Cost</span><span>Daily chat cap</span><span>Retention</span><span>Last request</span></div>
<div id="list"></div>
</section>
<dialog id="editor" aria-labelledby="title" aria-describedby="help">
<form id="change" autocomplete="off">
  <span id="target" class="pill"></span>
  <h2 id="title"></h2>
  <p class="note" id="help"></p>
  <div id="field"><label id="caption" for="value"></label><input id="value" required maxlength="64" /></div>
  <label id="fallback" hidden><input type="checkbox" id="resetBudget"> <span id="defaultLimit"></span></label>
  <p id="warning" role="alert"></p>
  <div class="bar"><button type="button" id="cancel" class="quiet">Cancel</button><button type="submit" id="confirm"></button></div>
</form>
<div id="saved" hidden>
  <span class="pill">Key created</span>
  <h2 id="savedTitle">Save your <em>API key.</em></h2>
  <p class="note">This is the only time you can copy the full key. Keep it in your secret manager.</p>
  <textarea readonly id="issued" rows="3" aria-label="New API key" spellcheck="false"></textarea>
  <div class="bar"><button id="copyKey" class="quiet">Copy key</button><button id="done">I’ve saved it</button></div>
</div>
</dialog></main>
<script>
const $=id=>document.getElementById(id);
const number=n=>n.toLocaleString('en-US');
const usd=n=>n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6});
const day=t=>new Date(t).toISOString().slice(0,10);
const date=t=>t?new Date(t).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}):'—';
const el=(tag,text,cls)=>{const e=document.createElement(tag);e.textContent=text??'';if(cls)e.className=cls;return e};
const total=(rows,k)=>rows.reduce((n,r)=>n+r[k],0);
let data,signups=false,pending=false,reopen=null;
const retention={returning:'Returning',newly_active:'Newly active',lapsed:'Lapsed',inactive:'Inactive'};
const limit=n=>n==null?'Uncapped':n===0?'Paused':usd(n);
const keyName=k=>(k.label||'Unnamed key')+(k.suffix?' · …'+k.suffix:k.id?' · ID …'+k.id.slice(-6):'');
function action(text,run,danger=false){
  const b=el('button',text,danger?'quiet danger':'quiet');b.type='button';b.onclick=run;return b;
}
const editor=$('editor'),value=$('value');
editor.oncancel=e=>{if(pending||!$('saved').hidden)e.preventDefault()};
editor.onclose=()=>{$('issued').value='';$('change').onsubmit=null};
$('cancel').onclick=()=>editor.close();
$('copyKey').onclick=async()=>{
  try{await navigator.clipboard.writeText($('issued').value);$('copyKey').textContent='Copied'}
  catch{$('issued').select();$('copyKey').textContent='Copy selection manually'}
};
function edit(p,kind,key){
  const budget=kind==='budget',revoke=kind==='revoke',create=kind==='create';
  const [title,caption,confirm,help]={
    name:['Name project','Project name','Save name','Choose a name you can recognize in the project list. The project ID stays the same.'],
    budget:['Daily chat budget','Daily limit in USD','Save budget','Covers metered chat, messages and responses across all project keys. Video and decisions are separate. Resets at midnight UTC. Zero pauses metered chat. In-flight requests can exceed the limit.'],
    create:['Create API key','Key name','Create key','Choose a label for the app or agent. The full key appears only once.'],
    rename:['Rename API key','Key name','Save name','Only the label changes. Apps can keep using this key.'],
    revoke:['Revoke API key?','','Revoke key','Apps using this key will lose access within a minute. You cannot undo this.']
  }[kind];
  $('change').hidden=false;$('saved').hidden=true;editor.setAttribute('aria-labelledby','title');
  $('title').textContent=title;$('caption').textContent=caption;
  $('target').textContent=p.name+(key?' / '+keyName(key):'');
  $('help').textContent=help;$('help').append(el('small',p.project+(key?' · '+key.id:''),'mono'));$('warning').textContent='';
  $('field').hidden=revoke;$('fallback').hidden=!budget||p.dailyCapUsd==null;
  $('defaultLimit').textContent='Restore default · '+limit(p.defaultCapUsd);
  const reset=$('resetBudget');reset.checked=false;reset.onchange=()=>{value.disabled=reset.checked};
  value.type=budget?'number':'text';value.disabled=revoke;value.min='0';value.max='1000000';value.step='0.000001';
  value.value=budget?(p.dailyCapUsd??p.defaultCapUsd??''):kind==='name'?(p.customName||''):key?.label||'';
  $('confirm').textContent=confirm;$('confirm').className=revoke?'danger':'';
  editor.showModal();
  if(revoke)$('cancel').focus();else{value.focus();value.select()}
  $('change').onsubmit=async e=>{
    e.preventDefault();
    if(pending)return;
    const body={action:kind,project:p.project};
    if(key)body.id=key.id;
    if(budget)body.dailyCapUsd=reset.checked?null:Number(value.value);
    else if(!revoke){
      if(!value.value.trim()){$('warning').textContent='Enter a name.';return}
      body[kind==='name'?'name':'label']=value.value.trim();
    }
    $('warning').textContent='';
    pending=$('cancel').disabled=$('confirm').disabled=reset.disabled=value.disabled=true;
    $('confirm').textContent='Saving…';
    try{
      const r=await fetch('/api/account/admin/manage',{method:'POST',headers:{'X-Shipyard-Site':'1','Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(body)});
      const result=await r.json();
      if(!r.ok||!result.ok){$('warning').textContent=result.error?.message||result.error||'Could not save changes.';return}
      const finish=()=>{editor.close();reopen=p.project;load()};
      if(!create){finish();return}
      if(!result.key)throw Error();
      $('issued').value=result.key;$('copyKey').textContent='Copy key';
      $('change').hidden=true;$('saved').hidden=false;editor.setAttribute('aria-labelledby','savedTitle');
      $('done').onclick=finish;$('copyKey').focus();
    }catch{$('warning').textContent='Could not confirm the change. Refresh the project before retrying.'}
    finally{
      pending=$('cancel').disabled=$('confirm').disabled=reset.disabled=false;
      value.disabled=revoke||reset.checked;$('confirm').textContent=confirm;
    }
  };
}
function group(rows){
  return {requests:total(rows,'requests'),tokens:total(rows,'tokens'),cost:total(rows,'cost'),last:rows.reduce((n,r)=>Math.max(n,r.last),0)};
}
function detail(label,value,box){
  const line=el('div','','bar');line.append(el('span',label),el('span',value));box.append(line);
}
function renderRow(p){
  const entry=el('details','','entry'),summary=el('summary','','columns'),name=el('span');
  const f=p.windows?.[$('days').value],cap=p.dailyCapUsd??p.defaultCapUsd;
  const count=p.keys.filter(k=>k.status==='active').length;
  const note=p.signup?'Joined '+date(p.signup.joined):p.wallet?'Wallet project':p.project?'Existing project':'No matching project';
  name.append(el('span','›','mark'),el('strong',p.name),el('small',note+(p.project?' · '+count+' live '+(count===1?'key':'keys'):'')));
  summary.append(name);
  for(const [label,v] of [['Requests',number(p.requests)],['Cost',usd(p.cost)],['Daily chat cap',p.project?limit(cap):'—'],['Retention',retention[f?.retention]||'—'],['Last request',date(p.last)]]){
    const cell=el('span',v);cell.dataset.label=label;summary.append(cell)
  }
  const box=el('div','','card');
  if(p.project){
    const editable=data.owner===true;
    const top=el('div','','bar identity'),identity=el('div'),actions=el('div','','actions');
    identity.append(el('strong',p.name),el('small',p.project,'mono'));
    if(editable)actions.append(action('Name project',()=>edit(p,'name')),action('Edit budget',()=>edit(p,'budget')));
    top.append(identity,actions);box.append(top);
    if(p.signup){
      detail(p.signup.email,p.signup.verified?'Verified':'Unconfirmed',box);
      detail('Last sign-in',date(p.signup.last_login),box);
    }
    detail('Daily chat budget · UTC',(p.spentTodayUsd!=null?usd(p.spentTodayUsd)+' used':'Spend unavailable')+' · '+limit(cap),box);
    if(f){
      const block=el('div','','block'),stats=el('div','','bar');
      const margin=f.marginUsd==null?'—':usd(f.marginUsd)+(f.marginPct==null?'':' ('+number(f.marginPct)+'%)');
      const filtered=$('model').value||$('provider').value;
      const metrics=[['Active days',f.activeDays],['Retention',retention[f.retention]]];
      if(!filtered)metrics.unshift(['Channel revenue',f.revenueUsd==null?'—':usd(f.revenueUsd)],['Cash margin',margin]);
      for(const [label,v] of metrics){
        const item=el('div');item.append(el('span',label),el('b',v));stats.append(item);
      }
      block.append(el('strong','Whole project · '+$('days').selectedOptions[0].textContent),stats);
      block.append(el('small',number(f.requests)+' requests across all models and providers, compared with '+number(f.previousRequests)+' in the previous period.'));
      const coverage={partial:'Incomplete settlement coverage. Cash margin unavailable.',unavailable:'Settlement records unavailable.',unmatched:'No matching channel settlements for this period.',unpriced:'Missing usage or provider cost. Margin unavailable.',recorded:'Cash margin deducts recorded provider cost for this period.'};
      block.append(el('small',filtered?'Clear model and provider filters to see financials.':(f.settlements?number(f.settlements)+' verified mainnet channel settlements. ':'')+(coverage[f.coverage]||'Financials unavailable.')));
      box.append(block);
    }
    const section=el('div','','bar section');section.append(el('h3','API keys'));
    if(editable&&p.canIssue)section.append(action('Create key',()=>edit(p,'create')));
    box.append(section);
    if(editable&&!p.canIssue)box.append(el('small','New keys unavailable for this project.'));
    else if(!p.keys.length)box.append(el('small','No API keys yet.'));
    for(const k of p.keys){
      const line=el('div','','bar keyline'),info=el('div');
      info.append(el('strong',keyName(k)),el('small',k.status+' · '+date(k.created)));
      line.append(info);
      if(editable&&k.id&&k.status==='active'){
        const controls=el('div','','actions');
        controls.append(k.renameLocked?el('small','Managed by Dock'):action('Rename',()=>edit(p,'rename',k)),action('Revoke',()=>edit(p,'revoke',k),true));
        line.append(controls);
      }
      box.append(line);
    }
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
  if(reopen===p.project)entry.open=true;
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
    const name=p.name||p.signup?.email||p.keys.find(k=>k.label)?.label||(p.project?'Project · '+p.project.slice(-8):'Unattributed activity');
    const rows=byId.get(p.project)||[];
    if((model||provider)&&!rows.length)continue;
    if(q&&![name,p.signup?.email||'',p.project,...p.keys.flatMap(k=>[k.label,k.suffix,k.id||''])].join(' ').toLowerCase().includes(q))continue;
    const joined=p.signup?Date.parse(p.signup.joined):p.keys.reduce((n,k)=>Math.max(n,k.created),0);
    results.push({...p,customName:p.name,name,rows,joined,...group(rows)});
  }
  results.sort((a,b)=>b[sort]-a[sort]||b.joined-a.joined);
  $('projects').textContent='Projects ('+data.projects.length+')';
  $('signups').textContent='Signups ('+data.projects.filter(p=>p.signup).length+')';
  $('projects').setAttribute('aria-pressed',String(!signups));
  $('signups').setAttribute('aria-pressed',String(signups));
  $('clientHint').textContent=signups?'Registered accounts, including those without API keys.':'Expand a project for keys, budget and financials. Retention compares project activity across consecutive periods.';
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
  if(reopen){
    const opened=$('list').querySelector('details[open]');
    if(opened){opened.querySelector('summary').focus();opened.scrollIntoView({block:'nearest'})}
    else $('state').textContent='Changes saved. Clear filters to find the updated project.';
    reopen=null;
  }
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
    $('state').textContent=(data.owner?'Updated ':'Read-only · Updated ')+new Date(data.now).toLocaleTimeString()+' · Costs reflect recorded provider usage.';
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
