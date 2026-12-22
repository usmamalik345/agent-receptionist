/* AI Receptionist embeddable widget.
 * Usage: <script src="https://agent-receptionist.vercel.app/widget.js" data-tenant="your-slug" async></script>
 * Adds a floating chat button that opens the receptionist in a small frame. It does not touch the host page's booking system.
 */
(function () {
  if (window.__arWidgetLoaded) return
  window.__arWidgetLoaded = true
  var script = document.currentScript || (function () { var s = document.querySelectorAll('script[data-tenant]'); return s[s.length - 1] })()
  if (!script) return
  var tenant = script.getAttribute('data-tenant')
  if (!tenant || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(tenant)) return
  var origin = new URL(script.src, window.location.href).origin
  var color = script.getAttribute('data-color') || '#b85c3e'
  var side = script.getAttribute('data-position') === 'left' ? 'left' : 'right'
  var label = script.getAttribute('data-label') || 'Chat with us'

  var btn = document.createElement('button')
  btn.type = 'button'
  btn.setAttribute('aria-label', label)
  btn.setAttribute('aria-expanded', 'false')
  btn.style.cssText = 'position:fixed;bottom:20px;' + side + ':20px;z-index:2147483000;width:58px;height:58px;border-radius:50%;border:0;cursor:pointer;background:' + color + ';color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.22);display:flex;align-items:center;justify-content:center'
  var chatIcon = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>'
  var closeIcon = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'
  btn.innerHTML = chatIcon

  var frame = document.createElement('iframe')
  frame.title = label
  frame.loading = 'lazy'
  frame.allow = 'microphone'
  frame.src = origin + '/r/' + encodeURIComponent(tenant) + '?embed=1'
  frame.style.cssText = 'position:fixed;bottom:90px;' + side + ':20px;z-index:2147483000;width:380px;max-width:calc(100vw - 24px);height:600px;max-height:calc(100dvh - 110px);border:0;border-radius:18px;box-shadow:0 18px 50px rgba(0,0,0,.25);background:#fffdf9;display:none'

  var open = false
  btn.addEventListener('click', function () {
    open = !open
    frame.style.display = open ? 'block' : 'none'
    btn.innerHTML = open ? closeIcon : chatIcon
    btn.setAttribute('aria-expanded', String(open))
  })
  function mount() { document.body.appendChild(frame); document.body.appendChild(btn) }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount)
})()
