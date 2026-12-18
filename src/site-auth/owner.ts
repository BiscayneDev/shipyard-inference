import type { Context } from 'hono'
import type { Account, ApiKeyStore } from '../gateway/keys.js'
import { createDevKey, relabelDevKey, revokeDevKey } from '../gateway/dev-keys.js'
import { projectFor, siteAuthConfig, verifiedToken } from './session.js'
import { directory } from './clients.js'
import type { ownerProjects } from './projects.js'

export async function canManage(c:Context):Promise<boolean>{
  const token=verifiedToken(c)
  if(!token)return false
  const {url,anonKey}=siteAuthConfig()
  const r=await fetch(url+'/rest/v1/rpc/inference_is_owner',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
    headers:{authorization:'Bearer '+token,apikey:anonKey,'content-type':'application/json'},body:'{}',
  })
  return r.ok && await r.json()===true
}

export const renameLocked=(key:Account)=>!!key.label?.startsWith('dock:')
export function canIssue(project:string,keys:Account[]){
  return !project.startsWith('dock_') && !keys.some(k=>renameLocked(k)||k.allowedModels?.length||k.allowedProviders?.length)
    && new Set(keys.map(k=>k.tenantId)).size<=1
    && new Set(keys.map(k=>JSON.stringify([...(k.scopes??[])].sort()))).size<=1
}

// Use the dedicated Inference Auth database only. Never fall back to the
// gateway credential. The RPC rechecks both identities and protects all admins.
async function deleteSignup(c:Context,store:ApiKeyStore,project:string,confirmation:unknown){
  const secret=process.env.SHIPYARD_SITE_DELETE_SECRET
  const token=verifiedToken(c)
  const {url,anonKey}=siteAuthConfig()
  if(!token||!secret||!/^[a-f0-9]{64}$/.test(secret)||!url.startsWith('https://'))return c.json({error:'Account deletion is disabled.'},503)
  const actor=c.get('member').userId as string
  const people=await directory(c,false)
  const matches=people?.filter(p=>projectFor(p.id)===project)
  if(!matches||matches.length!==1)return c.json({error:'A unique signup is required.'},409)
  const target=matches[0]!
  if(target.id===actor)return c.json({error:'You cannot delete your own account.'},403)
  if(!target.email||confirmation!==target.email)return c.json({error:'Type the exact account email.'},400)
  // listProject is capped. Check every credential, including legacy keys.
  const keys=(await store.listAccounts()).filter(k=>(k.projectId??k.userId)===project)
  if(keys.some(k=>k.status!=='revoked'||k.wallet||renameLocked(k))||project.startsWith('dock_')){
    return c.json({error:'Revoke live keys first. Wallet and Dock projects are protected.'},409)
  }
  const response=await fetch(url+'/rest/v1/rpc/inference_delete_signup',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{apikey:anonKey,authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({p_guard:secret,p_target:target.id,p_email:target.email})
  })
  if(!response.ok)throw Error('Could not confirm account deletion')
  if(await response.json()!==true)return c.json({error:'Protected or changed account. Refresh before retrying.'},409)
  console.info(JSON.stringify({event:'owner.delete_signup',actor,project}))
  return c.json({ok:true})
}

type Settings=ReturnType<typeof ownerProjects>
export async function manage(c:Context,store:ApiKeyStore,settings:Settings,open:boolean){
  // Never accept a reader session, operator bearer, or temporary project code as an owner grant.
  if(!await canManage(c))return c.json({error:'Owner access required.'},403)
  const input=await c.req.json().catch(()=>null)
  const project=input?.project
  if(typeof project!=='string'||!/^[a-zA-Z0-9_.:@-]{1,120}$/.test(project))return c.json({error:'Invalid project.'},400)
  const {action,id}=input
  if(action==='deleteSignup')return deleteSignup(c,store,project,input.confirmation)
  const fail=(error:string)=>c.json({error},400)
  if(!['name','budget','create','rename','revoke'].includes(action))return fail('Unknown action.')
  const keys=await store.listProject?.(project)
  if(!keys)throw Error('Missing project store')
  if(!keys.length){
    // Signup projects exist before their first key. Look them up only when necessary.
    const people=await directory(c,false)
    if(!people?.some(p=>projectFor(p.id)===project))return c.json({error:'Project not found.'},404)
  }
  const actor=c.get('member').userId as string
  const caller:Account={userId:actor,projectId:project,tenantId:keys[0]?.tenantId,scopes:keys[0]?.scopes,createdAt:0,status:'active'}
  if(action==='name'||action==='budget'){
    if(!settings)return c.json({error:'Project settings unavailable.'},503)
    const patch=action==='name'?{name:input.name}:{dailyCapUsd:input.dailyCapUsd}
    try{await settings.update(project,patch,actor)}
    catch(e){if(e instanceof RangeError)return fail(e.message);throw e}
  }else{
    const target=keys.find(k=>k.keyId===id && k.status==='active')
    if(action!=='create'&&(!target||typeof id!=='string'||!/^k_[a-f0-9]{16}$/.test(id)))return c.json({error:'Active project key not found.'},404)
    if(action!=='revoke'&&(typeof input.label!=='string'||!input.label.trim()||input.label.length>64||/^dock:/i.test(input.label.trim())||/[\x00-\x1f]/.test(input.label)))return fail('Choose a key name of 1–64 characters. The dock: prefix is reserved.')
    if(action==='rename'&&target&&renameLocked(target))return fail('This key is managed by Dock.')
    if(action==='create'&&(!open||!canIssue(project,keys)))return c.json({error:'New keys are unavailable for this project.'},403)
    const result=action==='create'?await createDevKey(store,caller,{label:input.label}):
      action==='rename'?await relabelDevKey(store,caller,id,{label:input.label}):await revokeDevKey(store,caller,id)
    if(result.status>=400)return c.json(result.body,result.status as 400)
    console.info(JSON.stringify({event:'owner.key',actor,project,action,id:result.body.id}))
    if(action==='create')return c.json({ok:true,key:result.body.key},201)
  }
  return c.json({ok:true})
}
