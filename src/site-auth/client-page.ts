/** The public shell contains no project data. Only the session-gated endpoint can populate it. */
export function clientPage(head:string, nav:string){
return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Administration · Shipyard Inference</title>${head}
<style>
.clients{font-variant-numeric:tabular-nums}

.clients button{margin:0}
.clients .quiet{background:transparent;color:var(--fg);padding:8px 0}
.clients .quiet:hover{text-decoration:underline}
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
#editor #caption{text-transform:none;letter-spacing:0;font-size:14px;overflow-wrap:anywhere}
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
.clients .columns.th{display:none}
.clients .entry summary{grid-template-columns:repeat(3,minmax(0,1fr));text-align:left;font-size:14px}
.clients .entry summary>*:first-child{grid-column:1/-1;font-size:16px}
.clients .entry summary span[data-label]::before{display:block;content:attr(data-label);font:11px var(--mono);color:var(--muted)}
.clients .entry summary span:last-child{grid-column:span 2}

}
body{background:#f6f5ee}
.bounds{width:min(92%,1300px);margin:auto}
.mast{background:#10273e;color:white}
.mast .bounds{min-height:72px}
.mast a{color:#c7d2de;font-size:14px;font-weight:500;text-decoration:none}
.mast .wordmark{font:bold 22px var(--serif);letter-spacing:-.055em;display:flex;align-items:center;gap:7px;color:white}
.mast nav{display:flex;align-self:stretch;gap:clamp(16px,2.5vw,36px)}
.mast nav a{display:flex;align-items:center}
.mast a:hover,.mast nav a[aria-current]{color:white}
.mast nav a[aria-current]{box-shadow:inset 0 -3px #ff7238}
.mast summary{list-style:none;background:#29445d;border-radius:50%;width:34px;height:34px;display:grid;place-items:center}
.mast details{position:relative}
.mast details>div{position:absolute;top:44px;right:0;z-index:3;background:var(--panel);color:var(--fg);padding:15px;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 32px #08223c20;min-width:164px}
.mast details button{display:block;width:100%}
.clients{font-size:14px;padding-bottom:56px}
.headline{margin:34px 0 20px;align-items:end}
#mode,.clients .th,.badge{font:500 11px/1.4 var(--mono);letter-spacing:.06em;text-transform:uppercase}
#mode{color:var(--muted);display:flex;align-items:center;gap:9px}
#mode:before{content:'';width:21px;height:2px;background:var(--orange)}
.clients h1{font-size:clamp(38px,4vw,56px);margin:7px 0 0}
.clients h2{margin:0;font:600 19px/1.4 var(--sans);letter-spacing:-.04em}
.clients .panel{margin:0;border-radius:15px;padding:clamp(18px,1.8vw,26px);min-width:0;box-shadow:0 2px 3px #19233403}
.clients .panel+.panel:not(.layout *){margin-top:18px}
.clients input:not([type=checkbox]),.clients select,.toolbar button{font:14px var(--sans);padding:10px 12px;height:42px;background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:9px}
.clients .toolbar{gap:9px}
#days{width:auto}
#refresh{padding:10px;width:42px}
#searchBtn{gap:19px;color:var(--muted)}
kbd{font:11px var(--mono);background:var(--panel2);padding:3px 6px;border-radius:4px}
.toolbar button:hover,.clients .rowlink:hover,.clients .switch button:hover,.clients .dataRow:hover{background:#f0eee6}
#state:empty{display:none}
.layout{display:grid;grid-template-columns:minmax(0,1.9fr) minmax(315px,1fr);gap:18px;align-items:stretch}
#metrics,.summaries{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
#metrics{margin:20px 0 10px}
#metrics button,.summaries div{display:block;text-align:left;font-size:13px;font-weight:400;min-width:0;background:none;padding:0 0 12px;color:var(--muted);border-radius:0}
#metrics button{border-bottom:2px solid var(--line)}
#metrics button:is(:hover,[aria-pressed=true]){color:var(--term);border-color:var(--orange)}
#metrics b,.summaries b{display:block;color:var(--fg);font:500 clamp(21px,2.1vw,34px)/1.4 var(--sans);letter-spacing:-.055em;margin-top:5px;font-variant-numeric:tabular-nums}
#bars{height:170px;position:relative;display:grid;place-items:center;color:var(--muted)}
#bars svg{width:100%;height:100%;position:absolute;inset:0;overflow:visible}
.hit{display:flex;position:absolute;inset:8px 0;align-items:stretch}
.hit button{background:none;flex:1;border-radius:0;min-width:0;padding:0;position:relative}
.hit button:is(:hover,:focus-visible){background:#e9511512}
.hit button:is(:hover,:focus-visible):before{position:absolute;left:50%;top:var(--pos);transform:translate(-50%,-50%);content:'';border:2px solid white;width:10px;height:10px;background:var(--orange);border-radius:50%}
#window,.timeline,#role{font:12px var(--mono);color:var(--muted)}
.timeline{gap:4px;margin-top:6px}
#legend{color:var(--term)}
.badge{background:#ffebd9;color:#a83508;padding:4px 10px;border-radius:20px}
.clients .rowlink,.clients .dataRow{width:100%;display:flex;text-align:left;align-items:center;gap:12px;padding:14px 0;border-top:1px solid var(--line);color:var(--fg);background:none;border-radius:0;font:500 14px/1.5 var(--sans);justify-content:space-between}
.clients .rowlink span:first-child{flex:1;min-width:0}
.clients .rowlink:first-child{border:0}
.clients .rowlink span:last-child{color:var(--muted);font-size:13px}
.clients .rowlink small{margin-top:3px}
#inbox,#leaders,#cohort{margin-top:12px}
#inbox .rowlink{padding:8px 0;gap:9px}
#inbox .rowlink small{font-size:12px;margin-top:1px}
#changeDriver:not(:empty){margin-top:12px;border-top:1px solid var(--line)}
#changeDriver .rowlink{padding-bottom:0}
#changeDriver .rowlink span:last-child{color:var(--term)}
#bars{margin-left:48px}
#scale{position:absolute;inset:1px calc(100% + 10px) 1px auto;display:flex;flex-direction:column;justify-content:space-between;text-align:right;color:var(--muted);font:11px var(--mono);white-space:nowrap}
#bars:only-child{margin-left:0}
#funnel{padding:18px 0 0}
.clients .entry .columns span.highlight{color:var(--term);font-weight:600}
.clients .entry .columns span.good{color:var(--green)}
#leaders .rowlink{position:relative;padding:13px 0}
#leaders .rowlink:before{content:"";position:absolute;bottom:0;left:0;height:2px;background:#e9a07e;width:var(--share)}
#inbox .rowlink:before{content:'';height:9px;width:9px;flex:none;background:var(--orange);border-radius:50%}
#inbox .rowlink:last-child{padding-bottom:4px}
#cohort>strong{font:42px var(--serif);letter-spacing:-.04em}
#cohort .rowlink{padding:10px 0}
.track{display:flex;height:8px;border-radius:10px;overflow:hidden;margin:12px 0 17px;background:#e4e6df}
.track i{background:#147554}
.switch{display:flex;background:var(--panel2);padding:4px;border-radius:10px;gap:3px;flex-wrap:wrap}
.clients .switch button{font-size:13px;color:var(--muted);padding:8px 12px;border-radius:7px;background:transparent}
.clients .switch [aria-pressed=true]{background:var(--panel);color:var(--fg);box-shadow:0 1px 4px #11284018}
.clients .filters{display:grid;grid-template-columns:minmax(140px,1.7fr) repeat(4,minmax(0,1fr));gap:9px;margin-top:20px}
.clients .dataRow{display:grid;grid-template-columns:minmax(0,2fr) repeat(4,minmax(0,1fr)) minmax(0,1.2fr);text-align:right;font-size:13px;gap:10px}
.clients .dataRow span:first-child{text-align:left}
.clients .dataRow.th{border-top:0;margin-top:14px;font:11px var(--mono);color:var(--muted);text-transform:uppercase}
.clients .entry .columns strong,.clients .rowlink span:first-child,.dataRow span:first-child{overflow-wrap:anywhere}
.clients .negative{color:#ae350f}
.clients .positive{color:#126344}
.clients .panel>.note:last-child{margin-bottom:0}
.clients .entry summary{font-size:14px}
.clients .entry .identity .mono{max-width:100%;overflow-wrap:anywhere}
@media(max-width:990px){
.layout{grid-template-columns:minmax(0,1fr)}
.clients .filters{grid-template-columns:repeat(2,minmax(0,1fr))}
#query{grid-column:1/-1}
.mast .bounds{padding-top:14px;gap:10px}
.mast nav{order:3;width:100%;justify-content:space-between;gap:10px}
.mast nav a{padding:10px 0 14px}
.mast .wordmark{font-size:18px}
}
@media(max-width:720px){
#metrics,.summaries{grid-template-columns:repeat(2,minmax(0,1fr))}
#metrics{gap:8px 16px;margin-top:13px}
#metrics b,.summaries b{margin:2px 0}
#bars{height:125px}
#window{font-size:10px}
.headline{margin:20px 0 16px;gap:16px}
#searchBtn{flex:1;gap:6px}
#searchBtn kbd{display:none}
.toolbar{width:100%}
.mast a{font-size:13px}
.mast .wordmark{font-size:16px;gap:3px}
.mast .tools{gap:6px}
.clients .dataRow.th{display:none}
.clients .dataRow{grid-template-columns:repeat(2,minmax(0,1fr));text-align:left;gap:8px}
.clients .dataRow span:first-child{grid-column:1/-1;font-size:15px}
.clients .dataRow span:not(:first-child):before{content:attr(data-label);display:block;font-size:11px;color:var(--muted)}
.clients .switch button{padding:8px}
.timeline{font-size:10px}
#legend{order:3;width:100%;text-align:center;min-height:14px}
}
@media(prefers-reduced-motion:no-preference){
#content>section:not([hidden]),#editor[open],.entry[open] .card{animation:enter .23s ease-out}
#bars svg{animation:enter .35s ease-out}
#refresh:disabled svg{animation:turn 1s linear infinite}
.clients button{transition:background .15s,color .15s}
@keyframes enter{from{opacity:0;transform:translateY(5px)}}
@keyframes turn{to{transform:rotate(360deg)}}
}
</style></head><body>${nav}
<header class="mast"><div class="bounds bar">
  <a class="wordmark" href="#overview"><svg viewBox="0 0 40 40" width="30" height="30" fill="currentColor" aria-hidden="true"><path d="M2 34 34 2v32zm11-5h16V13z" fill-rule="evenodd"/><circle cx="11" cy="11" r="5" fill="#ff7139"/></svg>Shipyard Inference</a>
  <nav aria-label="Admin" id="sections" hidden>
   <a href="#overview">Overview</a><a href="#projects">Clients</a><a href="#finance">Financials</a><a href="#routing">Models</a>
  </nav>
  <div class="bar tools"><a href="/dashboard/">Console ↗</a><details id="account" hidden><summary aria-label="Admin account"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 7 0 0 1 16 0"/></svg></summary><div><strong id="role"></strong><button data-signout type="button">Sign out</button></div></details></div>
</div></header>
<main class="bounds clients">
<div class="bar headline">
  <div><span id="mode">Administration</span><h1 id="heading">Overview</h1></div>
  <div class="bar toolbar">
    <button class="searchBtn" id="searchBtn" hidden>Find a client <kbd>⌘ K</kbd></button>
    <select aria-label="Period" id="days" hidden><option value="30">Last 30 days</option><option value="7">Last 7 days</option><option value="1">Today</option></select>
    <button id="refresh" title="Refresh data" aria-label="Refresh data"><svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M20 10a8 8 0 1 0-.3 5M20 4v6h-6"/></svg></button>
  </div>
</div>
<p id="state" role="status" class="note">Checking access…</p>
<a href="/login" data-signin class="btn" id="login" hidden>Sign in</a>
<section id="content" hidden>
 <section id="overviewPage">
  <div class="layout">
    <div class="panel graph">
      <div class="bar"><h2>Network activity</h2><span id="window"></span></div>
      <div id="metrics" role="group" aria-label="Choose chart metric"></div>
      <div id="bars"></div><div class="bar timeline"><span id="from"></span><output id="legend"></output><span id="to"></span></div><div id="changeDriver"></div>
    </div>
    <div class="panel queue"><div class="bar"><h2>Needs attention</h2><span id="alerts" class="badge"></span></div><div id="inbox"></div></div>
    <div class="panel"><div class="bar"><h2>Top projects</h2><a href="#projects">All clients →</a></div><div id="leaders"></div></div>
    <div class="panel"><div class="bar"><h2>Project retention</h2></div><div id="cohort"></div></div>
  </div>
 </section>
 <section id="directory" class="panel" hidden>
   <div class="bar"><div class="switch"><button id="projects">Projects</button><button id="signups">Signups</button><button id="retired">Retired</button></div><button class="quiet" id="reset">Clear filters</button></div>
   <div id="funnel" class="summaries" hidden></div><div class="filters">
    <input type="search" aria-label="Search projects, emails or key names" id="query" placeholder="Project, email, key or ID">
    <select aria-label="Model" id="model"><option value="">All models</option></select>
    <select aria-label="Provider" id="provider"><option value="">All providers</option></select>
    <select aria-label="Status" id="segment"><option value="">All activity</option></select>
    <select aria-label="Order by" id="order"><option value="last">Last request</option><option value="requests">Most requests</option><option value="cost">Highest cost</option><option value="joined">Newest first</option></select>
   </div>
   <p class="note" id="clientHint"></p>
   <div class="columns th"><span>Project</span><span>Requests</span><span>Cost</span><span>Daily chat cap</span><span>Retention</span><span>Last request</span></div>
   <div id="list"></div>
 </section>
 <section id="financePage" hidden>
  <div class="panel"><div id="financeStats" class="summaries"></div><p class="note" id="moneyNote"></p></div>
  <div class="panel"><div class="bar"><h2>Project economics</h2><div class="switch"><button id="allMoney">All</button><button id="loss">Negative margin</button><button id="gaps">Missing data</button></div></div>
  <div id="ledger"></div></div>
 </section>
 <section id="routingPage" hidden>
  <div class="panel"><div id="routeStats" class="summaries"></div><p class="note">Recorded requests only. Slow requests took at least 10 seconds. Latency excludes unsampled requests and does not measure uptime.</p></div>
  <div class="panel"><div class="bar"><h2>Traffic breakdown</h2><div class="switch"><button id="byModel">Models</button><button id="byProvider">Providers</button></div></div>
   <p class="note">Select a row to see the projects behind the traffic.</p>
   <div id="routes"></div>
  </div>
 </section>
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
const total=(rows,k)=>rows.reduce((n,r)=>n+(Number(r[k])||0),0);
let data,signups=false,retired=false,pending=false,reopen=null;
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
  const remove=kind==='deleteSignup';
  const budget=kind==='budget',revoke=kind==='revoke',create=kind==='create';
  const [title,caption,confirm,help]={
    deleteSignup:['Delete account?','Type '+p.signup?.email+' to confirm','Delete account','Permanently remove this sign-in and its sessions. This cannot be undone. Revoked key records and historical usage and financial records remain.'],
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
  value.maxLength=remove?254:64;value.type=budget?'number':'text';value.disabled=revoke;value.min='0';value.max='1000000';value.step='0.000001';
  value.value=budget?(p.dailyCapUsd??p.defaultCapUsd??''):kind==='name'?(p.customName||''):key?.label||'';
  $('confirm').textContent=confirm;$('confirm').className=revoke||remove?'danger':'';
  editor.showModal();
  if(revoke)$('cancel').focus();else{value.focus();value.select()}
  $('change').onsubmit=async e=>{
    e.preventDefault();
    if(pending)return;
    const body={action:kind,project:p.project};
    if(key)body.id=key.id;
    if(remove){
      if(value.value!==p.signup.email){$('warning').textContent='The email must match exactly.';return}
      body.confirmation=value.value;
    }else if(budget)body.dailyCapUsd=reset.checked?null:Number(value.value);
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
      const finish=()=>{editor.close();reopen=remove?null:p.project;load().then(()=>{
        if(remove&&data&&!$('content').hidden)$('state').textContent='Account deleted. Historical usage and financial records were preserved.';
      })};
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
  const note=p.signup?(signups?p.signup.email+' · '+(p.signup.verified?'Verified':'Pending'):'Joined '+date(p.signup.joined)):p.wallet?'Wallet project':p.project?'Existing project':'No matching project';
  name.append(el('span','›','mark'),el('strong',p.name),el('small',note+(p.project?' · '+count+' live '+(count===1?'key':'keys'):'')));
  summary.append(name);
  for(const [label,v] of [['Requests',number(p.requests)],['Cost',usd(p.cost)],['Daily chat cap',p.project?limit(cap):'—'],['Retention',retention[f?.retention]||'—'],['Last request',date(p.last)]]){
    const cell=el('span',v);cell.dataset.label=label;
    if(label==='Daily chat cap'&&atRisk(p)){cell.className='highlight';cell.textContent=pct(p.spentTodayUsd,cap)+' of '+limit(cap)}
    if(label==='Retention'&&f?.retention==='returning')cell.className='good';
    summary.append(cell)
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
      if(editable&&p.canDeleteSignup){
        if(count)box.append(el('small','Revoke all live keys before deleting this account.'));
        else{
          const cleanup=el('div','','actions');
          cleanup.append(action('Delete account',()=>edit(p,'deleteSignup'),true));box.append(cleanup);
        }
      }
    }
    detail('Daily chat budget · UTC',(p.spentTodayUsd!=null?usd(p.spentTodayUsd)+' used':'Spend unavailable')+' · '+limit(cap),box);
    if(f){
      const block=el('div','','block'),stats=el('div','','bar');
      const margin=f.marginUsd==null?'—':usd(f.marginUsd)+(f.marginPct==null?'':' ('+f.marginPct.toFixed(1)+'%)');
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
const headings={overview:'Overview',projects:'Clients',finance:'Financials',routing:'Models'};
let section,metric='requests',moneyFilter='allMoney',routeField='model';
const compact=n=>n.toLocaleString('en-US',{notation:'compact',maximumFractionDigits:2});
const cash=n=>n==null?'—':n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:Math.abs(n)<1?6:2});
const pct=(a,b)=>b?(100*a/b).toFixed(1)+'%':'—';
const latency=r=>r.samples?number(Math.round(r.ms/r.samples))+' ms':'—';
const traffic=rows=>({...group(rows),samples:total(rows,'latencySamples'),ms:total(rows,'latencyTotalMs'),slow:total(rows,'slowRequests')});
const live=p=>p.keys.filter(k=>k.status==='active').length;
const isRetired=p=>!p.signup&&p.keys.length>0&&p.keys.every(k=>k.status==='revoked');
const atRisk=p=>{
  const cap=p.dailyCapUsd??p.defaultCapUsd;
  return cap>0&&p.spentTodayUsd!=null&&p.spentTodayUsd>=.8*cap;
};
const segments={
  idle:['Unused · 30 days',p=>p.project&&p.f30?.requests===0],
  budget:['Near daily cap',atRisk],
  loss:['Negative margin',p=>p.f?.marginUsd<0],
  lapsed:['Lapsed',p=>p.f?.retention==='lapsed'],
  stalled:['No first key',p=>p.signup?.verified&&!p.keys.length],
  unmatched:['Unattributed',p=>!p.project],
  coverage:['Missing financials',p=>p.project&&(p.requests||p.f?.settlements)&&p.f?.marginUsd==null],
  returning:['Returning',p=>p.f?.retention==='returning'],
  newly_active:['Newly active',p=>p.f?.retention==='newly_active'],
  active:['In use',p=>p.project&&p.requests],
  uncapped:['Uncapped with live keys',p=>live(p)&&(p.dailyCapUsd??p.defaultCapUsd)==null],
  paused:['Paused',p=>(p.dailyCapUsd??p.defaultCapUsd)===0],
  slow:['Slow requests',p=>p.rows.some(r=>r.slowRequests>0)]
};
for(const [key,[label]] of Object.entries(segments))$('segment').add(new Option(label,key));
function clearFilters(){
  for(const id of ['query','model','provider','segment'])$(id).value='';
  retired=signups=false;$('order').value='last';
}
function drill(segment='',p=null,field='',name=''){
  clearFilters();
  $('segment').value=segment;
  if(field)$(field).value=name;
  if(p){reopen=p.project;retired=isRetired(p)}
  if(location.hash!=='#projects')history.pushState(null,'','#projects');
  navigate();
}
function line(box,title,description,end,run){
  const button=action('',run),main=el('span');
  button.className='rowlink';
  main.append(el('strong',title));
  if(description)main.append(el('small',description));
  button.append(main,el('span',end+' →'));
  box.append(button);
}
function overview(all,period){
  const projects=all.filter(p=>p.project),rows=all.flatMap(p=>p.rows);
  const stats=traffic(rows);
  const metrics={requests:['Requests',number],tokens:['Tokens',compact],cost:['Provider cost',cash],ms:['Avg. latency',(_,s)=>latency(s)]};
  $('metrics').replaceChildren();
  for(const [id,[label,format]] of Object.entries(metrics)){
    const b=action(label,()=>{metric=id;overview(all,period);$('metrics').querySelector('[aria-pressed=true]').focus({preventScroll:true})});
    b.setAttribute('aria-pressed',String(metric===id));
    b.append(el('b',format(stats[id],stats)));
    b.title=id==='cost'?usd(stats.cost):id==='tokens'?number(stats.tokens):label;
    $('metrics').append(b);
  }
  const series=Array.from({length:period},(_,i)=>{
    const d=day(data.now-(period-1-i)*86400000);
    const s=traffic(rows.filter(r=>r.day===d));
    return {d,n:metric==='ms'?(s.samples?s.ms/s.samples:null):s[metric],label:metrics[metric][1](s[metric],s)};
  });
  plot(series,stats.requests);
  const change=$('changeDriver');change.replaceChildren();
  const delta=p=>p.f.requests-p.f.previousRequests;
  const driver=projects.filter(p=>p.f&&delta(p)).sort((a,b)=>Math.abs(delta(b))-Math.abs(delta(a)))[0];
  if(driver){
    const diff=delta(driver);
    line(change,driver.name,number(Math.abs(diff))+(diff>0?' more':' fewer')+' requests than the prior period.','Largest change',()=>drill('',driver));
  }

  const inbox=$('inbox');inbox.replaceChildren();
  const signals=[
    ['budget','Daily budgets at 80% or more','Review today’s metered chat spend.'],
    ['loss','Negative cash margin','Recorded costs exceed channel receipts.'],
    ['lapsed','Projects went quiet','Active in the prior period only.'],
    ['stalled','Verified without a key','Check where setup stalled.'],
    ['unmatched','Unattributed requests','Inspect traffic with no project match.'],
    ['coverage','Incomplete financials','Inspect receipts and cost coverage.']
  ];
  for(const [id,title,hint] of signals){
    const matches=all.filter(segments[id][1]);
    if(matches.length)line(inbox,title,hint,number(id==='unmatched'?matches[0].requests:matches.length),()=>drill(id));
  }
  $('alerts').textContent=number(inbox.childElementCount);
  if(!inbox.children.length)inbox.append(el('p','No matching alerts for this period.','note'));
  const leaders=$('leaders');leaders.replaceChildren();
  for(const p of projects.filter(p=>p.requests).sort((a,b)=>b.requests-a.requests).slice(0,5)){
    line(leaders,p.name,number(p.requests)+' requests · '+pct(p.requests,stats.requests)+' of traffic',cash(p.cost),()=>drill('',p));
    leaders.lastChild.style.setProperty('--share',pct(p.requests,stats.requests));
  }
  if(!leaders.children.length)leaders.append(el('p','No attributed requests in this period.','note'));
  const count=id=>projects.filter(segments[id][1]).length;
  const kept=count('returning'),prior=kept+count('lapsed');
  const cohort=$('cohort');cohort.replaceChildren(el('strong',pct(kept,prior)),el('small',prior?number(kept)+' of '+number(prior)+' previously active projects returned.':'No active projects in the prior period.'));
  const track=el('div','','track'),fill=el('i');fill.style.width=prior?pct(kept,prior):'0%';track.append(fill);cohort.append(track);
  for(const id of ['active','returning','newly_active','lapsed'])line(cohort,segments[id][0],'',number(count(id)),()=>drill(id));
  cohort.append(el('small','Compared with the previous '+(period===1?'UTC day.':period+' UTC days.')));
}
function plot(series,requests){
  const area=$('bars');area.replaceChildren();
  const short=d=>date(d).slice(0,6);
  $('from').textContent=short(series[0].d);
  $('to').textContent=series.length>1?short(series.at(-1).d):'';
  $('window').textContent='Daily · UTC';
  $('legend').textContent='';
  const peak=Math.max(0,...series.map(s=>s.n));
  area.style.marginLeft=(!requests||!peak)?'0':'';
  if(!requests||!peak){
    area.textContent=!requests?'No recorded requests.':metric==='ms'?'No latency above zero recorded.':'No recorded '+(metric==='cost'?'costs.':'tokens.');
    return;
  }
  const scale=el('div');scale.id='scale';scale.setAttribute('aria-hidden','true');
  for(const n of [peak,peak/2,0]){
    const unit=metric==='cost'?'$':'';
    scale.append(el('span',unit+n.toLocaleString('en-US',{notation:'compact',maximumSignificantDigits:3})));
  }
  area.append(scale);
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 800 170');svg.setAttribute('preserveAspectRatio','none');svg.setAttribute('aria-hidden','true');
  const draw=(tag,attrs,parent=svg)=>{
    const obj=document.createElementNS(svg.namespaceURI,tag);
    for(const key in attrs)obj.setAttribute(key,attrs[key]);
    parent.append(obj);return obj;
  };
  const gradient=draw('linearGradient',{id:'shade',x2:'0%',y2:'100%'},draw('defs',{}));
  draw('stop',{offset:0,'stop-color':'#ec5719','stop-opacity':.24},gradient);
  draw('stop',{offset:1,'stop-color':'#ec5719','stop-opacity':.01},gradient);
  for(const y of [8,46.5,85,123.5,162])draw('path',{d:'M0 '+y+'H800',stroke:'#122b411a','stroke-dasharray':'4 4'});
  const overlay=el('div','','hit'),latest=series.findLast(s=>s.n!=null);
  const describe=s=>$('legend').textContent=short(s.d)+' · '+s.label;
  describe(latest);
  let points=[];
  function flush(){
    if(points.length===1)draw('circle',{cx:points[0][0],cy:points[0][1],r:5,fill:'#ea5111'});
    if(points.length>1){
      const d='M'+points.map(p=>p.join(' ')).join(' L');
      draw('path',{d:d+' V162 H'+points[0][0]+' Z',fill:'url(#shade)'});
      draw('path',{d,fill:'none',stroke:'#e65316','stroke-width':2.5,'stroke-linejoin':'round','vector-effect':'non-scaling-stroke'});
    }
    points=[];
  }
  for(const [i,s] of series.entries()){
    if(s.n==null)flush();else points.push([800*(i+.5)/series.length,162-154*s.n/peak]);
    const b=el('button');b.type='button';
    b.setAttribute('aria-label',s.d+' · '+s.label);
    b.style.setProperty('--pos',(100-100*s.n/peak)+'%');
    b.tabIndex=i===0?0:-1;
    b.onmouseenter=b.onfocus=b.onclick=()=>describe(s);
    b.onkeydown=e=>{
      const next=e.key==='ArrowRight'?b.nextElementSibling:e.key==='ArrowLeft'?b.previousElementSibling:null;
      if(next){b.tabIndex=-1;next.tabIndex=0;next.focus()}
    };
    overlay.append(b);
  }
  flush();area.append(svg,overlay);
}
function summary(id,values){
  $(id).replaceChildren(...values.map(([name,value])=>{
    const item=el('div',name);item.append(el('b',value));return item;
  }));
}
function table(id,headers,rows){
  const box=$(id);box.replaceChildren();
  function row(values,handler){
    const r=el(handler?'button':'div','',handler?'dataRow':'dataRow th');
    if(handler)r.onclick=handler;
    values.forEach((v,i)=>{
      const cell=el('span',v);cell.dataset.label=headers[i];
      if(i&&String(v).startsWith('-$'))cell.className='negative';
      r.append(cell);
    });
    box.append(r);
  }
  row(headers);
  for(const [values,handler] of rows)row(values,handler);
  if(!rows.length)box.append(el('p','No matching activity in this period.','note'));
}
function pressed(ids,selected){
  for(const id of ids)$(id).setAttribute('aria-pressed',String(id===selected));
}
function financials(all){
  const relevant=all.filter(p=>p.project&&(p.requests||p.f?.settlements||p.f?.coverage==='partial'));
  const paid=relevant.filter(p=>p.f?.revenueUsd!=null);
  const matched=paid.filter(p=>p.f.marginUsd!=null);
  const sum=(rows,key)=>rows.reduce((a,p)=>a+p.f[key],0);
  summary('financeStats',[
    ['Verified channel receipts',paid.length?cash(sum(paid,'revenueUsd')):'—'],
    ['Recorded provider cost',cash(total(all,'cost'))],
    ['Cash margin · matched only',matched.length?cash(sum(matched,'marginUsd')):'—'],
    ['Projects with margin',matched.length+' / '+relevant.length]
  ]);
  $('moneyNote').textContent='Receipts include only verified mainnet channel closes. Costs include unattributed traffic. Margin excludes projects without complete receipts and costs. A dash means data is missing.';
  pressed(['allMoney','loss','gaps'],moneyFilter);
  const shown=relevant.filter(p=>moneyFilter==='allMoney'||(moneyFilter==='loss'?p.f?.marginUsd<0:p.f?.marginUsd==null));
  const status={recorded:'Matched',unavailable:'Unavailable',partial:'Partial',unmatched:'No receipt',unpriced:'Missing cost'};
  table('ledger',['Project','Receipts','Cost','Margin','Margin %','Coverage'],shown.sort((a,b)=>b.cost-a.cost).map(p=>[
    [p.name,cash(p.f?.revenueUsd),p.f?.coverage==='unpriced'?'—':cash(p.cost),cash(p.f?.marginUsd),p.f?.marginPct==null?'—':p.f.marginPct.toFixed(1)+'%',status[p.f?.coverage]||'Unknown'],()=>drill('',p)
  ]));
}
function routes(all){
  const rows=all.flatMap(p=>p.rows),stats=traffic(rows),groups=new Map();
  summary('routeStats',[['Requests',number(stats.requests)],['Avg. latency',latency(stats)],['Slow share',pct(stats.slow,stats.samples)],['Latency samples',number(stats.samples)]]);
  pressed(['byModel','byProvider'],routeField==='model'?'byModel':'byProvider');
  for(const r of rows){
    const id=r[routeField];
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(r);
  }
  const ranked=[...groups].map(([name,items])=>({name,...traffic(items)})).sort((a,b)=>b.requests-a.requests);
  table('routes',[routeField==='model'?'Model':'Provider','Requests','Traffic','Cost','Avg. latency','Slow share'],ranked.map(r=>[
    [r.name,number(r.requests),pct(r.requests,stats.requests),cash(r.cost),latency(r),pct(r.slow,r.samples)],()=>drill('',null,routeField,r.name)
  ]));
}
function render(){
  if(!data)return;
  const days=Number($('days').value),start=day(data.now-(days-1)*86400000),q=$('query').value.trim().toLowerCase();
  const directory=section==='projects';
  const model=directory&&$('model').value,provider=directory&&$('provider').value,sort=$('order').value;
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
    if(directory&&signups&&!p.signup)continue;
    if(directory&&!signups&&(retired?!isRetired(p):isRetired(p)&&!q&&!model&&!provider&&!$('segment').value))continue;
    const name=p.name||p.signup?.email||p.keys.find(k=>k.label)?.label||(p.project?'Project · '+p.project.slice(-8):'Unattributed activity');
    const rows=byId.get(p.project)||[];
    if((model||provider)&&!rows.length)continue;
    if(directory&&q&&![name,p.signup?.email||'',p.project,...p.keys.flatMap(k=>[k.label,k.suffix,k.id||''])].join(' ').toLowerCase().includes(q))continue;
    const joined=p.signup?Date.parse(p.signup.joined):p.keys.reduce((n,k)=>Math.max(n,k.created),0);
    const result={...p,customName:p.name,name,rows,joined,f:p.windows?.[days],f30:p.windows?.[30],...group(rows)};
    if(directory&&$('segment').value&&!segments[$('segment').value][1](result))continue;
    results.push(result);
  }
  if(section==='overview')return overview(results,days);
  if(section==='finance')return financials(results);
  if(section==='routing')return routes(results);
  results.sort((a,b)=>b[sort]-a[sort]||b.joined-a.joined);
  const archived=data.projects.filter(isRetired).length;
  $('retired').textContent='Retired ('+archived+')';
  $('retired').setAttribute('aria-pressed',String(retired));
  $('projects').textContent='Projects ('+(data.projects.length-archived)+')';
  $('signups').textContent='Signups ('+data.projects.filter(p=>p.signup).length+')';
  $('projects').setAttribute('aria-pressed',String(!signups&&!retired));
  $('signups').setAttribute('aria-pressed',String(signups));
  const matched=results.filter(p=>p.project);
  $('funnel').hidden=!signups;
  if(signups)summary('funnel',[
    ['Matching accounts',matched.length],['Verified',matched.filter(p=>p.signup.verified).length],
    ['With live keys',matched.filter(p=>live(p)).length],['Used in period',matched.filter(p=>p.requests).length]
  ]);
  $('clientHint').textContent=number(matched.length)+' shown'+(matched.length<results.length?' + unattributed traffic':'')+' · '+(retired?'Key-only projects with all keys revoked. Usage history is preserved.':signups?'Registered accounts including those without keys.':'Open a project to review keys, budget and activity.')+(model||provider?' Retention and budgets reflect whole projects.':'');
  $('list').replaceChildren(...results.map(renderRow));
  if(reopen!==null){
    const opened=$('list').querySelector('details[open]');
    if(opened){opened.querySelector('summary').focus();opened.scrollIntoView({block:'nearest'})}
    else $('state').textContent='Changes saved. Clear filters to find the updated project.';
    reopen=null;
  }
  if(!results.length)$('list').append(el('p','No matches. Try another filter.','note'));
}
async function load(){
  $('refresh').disabled=true;$('login').hidden=true;
  data=null;
  for(const id of ['content','account','sections','days','searchBtn'])$(id).hidden=true;
  $('mode').textContent='Administration';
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
    $('role').textContent=data.owner?'Owner':'Read-only admin';
    $('mode').textContent=$('role').textContent+' · '+new Date(data.now).toISOString().slice(11,16)+' UTC';
    $('state').textContent='';
    for(const id of ['content','account','sections','days','searchBtn'])$(id).hidden=false;
    navigate();
  }catch{$('state').textContent='Activity unavailable. Please retry.'}
  finally{$('refresh').disabled=false}
}
$('retired').onclick=()=>{clearFilters();retired=true;render()};
$('projects').onclick=()=>{clearFilters();$('order').value='last';render()};
$('signups').onclick=()=>{clearFilters();signups=true;$('order').value='joined';render()};
$('reset').onclick=()=>{clearFilters();render()};
for(const id of ['query','days','model','provider','order','segment'])$(id).oninput=render;
for(const id of ['allMoney','loss','gaps'])$(id).onclick=()=>{moneyFilter=id;render()};
for(const id of ['byModel','byProvider'])$(id).onclick=()=>{routeField=id==='byModel'?'model':'provider';render()};
function navigate(){
  const hash=location.hash.slice(1);
  section=Object.hasOwn(headings,hash)?hash:'overview';
  $('heading').textContent=headings[section];
  document.title=headings[section]+' · Administration · Shipyard Inference';
  for(const a of $('sections').children){
    if(a.hash==='#'+section)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
  }
  for(const key in headings)$(key==='projects'?'directory':key+'Page').hidden=section!==key;
  $('account').open=false;
  window.scrollTo(0,0);
  render();
}
$('searchBtn').onclick=()=>{
  drill();
  $('query').focus();$('query').select();
};
document.addEventListener('keydown',e=>{
  if(e.key==='Escape')$('account').open=false;
  if(!editor.open&&!$('content').hidden&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
    e.preventDefault();$('searchBtn').click();
  }
});
document.addEventListener('click',e=>{if(!$('account').contains(e.target))$('account').open=false});
window.addEventListener('hashchange',navigate);
$('refresh').onclick=load;
load();
</script></body></html>`
}
