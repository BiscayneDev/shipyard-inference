import {test} from 'node:test'
import assert from 'node:assert/strict'
import {finance,loadRevenue} from '../src/site-auth/finance.ts'
import type {StoredEvent} from '../src/operator/types.ts'
import type {Account} from '../src/gateway/keys.ts'

const day=86_400_000
const start=Date.UTC(2026,11,4)
const now=start+day/2
const account:Account={userId:'client',projectId:'app',wallet:'private',createdAt:1,status:'active'}
const keys=[account,{...account,userId:'sibling',status:'revoked' as const}]
const signature='X'.repeat(88)
const settled:StoredEvent={kind:'settlement',at:now,signature,network:'mainnet',status:'settled',amountUsd:2,source:'gateway',userId:'private'}
const close={placement_id:'channel_close',account:'client',amount_usd:-2,at:now,line:'channel close 2.000000 USDC (tx '+signature+')'}
const req:StoredEvent={kind:'request',at:now,source:'gateway',userId:'app',inputTokens:1,outputTokens:1,latencyMs:1,pinned:false,actualCostUsd:0.6}
test('period contribution uses authenticated collections, once, across project keys',()=>{
 const result=finance(keys,[req,settled,settled,{...req,actualCostUsd:0.4}],now,[close,close])
 assert.equal(result.length,1)
 const m=result[0]!.windows[1]
 assert.equal(m.revenueUsd,2)
 assert.equal(m.settlements,1)
 assert.equal(m.marginUsd,1)
 assert.equal(m.marginPct,50)
 assert.equal(m.coverage,'recorded')
 assert.doesNotMatch(JSON.stringify(result),/private|XXXX|client|sibling/)
})
test('wallet matches alone, deposits, devnet, missing evidence and conflicting claims do not confer revenue',()=>{
 const metric=(events:StoredEvent[],rows:typeof close[]|null)=>finance(keys,events,now,rows)[0]!.windows[30]
 assert.equal(metric([req,settled],[]).coverage,'unmatched')
 assert.equal(metric([req,settled],null).coverage,'unavailable')
 for(const rows of [[{...close,placement_id:'topup'}],[{...close,amount_usd:2}],[{...close,line:'invalid'}],[close,{...close,account:'sibling'}]]){
   assert.equal(metric([req,settled],rows).revenueUsd,null)
 }
 for(const event of [{...settled,network:'devnet' as const},{...settled,amountUsd:3},{...settled,signature:'unexpected'}]){
   const m=metric([req,event],[close])
   assert.equal(m.coverage,'partial')
   assert.equal(m.revenueUsd,null)
   assert.equal(m.marginPct,null)
 }
 const missing=metric([settled,{...req,actualCostUsd:undefined}],[close])
 assert.equal(missing.coverage,'unpriced')
 assert.equal(missing.marginUsd,null)
 assert.equal(missing.revenueUsd,2)
 assert.equal(metric([settled],[close]).marginUsd,null)
 assert.equal(metric([settled,{...req,actualCostUsd:3}],[close]).marginPct,-50)
})
test('retention compares equal UTC calendar windows, excludes future data and keeps projects isolated',()=>{
 const events=[0,0,6,7,29,59,60].map(days=>({...req,at:start-days*day}))
 const [app,empty]=finance([...keys,{...account,userId:'legacy',projectId:undefined}], [...events,{...req,at:now+1}],now,[])
 assert.equal(app!.windows[30].requests,5)
 assert.equal(app!.windows[30].previousRequests,1)
 assert.equal(app!.windows[30].activeDays,4)
 assert.equal(app!.windows[7].requests,3)
 assert.equal(app!.windows[7].retention,'returning')
 assert.equal(app!.windows[1].retention,'newly_active')
 assert.equal(empty!.windows[30].retention,'inactive')
 assert.equal(finance(keys,[{...req,at:start-day}],now)[0]!.windows[1].retention,'lapsed')
})
test('credit reader requests only channel closes and fails closed on outages',async t=>{
 const before={...process.env}
 t.after(()=>{process.env=before})
 process.env.SUPABASE_URL='https://example.invalid'
 process.env.SUPABASE_SERVICE_KEY='test-key'
 let calls=0
 t.mock.method(globalThis,'fetch',async(url:URL)=>{
   assert.equal(url.searchParams.get('placement_id'),'eq.channel_close')
   assert.equal(url.searchParams.get('and'),'(at.gte.'+start+',at.lte.'+now+')')
   return ++calls===1 ? Response.json([close]) : Response.json({},{status:503})
 })
 assert.deepEqual(await loadRevenue(start,now),[close])
 assert.equal(await loadRevenue(start,now),null)
})
