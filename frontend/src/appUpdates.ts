/** Detect deployments on HTTP too, where service workers are unavailable. */
export function watchForAppUpdates(): () => void {
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src
  if (!entry) return () => {}
  const controller = new AbortController()
  let checking = false
  let notified = false
  const check = async () => {
    if (document.hidden || checking || notified || controller.signal.aborted) return
    checking = true
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}index.html`, { cache: 'no-store', signal: controller.signal })
      if (!response.ok) return
      const page = new DOMParser().parseFromString(await response.text(), 'text/html')
      const next = page.querySelector('script[type="module"][src]')?.getAttribute('src')
      if (!controller.signal.aborted && next && new URL(next, response.url).href !== entry) {
        notified = true
        window.dispatchEvent(new Event('markword:update-available'))
      }
    } catch {
      // Keep editing while the service is unreachable; check again on return.
    } finally {
      checking = false
    }
  }
  const resume = () => { void check() }
  const timer = window.setInterval(resume, 60_000)
  window.addEventListener('focus', resume)
  window.addEventListener('online', resume)
  document.addEventListener('visibilitychange', resume)
  void check()
  return () => {
    controller.abort()
    window.clearInterval(timer)
    window.removeEventListener('focus', resume)
    window.removeEventListener('online', resume)
    document.removeEventListener('visibilitychange', resume)
  }
}
