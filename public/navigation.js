// Web authentication stays separate from the credentials an application uses.
(() => {
  const link = document.getElementById('signin-link')
  if (!link) return
  const headers = { 'X-Shipyard-Site': '1' }
  const sensitive = document.querySelector('.dash, .setup, .play, .clients')
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('shipyard-account') : null
  if (channel) channel.onmessage = () => location.reload()
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload() })

  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-label', 'Sign in to Shipyard')
  dialog.style.cssText='width:min(94%,450px);max-width:none;border:none;border-radius:18px;padding:0;background:#faf8f1;color:#112840;box-shadow:0 20px 100px #11284042'
  dialog.innerHTML = '<form method="dialog" style="text-align:right"><button aria-label="Close" style="background:none;border:none;color:inherit;margin:0;font:26px/1 Arial;padding:12px 18px;cursor:pointer">×</button></form><iframe title="Shipyard account" referrerpolicy="no-referrer" style="display:block;width:100%;height:min(392px,78dvh);border:0"></iframe>'
  const frame = dialog.querySelector('iframe')
  document.body.append(dialog)
  let email = ''
  function account(value) {
    email = value || ''
    link.textContent = email ? 'Sign out' : 'Sign in'
    link.title = email ? 'Sign out of '+email : ''
  }
  document.addEventListener('shipyard-session',e => account(e.detail))
  // Setup and Dashboard already verify the session when loading their data.
  const project = location.pathname==='/dashboard/project'
  const known = !project && (document.querySelector('#acct')?.textContent || document.body.dataset.account)
  if (known) account(known)
  if (project || !document.querySelector('.dash, .setup')) fetch('/api/auth/session',{headers,cache:'no-store'}).then(async r=>{
    if (r.ok) account((await r.json()).email)
  }).catch(()=>{})
  document.addEventListener('click', async event => {
    const action=event.target.closest('#signin-link,[data-signin]')
    if (!action || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (action===link && email) {
      link.textContent='Signing out…'
      try {
        const response = await fetch('/api/auth/logout',{method:'POST',headers})
        if (!response.ok) throw Error()
        channel?.postMessage('logout')
        location.replace('/dashboard/')
      } catch { link.textContent='Retry sign out' }
      return
    }
    frame.src = '/login?dialog=1'
    dialog.showModal()
  })
  dialog.addEventListener('close', () => frame.removeAttribute('src'))
  window.addEventListener('message', e => {
    if (e.source !== frame.contentWindow || e.origin !== location.origin || !dialog.open) return
    if (e.data==='shipyard:close') return dialog.close()
    if (e.data!=='shipyard:account') return
    channel?.postMessage('signin')
    if (sensitive && !project) location.reload()
    else location.assign('/dashboard/')
  })
})()
