import {test} from 'node:test'
import assert from 'node:assert/strict'

test('existing project code opens read-only usage once and respects closure and key revocation',async()=>{
  delete process.env.SUPABASE_URL
  delete process.env.SUPABASE_SERVICE_KEY
  process.env.SHIPYARD_SELF_SERVE_KEYS='on'
  process.env.SHIPYARD_OPERATOR_TOKEN='op-unit-test'
  const {default:app}=await import('../app.ts')
  const origin='https://test.invalid'
  const call=(path:string,cookie='',body?:object,token='',from=origin)=>app.request(origin+'/api/'+path,{
    method:body?'POST':'GET',headers:{Origin:from,Cookie:cookie,'X-Shipyard-Site':'1',Authorization:token?'Bearer '+token:'','content-type':'application/json'},body:JSON.stringify(body)})
  for(const operator of ['op-unit-test','']){
    const {key,id,userId}=await (await call('keys','',{label:'Original'},operator)).json()
    assert.ok(key && id)
    assert.equal((await call('project/code','',{})).status,401)
    const issue=async()=>{
      const r=await call('project/code','',{},key)
      assert.equal(r.status,200)
      const code=(await r.text()).trim()
      assert.match(code,/^[\w-]{24}$/)
      assert.equal((await call('project/open','',{code},'','https://example.org')).status,403)
      const opened=await call('project/open','',{code})
      assert.equal(opened.status,200)
      assert.equal((await call('project/open','',{code})).status,401)
      const header=opened.headers.getSetCookie().at(-1)!
      assert.match(header,/HttpOnly/)
      return header.split(';')[0]!
    }
    const cookie=await issue()
    assert.equal((await call('project/me')).status,401)
    const r=await call('project/me',cookie)
    assert.equal(r.status,200)
    const data=await r.json()
    assert.equal(data.account.userId,userId)
    assert.equal(data.account.projectLabel,'Original')
    assert.equal((await call('project/me/usage',cookie)).status,200)
    assert.equal((await call('account/keys',cookie)).status,401)
    assert.equal((await call('account/keys',cookie,{})).status,401)
    assert.equal((await call('project/close',cookie,{})).status,200)
    assert.equal((await call('project/me',cookie)).status,401)
    const next=await issue()
    assert.equal((await call('dev/keys/'+id+'/revoke','',{},key)).status,200)
    assert.equal((await call('project/me',next)).status,401)
  }
})
