import { createHash, randomBytes } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { ApiKeyStore, OAuthStore } from '../../dist/gateway/index.js'
import { browserOnly, siteManaged, type Member } from './session.js'

// Reuse the existing atomic code store. Prefixes keep these records outside
// the OAuth token endpoint's SHA-256 code namespace.
const cookie = '__Host-shipyard-project'
const options = { httpOnly:true, secure:true, path:'/', sameSite:'Strict' } as const
const digest = (type:string, value:string) => 'view:'+type+':'+createHash('sha256').update(value).digest('hex')
const sessionAge = 3600
export function projectAccess(store:OAuthStore, keys:ApiKeyStore) {
  const routes = new Hono()
  routes.post('/api/project/code', async c => {
    c.header('Cache-Control','private, no-store')
    const token = c.req.header('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    const key = token && await keys.resolve(token)
    if (!key || !key.keyId || key.status !== 'active' || !keys.listProject) return c.text('An active project key is required.',401)
    const project = key.projectId ?? key.userId
    if (siteManaged(project)) return c.text('Sign in with your email to open this project.',403)
    const code = randomBytes(18).toString('base64url')
    await store.putCode({codeHash:digest('code',code),clientId:'project-view',redirectUri:'',codeChallenge:'',
      userId:key.userId,workspace:project,issuedKeyId:key.keyId,scopes:['usage:read'],budgetUsd:0,
      expiresAt:Date.now()+300_000,consumed:false})
    return c.text(code+'\n')
  })
  async function close(c:Context){
    const old = getCookie(c,cookie)
    if (!old) return
    setCookie(c,cookie,'',{...options,maxAge:0})
    await store.markCodeConsumed(digest('session',old))
  }
  routes.post('/api/project/open',browserOnly,async c=>{
    const body = await c.req.json().catch(()=>null)
    const code = typeof body?.code==='string' ? body.code.trim() : ''
    if (!/^[\w-]{24}$/.test(code)) return c.json({error:'Enter the 24-character project code.'},400)
    const hash = digest('code',code)
    const record = await store.getCode(hash)
    if (!record || record.consumed || record.expiresAt<=Date.now() || !await store.markCodeConsumed(hash))
      return c.json({error:'This code is invalid or expired. Run the command again.'},401)
    await close(c)
    const secret = randomBytes(32).toString('base64url')
    await store.putCode({...record,codeHash:digest('session',secret),expiresAt:Date.now()+sessionAge*1000})
    setCookie(c,cookie,secret,{...options,maxAge:sessionAge})
    return c.json({opened:true})
  })
  routes.post('/api/project/close',browserOnly,async c=>{await close(c);return c.json({closed:true})})
  async function read(c:Context):Promise<Member|undefined>{
    const secret=getCookie(c,cookie)
    if (!secret) return
    const row=await store.getCode(digest('session',secret))
    if (!row || row.consumed || row.expiresAt<=Date.now() || siteManaged(row.workspace)) return
    const key=(await keys.listProject?.(row.workspace))?.find(k=>k.keyId===row.issuedKeyId && k.userId===row.userId && k.status==='active')
    if (key) return {userId:key.userId,projectId:row.workspace,email:'',projectLabel:key.label || row.workspace}
  }
  return {routes,read,close}
}
