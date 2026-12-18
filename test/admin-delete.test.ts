import test from 'node:test'
import assert from 'node:assert/strict'
import { Hono } from 'hono'
import { MemoryApiKeyStore } from '../src/gateway/keys.ts'
import { manage } from '../src/site-auth/owner.ts'
import { projectFor } from '../src/site-auth/session.ts'

test('signup deletion checks role, target, confirmation and all keys before the restricted RPC',async t=>{
  Object.assign(process.env,{SHIPYARD_SITE_SUPABASE_URL:'https://site.invalid',SHIPYARD_SITE_SUPABASE_ANON_KEY:'example',
    SHIPYARD_SITE_DELETE_SERVICE_KEY:'local-only',SHIPYARD_SITE_PROJECTS:''})
  const accounts=['owner','other'].map(id=>({id,verified:true,email:id+'@example.com'}))
  const store=new MemoryApiKeyStore()
  let calls=0,permit=false
  t.mock.method(globalThis,'fetch',async(path:string,opts:RequestInit)=>{
    const bearer=new Headers(opts.headers).get('authorization')
    if(path.endsWith('/inference_is_owner'))return Response.json(bearer==='Bearer owner')
    if(path.endsWith('/inference_directory'))return Response.json(accounts)
    assert.ok(path.endsWith('/inference_delete_signup'))
    assert.equal(bearer,'Bearer local-only')
    assert.deepEqual(JSON.parse(String(opts.body)),{p_actor:'owner',p_target:'other',p_email:'other@example.com'})
    calls++
    return Response.json(permit)
  })
  const app=new Hono<{Variables:{member:{userId:string}}}>()
  app.post('/',c=>{c.set('member',{userId:'owner'});return manage(c,store,undefined,true)})
  const project=projectFor('other')
  const call=async(id=project,email='other@example.com',caller='owner')=>(await app.request('https://app.invalid/',{
    method:'POST',headers:{Cookie:'__Host-shipyard-access='+caller},
    body:JSON.stringify({action:'deleteSignup',project:id,confirmation:email})})).status
  assert.equal(await call(project,undefined,'reader'),403)
  assert.equal(await call(projectFor('owner'),'owner@example.com'),403)
  assert.equal(await call('unknown'),409)
  assert.equal(await call(project,'mistyped@example.com'),400)
  const key=await store.issue({projectId:project,userId:'other'},Date.now())
  assert.equal(await call(),409)
  assert.equal(calls,0)
  await store.revoke(key.key,Date.now())
  assert.equal(await call(),409)
  permit=true
  assert.equal(await call(),200)
  delete process.env.SHIPYARD_SITE_DELETE_SERVICE_KEY
  assert.equal(await call(),503)
  assert.equal(calls,2)
})
