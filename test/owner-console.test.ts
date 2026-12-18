import test from 'node:test'
import assert from 'node:assert/strict'
import { Hono } from 'hono'
import { MemoryApiKeyStore } from '../src/gateway/keys.ts'
import { manage } from '../src/site-auth/owner.ts'
import { ownerProjects } from '../src/site-auth/projects.ts'
import { projectFor } from '../src/site-auth/session.ts'

test('only the verified owner can change existing projects, issue a key once, rename and revoke it',async t=>{
  Object.assign(process.env,{ SHIPYARD_SITE_SUPABASE_URL:'https://site.invalid',SHIPYARD_SITE_SUPABASE_ANON_KEY:'example',
    SHIPYARD_SITE_ALLOWED_EMAILS:'owner@example.com,reader@example.com',SHIPYARD_OPERATOR_TOKEN:'test-operator',SHIPYARD_SITE_PROJECTS:'' })
  delete process.env.SUPABASE_URL
  delete process.env.SUPABASE_SERVICE_KEY
  const owner={id:'owner',email:'owner@example.com',verified:true,joined:'2026-10-02',last_login:null}
  let enabled=true
  t.mock.method(globalThis,'fetch',async (path:string,options:RequestInit)=>{
    const url=new URL(path), auth=new Headers(options.headers).get('authorization')
    assert.equal(url.host,'site.invalid')
    if(url.pathname==='/auth/v1/user'){
      const id=auth?.slice(7)
      return Response.json({id,email:id+'@example.com',email_confirmed_at:'2026-10-02'})
    }
    if(url.pathname.endsWith('/inference_is_owner'))return Response.json(enabled&&auth==='Bearer owner')
    if(url.pathname.endsWith('/inference_directory'))return Response.json([owner])
    throw Error('Unexpected request')
  })
  const {default:app}=await import('../app.ts')
  const origin='https://test.invalid',route='/api/account/admin/'
  const project=projectFor('owner')
  const request=(body?:object,id='owner',from=origin)=>app.request(origin+route+(body?'manage':'clients'),{
    method:body?'POST':'GET',body:JSON.stringify(body),headers:{Origin:from,'Content-Type':'application/json','X-Shipyard-Site':'1',
    Authorization:'Bearer test-operator',Cookie:id?'__Host-shipyard-access='+id:''}})
  const create={action:'create',project,label:'Team key'}
  assert.equal((await request(create,'')).status,401)
  assert.equal((await request(create,'reader')).status,403)
  assert.equal((await request(create,'owner','https://other.invalid')).status,403)
  assert.equal((await request({...create,project:'unknown'})).status,404)
  assert.equal((await request({...create,project:'untrusted,selector'})).status,400)
  const issued=await request(create)
  assert.equal(issued.status,201)
  assert.match(issued.headers.get('cache-control')!,/no-store/)
  const {key}=await issued.json()
  assert.ok(key)
  const report=async()=>await (await request()).json()
  const data=await report()
  assert.equal(data.owner,true)
  assert.equal(data.projects[0].keys[0].label,'Team key')
  assert.ok(!JSON.stringify(data).includes(key))
  const id=data.projects[0].keys[0].id
  const rename={action:'rename',label:'New name',project,id}
  assert.equal((await request({...rename,label:'dock:invalid'})).status,400)
  assert.equal((await request(rename)).status,200)
  assert.equal((await report()).projects[0].keys[0].label,'New name')
  enabled=false
  assert.equal((await request({action:'revoke',id,project})).status,403)
  assert.equal((await report()).owner,false)
  enabled=true
  assert.equal((await request({action:'revoke',id,project})).status,200)
  assert.equal((await report()).projects[0].keys[0].status,'revoked')
})

test('settings are project scoped and preserve unrelated values, Dock connections remain protected',async t=>{
  const keys=new MemoryApiKeyStore()
  const first=await keys.issue({userId:'first',label:'old'},Date.now())
  const dock=await keys.issue({projectId:'dock_team',label:'dock:team'},Date.now())
  const patches:object[]=[]
  const settings=ownerProjects({SUPABASE_URL:'https://gateway.invalid',SUPABASE_SERVICE_KEY:'test'},async(_,opts)=>{
    patches.push(JSON.parse(String(opts?.body)))
    return new Response(null,{status:204})
  })
  t.mock.method(globalThis,'fetch',async()=>Response.json(true))
  const app=new Hono<{Variables:{member:{userId:string}}}>()
  app.post('/',c=>{c.set('member',{userId:'admin'});return manage(c,keys,settings,true)})
  const call=(action:string,values:object)=>app.request('https://app.invalid/',{method:'POST',headers:{Cookie:'__Host-shipyard-access=admin','Content-Type':'application/json'},body:JSON.stringify({project:'first',action,...values})})
  assert.equal((await call('name',{name:' Team ',dailyCapUsd:10})).status,200)
  assert.equal((await call('budget',{dailyCapUsd:0})).status,200)
  assert.equal((await call('budget',{dailyCapUsd:null})).status,200)
  assert.equal((await call('budget',{dailyCapUsd:-5})).status,400)
  assert.equal((await call('revoke',{project:'dock_team',id:first.account.keyId})).status,404)
  assert.equal((await call('create',{project:'dock_team',label:'child'})).status,403)
  assert.equal((await call('rename',{project:'dock_team',id:dock.account.keyId,label:'new'})).status,400)
  await keys.issue({projectId:'scoped',tenantId:'tenant',scopes:['models:read']},Date.now())
  const minted=await call('create',{project:'scoped',label:'second'})
  assert.equal(minted.status,201)
  const copy=await keys.resolve((await minted.json()).key)
  assert.deepEqual(copy?.scopes,['models:read'])
  assert.equal(copy?.tenantId,'tenant')
  await keys.issue({projectId:'scoped',tenantId:'tenant',scopes:['chat:write']},Date.now())
  assert.equal((await call('create',{project:'scoped',label:'third'})).status,403)
  assert.deepEqual(patches,[{name:'Team'},{dailyCapUsd:0},{dailyCapUsd:null}].map(p_patch=>({p_patch,p_actor:'admin',p_project:'first'})))
})
