import { effectiveProjectId, type Account } from '../gateway/keys.js'
import type { StoredEvent, RequestEvent } from '../operator/types.js'

// Mirrors Dock's workspace_revenue_events: integer micro-USDC, deduped external
// events. Dock work costs and connection debits are NOT receipts for Inference.
// This projection uses only the two records written by handleChannelClose:
// an authenticated account debit and a settled mainnet transaction. A payer
// wallet on its own is not proof of project ownership.
type Close = {account:string; amount_usd:number; line:string; at:number; placement_id:string}
const DAY = 86_400_000

/** Server-only. Null means the ledger is unavailable, never zero collections. */
export async function loadRevenue(start:number, now:number):Promise<Close[]|null>{
  const {SUPABASE_URL:url,SUPABASE_SERVICE_KEY:key,SUPABASE_TENDER_CREDITS_TABLE:table}=process.env
  if(!url||!key)return null
  const rows:Close[]=[]
  const signal=AbortSignal.timeout(8000)
  try{
    for(;;){
      const endpoint=new URL('/rest/v1/'+encodeURIComponent(table||'shipyard_tender_credits'),url)
      endpoint.search=new URLSearchParams({
        select:'account,amount_usd,at,line,placement_id',placement_id:'eq.channel_close',
        and:'(at.gte.'+start+',at.lte.'+now+')',order:'at.asc,id.asc',offset:String(rows.length),limit:'500',
      }).toString()
      const result=await fetch(endpoint,{headers:{apikey:key,authorization:'Bearer '+key},signal,redirect:'error'})
      if(!result.ok)return null
      const page=await result.json() as Close[]
      if(!Array.isArray(page))return null
      rows.push(...page)
      if(page.length<500)return rows
    }
  }catch{return null}
}

type Receipt = {at:number; micros:number}
type Activity = {requests:RequestEvent[]; receipts:Receipt[]; incomplete:number[]}

function windowMetrics(activity:Activity, today:number, days:number, available:boolean){
  const start=today-(days-1)*DAY
  const current=activity.requests.filter(r=>r.at>=start)
  const requests=current.length
  const previousRequests=activity.requests.filter(r=>r.at>=start-days*DAY && r.at<start).length
  const activeDays=new Set(current.map(r=>Math.floor(r.at/DAY))).size
  const retention=requests ? previousRequests?'returning':'newly_active' : previousRequests?'lapsed':'inactive'
  const receipts=activity.receipts.filter(r=>r.at>=start)
  const micros=receipts.reduce((sum,r)=>sum+r.micros,0)
  const revenueUsd=micros>0 && Number.isSafeInteger(micros)?micros/1e6:null
  const costsKnown=requests>0 && current.every(r=>typeof r.actualCostUsd==='number' &&
    Number.isFinite(r.actualCostUsd) && r.actualCostUsd>=0)
  const coverage=!available?'unavailable':activity.incomplete.some(t=>t>=start)?'partial':
    revenueUsd===null?'unmatched':!costsKnown?'unpriced':'recorded'
  // Period contribution, not matched per-request profit. A close may cover
  // earlier usage, and no closed channel does not establish zero revenue.
  const marginUsd=coverage==='recorded' && revenueUsd!==null
    ? revenueUsd-current.reduce((sum,r)=>sum+r.actualCostUsd!,0) : null
  const marginPct=marginUsd!==null && revenueUsd!==null?100*marginUsd/revenueUsd:null
  return {requests,previousRequests,activeDays,retention,settlements:receipts.length,revenueUsd,marginUsd,marginPct,coverage}
}

/** Supply 60 UTC calendar days including today, to compare 30 days against the prior 30. */
export function finance(accounts:Account[], events:StoredEvent[], now:number, closes:Close[]|null=null, projectIds:string[]=[]){
  const today=Math.floor(now/DAY)*DAY
  const projects=new Map<string,Activity>()
  for(const id of projectIds)projects.set(id,{requests:[],receipts:[],incomplete:[]})
  const owners=new Map<string,Set<string>>()
  for(const a of accounts){
    const id=effectiveProjectId(a)
    if(!id||/(?:sk-|Bearer\s+)\S{8,}|[a-f0-9]{64,}/i.test(id))continue
    if(!projects.has(id))projects.set(id,{requests:[],receipts:[],incomplete:[]})
    const ids=owners.get(a.userId)??new Set<string>()
    ids.add(id)
    owners.set(a.userId,ids)
  }
  const confirmed=new Set<string>()
  for(const event of events){
    if(!Number.isFinite(event.at)||event.at>now||event.at<today-59*DAY)continue
    if(event.kind==='request' && event.userId)projects.get(event.userId)?.requests.push(event)
    if(event.kind==='settlement' && event.status==='settled' && event.network==='mainnet' && event.signature)
      confirmed.add(event.signature+':'+event.amountUsd)
  }
  const bySignature=new Map<string,Close[]>()
  function incomplete(row:Close){
    for(const id of owners.get(row.account)??[])projects.get(id)!.incomplete.push(row.at)
  }
  for(const row of closes??[]){
    if(row.placement_id!=='channel_close'||!Number.isFinite(row.at)||row.at>now||row.at<today-29*DAY)continue
    const signature=/^channel close (\d+\.\d{6}) USDC \(tx ([1-9A-HJ-NP-Za-km-z]{64,88})\)$/.exec(row.line)
    if(!signature || Number(signature[1])!==-row.amount_usd){incomplete(row);continue}
    const rows=bySignature.get(signature[2]!)??[]
    rows.push(row)
    bySignature.set(signature[2]!,rows)
  }
  for(const [signature,rows] of bySignature){
    const row=rows[0]!
    const ids=owners.get(row.account)
    const micros=Math.round(-row.amount_usd*1e6)
    if(ids?.size!==1 || !Number.isSafeInteger(micros) || micros<=0 ||
       !confirmed.has(signature+':'+micros/1e6) ||
       rows.some(r=>r.account!==row.account||r.amount_usd!==row.amount_usd)){
      rows.forEach(incomplete)
      continue
    }
    const project=projects.get([...ids][0]!)!
    project.receipts.push({at:rows.reduce((at,r)=>Math.min(at,r.at),row.at),micros})
  }
  return [...projects].map(([project,activity])=>{
    const metrics=(days:number)=>windowMetrics(activity,today,days,closes!==null)
    return {project,windows:{1:metrics(1),7:metrics(7),30:metrics(30)}}
  })
}
