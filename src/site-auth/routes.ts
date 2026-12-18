import { Hono } from 'hono'
import { isAllowedEmail } from './allow.js'

import { authRequest, browserOnly, requireMember, saveSession, signOut, siteAuthConfig } from './session.js'
export { siteAuthConfig } from './session.js'

export const siteAuth = new Hono()

/** Public browser config. The anon key is designed to be public; the allowlist is enforced server-side. */
siteAuth.get('/api/auth/config', (c) => {
  const cfg = siteAuthConfig()
  return c.json(cfg.configured ? { configured: true, url: cfg.url, anonKey: cfg.anonKey } : { configured: false })
})

/** Checks a Supabase access token: asks Supabase who it belongs to, then checks the allowlist. */
siteAuth.post('/api/auth/allowed', async (c) => {
  const cfg = siteAuthConfig()
  if (!cfg.configured) return c.json({ allowed: false, reason: 'not_configured' }, 503)
  const header = c.req.header('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) return c.json({ allowed: false, reason: 'missing_token' }, 401)
  try {
    const res = await fetch(`${cfg.url.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: cfg.anonKey, authorization: `Bearer ${token}` },
    })
    if (!res.ok) return c.json({ allowed: false, reason: 'invalid_session' }, 401)
    const user = (await res.json()) as { email?: string | null }
    const email = user.email ?? null
    if (!isAllowedEmail(email, process.env.SHIPYARD_SITE_ALLOWED_EMAILS)) {
      return c.json({ allowed: false, reason: 'not_on_list' }, 403)
    }
    return c.json({ allowed: true, email })
  } catch {
    return c.json({ allowed: false, reason: 'auth_unreachable' }, 502)
  }
})

siteAuth.get('/api/auth/session', browserOnly, async c => {
  const identity = await requireMember(c)
  return identity instanceof Response ? identity : c.json(identity)
})
siteAuth.post('/api/auth/logout', browserOnly, signOut)

siteAuth.post('/api/auth/:step{code|verify}', browserOnly, async c => {
  if (!siteAuthConfig().configured) return c.json({error:'Email sign-in is unavailable on this deployment.'},503)
  const input = await c.req.json().catch(() => null)
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : ''
  const verify = c.req.param('step') === 'verify'
  const invalid = 'Check your code or request a new one.'
  if (!email || email.length > 254 || !email.includes('@')) return c.json({error:'Enter a valid email address.'},400)
  const allowed = isAllowedEmail(email,process.env.SHIPYARD_SITE_ALLOWED_EMAILS)
  if (!allowed) return verify ? c.json({error:invalid},401) : c.json({sent:true})
  if (verify && !/^\d{6,10}$/.test(String(input.code))) return c.json({error:invalid},400)
  try {
    const result = verify
      ? await authRequest('verify',{email,token:String(input.code),type:'email'})
      : await authRequest('otp',{email,create_user:false})
    if (result.status === 429) return c.json({error:'Please wait before requesting another code.'},429)
    if (result.status >= 500) throw Error()
    if (!verify) return c.json({sent:true})
    if (!result.ok) return c.json({error:invalid},401)
    const session = await result.json() as Parameters<typeof saveSession>[1]
    if (session.user.email?.toLowerCase() !== email || !saveSession(c,session)) return c.json({error:invalid},403)
    return c.json({signedIn:true})
  } catch {
    return c.json({error:'Sign-in is temporarily unavailable. Try again.'},503)
  }
})
