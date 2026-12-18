import { createHash } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { isAllowedEmail } from './allow.js'

export function siteAuthConfig(env: NodeJS.ProcessEnv = process.env) {
  const url = (env.SHIPYARD_SITE_SUPABASE_URL?.trim() ?? '').replace(/\/$/, '')
  const anonKey = env.SHIPYARD_SITE_SUPABASE_ANON_KEY?.trim() ?? ''
  const allowed = (env.SHIPYARD_SITE_ALLOWED_EMAILS ?? '').trim().length > 0
  return { configured: Boolean(url && anonKey && allowed), url, anonKey }
}

const access = '__Host-shipyard-access'
const refresh = '__Host-shipyard-refresh'
const options = { path: '/', secure: true, httpOnly: true, sameSite: 'Strict' } as const
const sitePrefix = 'ss_site_'

// Only operators may associate a pre-account self-serve project with an Auth UUID.
// Bad or ambiguous mappings must never silently fall back to bearer administration.
function legacyOwners(): Record<string,string> {
  const raw = process.env.SHIPYARD_SITE_PROJECTS?.trim()
  if (!raw) return {}
  const owners = JSON.parse(raw)
  if (!owners || typeof owners !== 'object' || Array.isArray(owners)) throw Error('Invalid project mapping')
  const ids = new Set<string>()
  for (const [uuid, id] of Object.entries(owners)) {
    if (!/^[a-f0-9-]{36}$/.test(uuid) || typeof id !== 'string' || !/^ss_u_[a-f0-9]{16}$/.test(id) || ids.has(id)) {
      throw Error('Invalid project mapping')
    }
    ids.add(id)
  }
  return owners
}

export function siteManaged(projectId?: string) {
  return !!projectId && (projectId.startsWith(sitePrefix) || Object.values(legacyOwners()).includes(projectId))
}

export interface Member { userId: string; email: string; projectId: string; projectLabel?: string }
type AuthUser = { id?: string; email?: string; email_confirmed_at?: string; is_anonymous?: boolean }
function member(user: AuthUser): Member | null {
  if (!user.id || !user.email || !user.email_confirmed_at || user.is_anonymous ||
      !isAllowedEmail(user.email, process.env.SHIPYARD_SITE_ALLOWED_EMAILS)) return null
  return { userId: user.id, email: user.email, projectId: projectFor(user.id) }
}

export function projectFor(userId:string):string {
  const digest = createHash('sha256').update(siteAuthConfig().url + '/' + userId).digest('hex').slice(0,32)
  const owners = legacyOwners()
  return Object.hasOwn(owners, userId) ? owners[userId]! : sitePrefix + digest
}

export function verifiedToken(c:Context):string | undefined {
  return c.get('renewedAccess') ?? getCookie(c,access)
}
export const browserOnly: MiddlewareHandler = async (c,next) => {
  c.header('Cache-Control','private, no-store')
  const origin = c.req.header('Origin')
  const site = c.req.header('Sec-Fetch-Site')
  if (c.req.header('X-Shipyard-Site') !== '1' || (site && site !== 'same-origin') ||
      ((origin || c.req.method !== 'GET') && origin !== new URL(c.req.url).origin)) {
    return c.json({ error: 'Open this page on Shipyard.' },403)
  }
  await next()
}

export function authRequest(path: string, body?: object, token?: string) {
  const {url,anonKey} = siteAuthConfig()
  return fetch(url+'/auth/v1/'+path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { apikey: anonKey, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer '+token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
}

export function saveSession(c: Context, session: {access_token: string; refresh_token: string; expires_in: number; user: AuthUser}) {
  const identity = member(session.user)
  if (!identity || !session.access_token || !session.refresh_token || !(session.expires_in > 0)) return null
  c.set('renewedAccess',session.access_token)
  setCookie(c,access,session.access_token,{...options,maxAge:Math.floor(session.expires_in)})
  setCookie(c,refresh,session.refresh_token,{...options,maxAge:30*86400})
  return identity
}

export async function signOut(c: Context) {
  const token = getCookie(c,access)
  for (const name of [access,refresh]) setCookie(c,name,'',{...options,maxAge:0})
  if (token && siteAuthConfig().configured) await authRequest('logout?scope=local',{},token).catch(()=>{})
  return c.json({signedOut:true})
}

export async function requireMember(c: Context): Promise<Member | Response> {
  const token = getCookie(c,access)
  const renewal = getCookie(c,refresh)
  if (!token && !renewal) return c.json({error:'Sign in to continue.'},401)
  if (!siteAuthConfig().configured) return c.json({error:'Sign-in is unavailable.'},503)
  try {
    if (token) {
      const result = await authRequest('user',undefined,token)
      if (result.ok) {
        const identity = member(await result.json() as AuthUser)
        return identity ?? c.json({error:'This account does not have access.'},403)
      }
      if (result.status !== 401 && result.status !== 403) throw Error()
    }
    if (renewal) {
      const result = await authRequest('token?grant_type=refresh_token',{refresh_token:renewal})
      if (result.ok) return saveSession(c,await result.json() as Parameters<typeof saveSession>[1]) ??
        c.json({error:'This account does not have access.'},403)
      if (result.status >= 500) throw Error()
    }
    return c.json({error:'Sign in again to continue.'},401)
  } catch {
    return c.json({error:'Could not verify your session. Try again.'},503)
  }
}
