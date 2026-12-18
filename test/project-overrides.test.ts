import assert from 'node:assert/strict'
import test from 'node:test'
import { createGatewayApp, MemoryApiKeyStore, MemoryProjectSpendStore } from '../src/gateway/index.js'
import { ownerProjects } from '../src/site-auth/projects.js'
import { candidate, mockProvider, model } from './helpers.js'

const env = { SUPABASE_URL: 'https://fixture.invalid', SUPABASE_SERVICE_KEY:'test-only' }

test('owner settings validate partial writes, zero, reset and paginated limit snapshots', async () => {
  assert.equal(ownerProjects({}), undefined)
  const writes:object[] = []
  const store = ownerProjects(env,async (path,init)=>{
    const args = JSON.parse(String(init?.body))
    if (String(path).endsWith('inference_project_update')){
      writes.push(args)
      return new Response(null,{status:204})
    }
    const row={project_id:'project', name:'Dock', spent_usd:'1.234567', daily_cap_usd:'0'}
    return Response.json(args.p_project || args.p_offset ? [row] :
      Array.from({length:250},(_,i)=>({...row, project_id:String(i)})))
  })!
  for (const invalid of [{},null,[],{name:'  '},{name:'a'.repeat(65)},{name:123},{name:'test',x:1},
    ...[-1,NaN,Infinity,1e6+1,0.0000001,'1',true].map(dailyCapUsd=>({dailyCapUsd}))]){
    await assert.rejects(store.update('project',invalid,'admin'),RangeError)
  }
  for(const patch of [{name:' Dock '},{dailyCapUsd:0},{dailyCapUsd:null,name:null},{dailyCapUsd:1e6}]){
    await store.update('project',patch,'admin')
  }
  assert.deepEqual(writes,[{name:'Dock'},{dailyCapUsd:0},{dailyCapUsd:null,name:null},{dailyCapUsd:1e6}].map(p_patch=>({
    p_project:'project',p_actor:'admin',p_patch
  })))
  assert.deepEqual(await store.lookup('project','2026-12-17'),{name:'Dock',spentUsd:1.234567,dailyCapUsd:0})
  assert.equal((await store.list()).size,251)
  await assert.rejects(store.lookup('different','2026-12-17'))
})

test('live project overrides cover sibling and historical keys without changing connection IDs', async () => {
  const keyStore=new MemoryApiKeyStore(), store=new MemoryProjectSpendStore()
  const caps=new Map<string,number>()
  const pending:Promise<unknown>[]=[]
  let offline=false
  const provider=mockProvider(()=>({content:'hello',toolCalls:[],stopReason:'end_turn',usage:{inputTokens:1_000_000,outputTokens:1_000_000}}))
  const app=createGatewayApp({candidates:[candidate('c',provider,[model('m')])],keyStore,
    projectCaps:{caps:{explicit:0},defaultCap:{prefix:'ss_',capUsd:0},store,
      onPending:p=>pending.push(p),lookup:async (id,day)=>{
        if (offline) throw Error('offline')
        return {dailyCapUsd:caps.get(id)??null,spentUsd:await store.spent(id,day)}
      }}
  })
  async function call(key:string,path='chat/completions'){
    const r=await app.request('/v1/'+path,{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},
      body:JSON.stringify(path==='responses'?{model:'m',input:'test'}:{model:'m',messages:[{role:'user',content:'test'}],max_tokens:32})})
    await Promise.all(pending.splice(0))
    return r.status
  }
  const old=await keyStore.issue({},Date.now())
  const sibling=await keyStore.issue({projectId:old.account.userId},Date.now())
  assert.equal(await call(old.key),200)
  caps.set(old.account.userId,1)
  assert.equal(await call(sibling.key,'messages'),402)
  assert.equal(await call(old.key,'responses'),402)
  assert.equal(await call(old.key),402)
  caps.delete(old.account.userId)
  assert.equal(await call(old.key),200)
  for(const projectId of ['explicit','ss_signup']){
    const {key}=await keyStore.issue({projectId},Date.now())
    assert.equal(await call(key),402)
    caps.set(projectId,10)
    assert.equal(await call(key),200)
    caps.set(projectId,0)
    assert.equal(await call(key),402)
    caps.delete(projectId)
    assert.equal(await call(key),402)
  }
  offline=true
  assert.equal(await call(old.key),503)
  assert.equal(await call(old.key,'messages'),503)
})
