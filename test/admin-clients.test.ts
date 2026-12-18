import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Script} from 'node:vm'
import { clients } from '../src/site-auth/clients.ts'
import { projectFor } from '../src/site-auth/session.ts'

const owner={id:'owner',email:'owner@example.com',verified:true,joined:'2026-10-02',last_login:null}
test('groups existing projects without exposing credentials, wallet addresses, or unmatched IDs',()=>{
  const now=Date.now()
  const event={kind:'request' as const,at:now,latencyMs:1,inputTokens:3,outputTokens:4,actualCostUsd:.1,model:'test',provider:'provider',pinned:false}
  const key={createdAt:now,userId:'old',wallet:'private-wallet',status:'active' as const,keyPrefix:'private-prefix',keyId:'private-id'}
  const result=clients([owner],[key,{...key,userId:'worker',projectId:'old',label:'sk-sensitive-value'},{...key,projectId:projectFor(owner.id)}],
    [{...event,userId:'old'},{...event,userId:'old'},{...event,userId:'unknown-secret'}],now)
  assert.equal(result.projects.length,2)
  assert.equal(result.projects.find(p=>p.signup?.email===owner.email)?.keys.length,1)
  assert.equal(result.projects.find(p=>p.project==='old')?.keys.length,2)
  assert.equal(result.activity.find(r=>r.project==='old')?.tokens,14)
  assert.equal(result.activity.find(r=>r.project==='')?.requests,1)
  assert.doesNotMatch(JSON.stringify(result),/private-|sk-sensitive|unknown-secret/)
})

test('verified admin only, no bearer fallback, full history and isolated project comparisons',async t=>{
  Object.assign(process.env,{SUPABASE_URL:'https://gateway.invalid',SUPABASE_SERVICE_KEY:'test-key',
    SHIPYARD_SITE_SUPABASE_URL:'https://site.invalid',SHIPYARD_SITE_SUPABASE_ANON_KEY:'anon',
    SHIPYARD_SITE_ALLOWED_EMAILS:'owner@example.com,other@example.com',SHIPYARD_OPERATOR_TOKEN:'test-operator',SHIPYARD_SITE_PROJECTS:''})
  let databaseReads=0,fail=false
  const day=86400000, project=projectFor(owner.id)
  t.mock.method(globalThis,'fetch',async (path:string,options:RequestInit)=>{
    const url=new URL(path), auth=new Headers(options.headers).get('authorization')
    if(url.pathname==='/auth/v1/user'){
      const id=auth?.slice(7)
      return Response.json({id,email:id+'@example.com',email_confirmed_at:'2026-10-02'})
    }
    if(url.pathname==='/rest/v1/rpc/inference_directory'){
      assert.equal(url.host,'site.invalid')
      if(fail)return Response.json({},{status:503})
      return auth==='Bearer owner'?Response.json([owner]):Response.json({},{status:403})
    }
    if(url.pathname==='/rest/v1/rpc/inference_is_owner')return Response.json(false)
    assert.equal(url.host,'gateway.invalid')
    if(url.pathname.endsWith('/inference_project_limits')||url.pathname.endsWith('/shipyard_tender_credits'))return Response.json([])
    databaseReads++
    if(url.pathname.endsWith('/shipyard_api_keys'))return Response.json([])
    if(url.searchParams.has('event->>userId')){
      assert.equal(url.searchParams.get('event->>userId'),'eq.'+project)
      assert.ok(Number(url.searchParams.get('at')!.slice(4))<Date.now()-59*day)
    }
    return Response.json([10,40].map(days=>({event:{at:Date.now()-days*day,userId:project,kind:'request',actualCostUsd:days===10?2:1}})))
  })
  const {default:app}=await import('../app.ts')
  const get=(path:string,id='',from='https://test.invalid')=>app.request('https://test.invalid'+path,{headers:{Cookie:id?'__Host-shipyard-access='+id:'',Authorization:'Bearer test-operator',Origin:from,'X-Shipyard-Site':'1'}})
  const route='/api/account/admin/clients'
  const legacy=await get('/dashboard/clients')
  assert.equal(legacy.status,302)
  assert.equal(legacy.headers.get('location'),'/admin#projects')
  assert.equal((await get('/admin/')).headers.get('location'),'/admin')
  const shell=await get('/admin')
  assert.equal(shell.status,200)
  assert.match(shell.headers.get('cache-control')!,/no-store/)
  assert.match(shell.headers.get('content-security-policy')!,/frame-ancestors 'none'/)
  const page=await shell.text()
  assert.match(page,/Administration · Shipyard Inference/)
  assert.match(page,/data-signin/)
  assert.match(page,/data-signout/)
  assert.match(page,/src="\/navigation.js"/)
  assert.doesNotMatch(page,/id="signin-link"/)
  const dashboard=await (await get('/dashboard/')).text()
  assert.match(dashboard,/href="\/admin#projects" id="allProjects" hidden/)
  const access='/api/account/admin/access'
  assert.equal((await get(access)).status,401)
  assert.deepEqual(await (await get(access,'other')).json(),{allowed:false})
  assert.deepEqual(await (await get(access,'owner')).json(),{allowed:true})
  assert.doesNotMatch(page,/owner@example.com/)
  for(const [,script] of page.matchAll(/<script>([\s\S]*?)<\/script>/g))new Script(script!)
  assert.equal((await get(route)).status,401)
  assert.equal((await get(route,'other')).status,403)
  assert.equal((await get(route,'owner','https://other.invalid')).status,403)
  fail=true
  assert.equal((await get(route,'owner')).status,503)
  assert.equal(databaseReads,0)
  fail=false
  const result=await get(route,'owner')
  assert.match(result.headers.get('cache-control')!,/no-store/)
  assert.equal((await result.json()).projects[0].signup.email,owner.email)
  const usage=await (await get('/api/account/me/usage?window=30d','owner')).json()
  assert.equal(usage.surfaces[0].spentUsd,2)
  assert.equal(usage.surfaces[0].deltaPct,100)
  assert.equal(usage.totals.spentUsd,2)
  assert.equal(usage.models[0].requests,1)
  assert.equal(usage.buckets.length,30)
  assert.equal(usage.buckets.reduce((sum:number,b:{requests:number})=>sum+b.requests,0),1)
})
