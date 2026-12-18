import { test } from 'node:test'
import assert from 'node:assert/strict'

test('verified sessions own separate projects and application keys cannot administer them', async t => {
  delete process.env.SUPABASE_URL
  delete process.env.SUPABASE_SERVICE_KEY
  Object.assign(process.env, {
    SHIPYARD_API_KEYS:'sk-test',
    SHIPYARD_SITE_SUPABASE_URL:'https://fixture.invalid',
    SHIPYARD_SITE_SUPABASE_ANON_KEY:'example',
    SHIPYARD_SITE_ALLOWED_EMAILS:'a@example.com,b@example.com',
    SHIPYARD_SELF_SERVE_KEYS:'on',
    SHIPYARD_SITE_PROJECTS:''
  })
  const {default:app}=await import('../app.ts')
  const origin='https://shipyard.test'
  const uuid='00000000-0000-4000-8000-000000000001'
  const user=(id:string)=>({id:id==='a'?uuid:uuid.slice(0,-1)+'2',email:id+'@example.com',email_confirmed_at:'2026-01-01'})
  const session=(id:string)=>({user:user(id),access_token:id,refresh_token:'renew-'+id,expires_in:3600})
  const calls:string[]=[]
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    assert.ok(url.startsWith('https://fixture.invalid/auth/v1/'))
    const path=url.split('/').pop()!
    calls.push(path)
    const body=JSON.parse(String(init.body||'{}'))
    if(path==='otp'){assert.equal(body.create_user,false);return Response.json({})}
    if(path==='verify'&&body.token==='123456')return Response.json(session(body.email[0]))
    if(path==='user'){
      const id=new Headers(init.headers).get('authorization')!.slice(7)
      if(['a','b'].includes(id))return Response.json(user(id))
    }
    if(path.startsWith('token?')&&body.refresh_token==='renew-a')return Response.json(session('a'))
    if(path.startsWith('logout?'))return Response.json({})
    return Response.json({},{status:401})
  })
  const request=(path:string,cookie='',body?:object,headers:Record<string,string>={})=>app.request(origin+'/api/'+path,{
    headers:{Origin:origin,'X-Shipyard-Site':'1',Cookie:cookie,'Content-Type':'application/json',...headers},
    method:body?'POST':'GET',body:JSON.stringify(body)
  })
  async function login(email:string){
    const r=await request('auth/verify','',{email,code:'123456'})
    assert.equal(r.status,200)
    assert.deepEqual(await r.json(),{signedIn:true})
    const cookies=r.headers.getSetCookie()
    assert.equal(cookies.length,2)
    for(const c of cookies)for(const attr of ['Secure','HttpOnly','SameSite=Strict','Path=/'])assert.ok(c.includes(attr))
    return cookies.map(c=>c.split(';')[0]).join('; ')
  }
  assert.equal((await request('account/me')).status,401)
  assert.equal((await request('auth/code','',{email:'c@example.com'})).status,200)
  assert.equal(calls.length,0)
  assert.equal((await request('auth/code','',{email:'a@example.com'})).status,200)
  assert.equal(calls[0],'otp')
  assert.equal((await request('auth/verify','',{email:'a@example.com',code:'000000'})).status,401)
  const a=await login('a@example.com'), b=await login('b@example.com')
  assert.equal((await request('account/keys',a,{},{Origin:'https://other.test'})).status,403)
  assert.equal((await request('account/me',a,undefined,{'X-Shipyard-Site':''})).status,403)
  const summary=await request('account/me?limits=1',a)
  assert.match(summary.headers.get('cache-control')!,/no-store/)
  const data=await summary.json()
  assert.equal(data.account.email,'a@example.com')
  assert.match(data.account.projectId,/^ss_site_/)
  assert.ok(data.daily)
  assert.equal((await request('account/me/usage?window=24h',a)).status,200)
  const created=await request('account/keys',a,{label:'Agent',projectId:'foreign'})
  assert.equal(created.status,201)
  const {key}=await created.json()
  assert.ok(key)
  const listed=await (await request('account/keys',a)).json()
  assert.equal(listed.projectId,data.account.projectId)
  assert.equal(listed.keys.length,1)
  assert.ok(!JSON.stringify(listed).includes(key))
  assert.equal((await (await request('account/keys',b)).json()).keys.length,0)
  const revoke='account/keys/'+listed.keys[0].id+'/revoke'
  assert.equal((await request(revoke,b,{})).status,404)
  const bearer={Authorization:'Bearer '+key}
  assert.equal((await request('me','',undefined,bearer)).status,200)
  for(const path of ['account/keys','dev/keys'])assert.equal((await request(path,'',undefined,bearer)).status,401)
  assert.equal((await request(revoke,a,{})).status,200)
  assert.equal((await request('me','',undefined,bearer)).status,401)
  const refreshed=await request('auth/session',a.split('; ')[1])
  assert.equal(refreshed.headers.getSetCookie().length,2)
  assert.equal((await refreshed.json()).projectId,data.account.projectId)
  process.env.SHIPYARD_SITE_ALLOWED_EMAILS='b@example.com'
  assert.equal((await request('account/me',a)).status,403)
  process.env.SHIPYARD_SITE_ALLOWED_EMAILS='a@example.com'
  const legacy='ss_u_0000000000000001'
  process.env.SHIPYARD_SITE_PROJECTS=JSON.stringify({[uuid]:legacy})
  assert.equal((await (await request('auth/session',a)).json()).projectId,legacy)
  process.env.SHIPYARD_SITE_PROJECTS=JSON.stringify({[uuid]:legacy,[user('b').id]:legacy})
  assert.equal((await request('auth/session',a)).status,503)
  const out=await request('auth/logout',a,{})
  assert.equal(out.headers.getSetCookie().filter(c=>c.includes('Max-Age=0')).length,2)
  assert.ok(calls.includes('logout?scope=local'))
})
