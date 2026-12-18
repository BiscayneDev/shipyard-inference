// Keep the email sign-in flow isolated and load it only when requested.
(() => {
  const link = document.getElementById('signin-link')
  if (!link || location.pathname === '/login' || !window.HTMLDialogElement) return
  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-label', 'Sign in to Shipyard')
  dialog.style.cssText='width:min(94%,460px);max-width:none;border:none;border-radius:18px;padding:0;background:#faf8f1;color:#112840;box-shadow:0 20px 100px #11284042'
  dialog.innerHTML = '<form method="dialog" style="text-align:right"><button aria-label="Close" style="background:none;border:none;color:inherit;margin:0;font:26px/1 Arial;padding:12px 18px;cursor:pointer">×</button></form><iframe title="Shipyard account" referrerpolicy="no-referrer" style="display:block;width:100%;height:min(475px,78dvh);border:0"></iframe>'
  const frame = dialog.querySelector('iframe')
  document.body.append(dialog)
  link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    frame.src = '/login?dialog=1'
    dialog.showModal()
  })
  dialog.addEventListener('close', () => frame.removeAttribute('src'))
  window.addEventListener('message', event => {
    if (event.source === frame.contentWindow && event.origin === location.origin && event.data === 'shipyard:account') {
      link.textContent = 'Account'
    }
  })
})()
