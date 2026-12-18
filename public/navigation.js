// Web authentication stays separate from the credentials an application uses.
(() => {
  const adminPage = location.pathname === '/admin'
  if (!adminPage && !document.getElementById('signin-link')) return
  const headers = { 'X-Shipyard-Site': '1' }
  const sensitive = adminPage || document.querySelector('.dash, .setup, .play, .clients')
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('shipyard-account') : null
  if (channel) channel.onmessage = () => location.reload()
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload() })

  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-label', 'Sign in to Shipyard')
  dialog.style.cssText='width:min(94%,450px);max-width:none;border:none;border-radius:18px;padding:0;background:#faf8f1;color:#112840;box-shadow:0 20px 100px #11284042'
  dialog.innerHTML = '<form method="dialog" style="text-align:right"><button aria-label="Close" style="background:none;border:none;color:inherit;margin:0;font:26px/1 Arial;padding:12px 18px;cursor:pointer">×</button></form><iframe title="Shipyard account" referrerpolicy="no-referrer" style="display:block;width:100%;height:min(392px,78dvh);border:0"></iframe>'
  const frame = dialog.querySelector('iframe')
  document.body.append(dialog)
  const project = location.pathname==='/dashboard/project'
  const dashboard = !project && document.querySelector('.dash')
  const path = location.pathname
  let email = ''
  let removeShell
  function account(value) {
    document.body.dataset.navReady=''
    if ((value || '') === email) return
    email = value || ''
    removeShell?.()
    if (!email) return
    if (path === '/' || path === '/index.html' || path === '/login') {
      location.replace('/dashboard/')
      return
    }
    removeShell = consoleShell()
  }

  function consoleShell() {
    const controller = new AbortController()
    const options = {signal:controller.signal}
    const icon = d => '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="'+d+'"/></svg>'
    const item = (href,label,d) => '<a href="'+href+'">'+icon(d)+label+'</a>'
    const root = document.createElement('div')
    root.className = 'console-shell'
    const home = document.querySelector('.site .brand').cloneNode(true)
    home.href = '/dashboard/'
    const brand = home.outerHTML
    const dash = dashboard || project ? '#' : '/dashboard/#'
    root.innerHTML = `
      <div class="console-top"><button aria-label="Open navigation" aria-haspopup="dialog">${icon('M3 5h18M3 12h18M3 19h18')}</button>${brand}</div>
      <dialog aria-label="Console navigation"></dialog>
      <div class="console-rail">
        <div class="console-mast">${brand}<button aria-label="Close navigation">${icon('M5 5l14 14M5 19L19 5')}</button></div>
        <nav aria-label="Console">
          <span>Workspace</span>
          ${item(dash+'overview','Overview','M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z')}
          ${item(dash+'keys','API keys','M14 14a6 6 0 1 0-4-4l-7 7v4h4v-3h3v-3h3zM16 8h.1')}
          ${item(dash+'usage','Usage','M4 20V10m5 10V4m6 16v-6m5 6V8')}
          ${item(dash+'billing','Billing','M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM2 10h20M6 15h4')}
          <span>Develop</span>
          ${item('/models','Models','M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5')}
          ${item('/playground','Playground','M6 4l14 8-14 8z')}
          ${item('/connect','Connect','M9 14l6-6M12 6l2-2a4.25 4.25 0 0 1 6 6l-3 3M12 18l-2 2a4.25 4.25 0 0 1-6-6l3-3')}
          ${item('/docs','Docs','M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14')}
          <div hidden><span>Administration</span>
          ${item('/admin','Admin','M15 21v-2a6 5 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4q6 3 0 6M18 15q4 1 4 6')}</div>
        </nav>
        <details>
          <summary aria-label="Account menu"><b></b><span></span>${icon('M7 10l5-5 5 5M7 14l5 5 5-5')}</summary>
          <div><p></p><button type="button">${icon('M10 4H4v16h6M9 12h12m-5-5 5 5-5 5')}Sign out</button></div>
        </details>
      </div>`
    // A legacy project is a separate, read-only session.
    if (project) root.querySelector('a[href="#keys"]').remove()
    const find = selector => root.querySelector(selector)
    const drawer = find('dialog')
    const rail = find('.console-rail')
    const menu = find('details')
    const mobile = matchMedia('(max-width:900px)')
    function layout() {
      drawer.close()
      const parent = mobile.matches ? drawer : root
      parent.append(rail)
    }
    layout()
    mobile.addEventListener('change',layout,options)
    find('.console-top button').onclick = () => drawer.showModal()
    find('.console-mast button').onclick = () => drawer.close()
    drawer.onclick = e => { if(e.target===drawer || e.target.closest('a')) drawer.close() }
    drawer.onclose = () => menu.open=false
    find('summary b').textContent = email[0].toUpperCase()
    find('summary span').textContent = email.split('@')[0]
    find('details p').textContent = email
    find('details button').onclick = logout
    document.addEventListener('click',e=>{ if(!menu.contains(e.target)) menu.open=false },options)
    menu.onkeydown = e=>{
      if(e.key==='Escape' && menu.open) {
        e.preventDefault()
        menu.open=false
        find('summary').focus()
      }
    }
    function highlight() {
      const hash = ['#overview','#keys','#usage','#billing'].includes(location.hash)
        ? location.hash : path==='/keys' ? '#keys' : path==='/me' ? '#usage' : '#overview'
      const active = dashboard || project ? (project && hash==='#keys' ? '#overview' : hash) : path==='/pricing' ? '/models' : path==='/integrations' ? '/docs' : path
      for(const a of root.querySelectorAll('nav a')) {
        if(a.getAttribute('href')===active) a.setAttribute('aria-current','page')
        else a.removeAttribute('aria-current')
      }
    }
    highlight()
    window.addEventListener('hashchange',highlight,options)
    const admin = find('nav div')
    const clients = dashboard && document.getElementById('clientsLink')
    let observer
    if (clients) {
      admin.hidden=clients.hidden
      observer=new MutationObserver(()=>admin.hidden=clients.hidden)
      observer.observe(clients,{attributes:true,attributeFilter:['hidden']})
    } else {
      fetch('/api/account/admin/access',{...options,headers,cache:'no-store'})
        .then(r=>r.ok?r.json():null).then(d=>admin.hidden=!d?.allowed).catch(()=>{})
    }
    document.body.prepend(root)
    document.body.classList.add('console-mode')
    if (dashboard || project) document.body.classList.add('console-dashboard')
    return ()=>{
      observer?.disconnect()
      controller.abort()
      drawer.close()
      root.remove()
      document.body.classList.remove('console-mode','console-dashboard')
    }
  }

  async function logout(event) {
    const button=event.currentTarget
    button.disabled=true
    button.textContent='Signing out…'
    try {
      const response = await fetch('/api/auth/logout',{method:'POST',headers})
      if (!response.ok) throw Error()
      channel?.postMessage('logout')
      location.replace('/dashboard/')
    } catch {
      button.disabled=false
      button.textContent='Retry sign out'
    }
  }
  // The admin page resolves access itself. Keep its own navigation and reuse
  // the account dialog so sign-in reloads the current section, including the hash.
  if (adminPage) {
    for (const button of document.querySelectorAll('[data-signout]')) button.onclick = logout
  } else {
    document.addEventListener('shipyard-session',e => account(e.detail))
    // Setup and Dashboard already verify the session when loading their data.
    const known = !project && (document.body.dataset.account || document.querySelector('#acct')?.textContent)
    if (known || !project && (document.body.dataset.account!==undefined || document.querySelector('#gate:not([hidden])'))) account(known)
    if (project || !document.querySelector('.dash, .setup')) fetch('/api/auth/session',{headers,cache:'no-store'}).then(async r=>{
      account(r.ok ? (await r.json()).email : '')
    }).catch(()=>account(''))
  }
  document.addEventListener('click', event => {
    const action=event.target.closest('#signin-link,[data-signin]')
    if (!action || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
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
