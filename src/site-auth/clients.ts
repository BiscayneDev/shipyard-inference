import type { Context } from 'hono'
import type { Account } from '../gateway/keys.js'
import type { StoredEvent } from '../operator/types.js'
import { projectFor, siteAuthConfig, verifiedToken } from './session.js'

type Signup = { id:string; email:string; joined:string; last_login:string|null; verified:boolean }

// The Auth database authorizes the caller with their own session. No service
// credential for the identity database is needed in the gateway.
export async function directory(c:Context, probe:boolean):Promise<Signup[]|null>{
  const token=verifiedToken(c)
  if(!token)return null
  const {url,anonKey}=siteAuthConfig()
  const rows:Signup[]=[]
  for(;;){
    const r=await fetch(url+'/rest/v1/rpc/inference_directory',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{apikey:anonKey,authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({probe,page_start:rows.length})
    })
    if(r.status===401||r.status===403)return null
    if(!r.ok)throw Error('Directory unavailable')
    const page=await r.json() as Signup[]
    if(!Array.isArray(page))throw Error('Invalid directory')
    rows.push(...page)
    if(page.length<250||probe)return rows.some(row=>row.id===c.get('member')?.userId && row.verified)?rows:null
  }
}

type KeySummary={id?:string;renameLocked?:boolean;label:string; status:string; created:number; suffix:string}
type Project={project:string; signup?:Omit<Signup,'id'>; keys:KeySummary[]; wallet:boolean}
type Activity={
  project:string; day:string; model:string; provider:string; requests:number; tokens:number; cost:number; last:number
  latencySamples:number; latencyTotalMs:number; slowRequests:number
}
const clean=(s?:string)=>s?.replace(/(?:sk-|Bearer\s+)\S{8,}|[a-f0-9]{64,}/gi,'[redacted]').slice(0,120)??''

export function clients(signups:Signup[], accounts:Account[], events:StoredEvent[],now:number,owner=false){
  const projects=new Map<string,Project>()
  function ensure(id:string){
    let row=projects.get(id)
    if(!row){
      row={project:clean(id),keys:[],wallet:false}
      projects.set(id,row)
    }
    return row
  }
  for(const {id,email,joined,last_login,verified} of signups){
    ensure(projectFor(id)).signup={email,joined,last_login,verified}
  }
  for(const key of accounts){
    const row=ensure(key.projectId??key.userId)
    row.wallet ||= !!key.wallet
    row.keys.push({...(owner?{id:key.keyId,renameLocked:!!key.label?.startsWith('dock:')}:{}),label:clean(key.label),status:key.status,created:key.createdAt,suffix:key.last4?.slice(-4)??''})
  }
  const groups=new Map<string,Activity>()
  for(const e of events){
    if(e.kind!=='request'||e.at>now||!Number.isFinite(e.at))continue
    // Unmatched events may carry arbitrary client-supplied IDs. Never expose them.
    const project=projects.get(e.userId??'')?.project??''
    const day=new Date(e.at).toISOString().slice(0,10)
    const model=clean(e.model)||'Unknown', provider=clean(e.provider)||'Unknown'
    const id=JSON.stringify([project,day,model,provider])
    const bucket=groups.get(id)??{project,day,model,provider,requests:0,tokens:0,cost:0,last:0,latencySamples:0,latencyTotalMs:0,slowRequests:0}
    bucket.requests++
    // Keep additive stats so the UI can regroup completions without averaging averages.
    if(Number.isFinite(e.latencyMs)&&e.latencyMs>=0){
      bucket.latencySamples++
      bucket.latencyTotalMs+=e.latencyMs
      if(e.latencyMs>=10_000)bucket.slowRequests++
    }
    bucket.tokens+=(Number(e.inputTokens)||0)+(Number(e.outputTokens)||0)
    bucket.cost+=Number(e.actualCostUsd)||0
    bucket.last=Math.max(e.at,bucket.last)
    groups.set(id,bucket)
  }
  return {now,projects:[...projects.values()],activity:[...groups.values()]}
}
