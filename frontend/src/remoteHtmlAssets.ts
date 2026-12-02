import { assetMarkdownUrl, prepareLocalAssets } from './assets'
import { createHtmlModuleResolver, rewriteCssUrls, rewriteHtmlUrls, rewriteJavaScriptUrls } from './htmlAssets'
import type { ImportWarning } from './importSummary'
import { putAssets, type StoredAsset } from './storage'

type ResourceKind = 'script' | 'style' | 'asset'
type Resource = { url: string; base: string; type: string; blob: Blob; text?: string }

function remoteUrl(value: string, base?: string): URL | null {
  if (!value || value.startsWith('#') || (!base && !/^(?:https?:)?\/\//i.test(value))) return null
  try {
    const url = new URL(value, base ?? window.location.href)
    return /^https?:$/.test(url.protocol) ? url : null
  } catch { return null }
}
function key(url: URL) { const value = new URL(url); value.hash = ''; return value.href }
function filename(resource: Resource) {
  const url = new URL(resource.url)
  let name = url.pathname.split('/').at(-1) || url.hostname
  try { name = decodeURIComponent(name) } catch { /* Use the URL spelling. */ }
  if (resource.type === 'text/javascript' && !/\.(?:m?js)$/i.test(name)) name += '.js'
  if (resource.type === 'text/css' && !/\.css$/i.test(name)) name += '.css'
  return name
}

/** Download referenced resources; all code still runs in the existing isolated HTML frame. */
export async function importRemoteHtmlAssets(source: string): Promise<{
  source: string
  assets: StoredAsset[]
  warnings: ImportWarning[]
}> {
  const document = new DOMParser().parseFromString(source, 'text/html')
  const base = remoteUrl(document.querySelector('base[href]')?.getAttribute('href') ?? '')?.href
  const resolveModule = createHtmlModuleResolver(source)
  const moduleUrl = (value: string, relativeTo?: string) => {
    const resolved = resolveModule(value)
    if (!/^(?:\.{1,2}\/|\/|https?:)/i.test(resolved)) return null
    return remoteUrl(resolved, relativeTo ?? base)
  }
  const pending = new Map<string, ResourceKind>()
  const visited = new Set<string>()
  const resources: Resource[] = []
  const failed: string[] = []
  const add = (url: URL | null, kind: ResourceKind) => {
    if (url && !visited.has(key(url))) pending.set(key(url), kind)
  }
  for (const script of document.querySelectorAll('script[src]')) add(remoteUrl(script.getAttribute('src')!, base), 'script')
  for (const link of document.querySelectorAll('link[rel="stylesheet"][href]')) add(remoteUrl(link.getAttribute('href')!, base), 'style')
  for (const media of document.querySelectorAll('img[src], source[src], video[src], audio[src], video[poster]')) {
    for (const attribute of ['src', 'poster']) add(remoteUrl(media.getAttribute(attribute) ?? '', base), 'asset')
  }
  for (const element of document.querySelectorAll('[srcset]')) {
    rewriteHtmlUrls(element.outerHTML, (url) => { add(remoteUrl(url, base), 'asset'); return url })
  }
  for (const element of document.querySelectorAll('style, [style]')) {
    rewriteCssUrls(element.tagName === 'STYLE' ? element.textContent ?? '' : element.getAttribute('style')!, (url) => { add(remoteUrl(url, base), 'asset'); return url })
  }
  for (const script of document.querySelectorAll('script[type="module"]:not([src])')) {
    rewriteJavaScriptUrls(script.textContent ?? '', (url) => { add(moduleUrl(url), 'script'); return url })
  }
  while (pending.size) {
    const batch = [...pending]
    pending.clear()
    batch.forEach(([url]) => visited.add(url))
    await Promise.all(batch.map(async ([url, kind]) => {
      const controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), 12_000)
      try {
        const response = await fetch(url, { credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', signal: controller.signal })
        if (!response.ok) throw new Error('HTTP ' + response.status)
        const downloaded = await response.blob()
        const contentType = downloaded.type.split(';')[0].toLowerCase()
        const type = kind === 'script' || /(?:java|ecma)script/.test(contentType) ? 'text/javascript'
          : kind === 'style' || contentType === 'text/css' || /\.css(?:[?#]|$)/i.test(url) ? 'text/css' : downloaded.type
        const resource: Resource = { url, base: response.url || url, type, blob: new Blob([downloaded], { type }) }
        if (type === 'text/javascript' || type === 'text/css') {
          resource.text = await downloaded.text()
          if (type === 'text/javascript') rewriteJavaScriptUrls(resource.text, (value) => { add(moduleUrl(value, resource.base), 'script'); return value })
          else rewriteCssUrls(resource.text, (value) => { add(remoteUrl(value, resource.base), 'asset'); return value })
        }
        resources.push(resource)
      } catch {
        failed.push(url)
      } finally { window.clearTimeout(timeout) }
    }))
  }
  if (!resources.length) return { source, assets: [], warnings: resourceWarnings(failed) }
  const assets = await prepareLocalAssets(resources.map(resource => new File([resource.blob], filename(resource), { type: resource.type })))
  const paths = new Map(resources.map((resource, index) => [resource.url, assets[index].path]))
  const local = (url: URL | null, inAsset = false) => {
    const path = url && paths.get(key(url))
    if (!path) return null
    const target = assetMarkdownUrl(path)
    return (inAsset ? target.replace(/^\.\/assets\//, './') : target) + url!.hash
  }
  resources.forEach((resource, index) => {
    if (resource.text === undefined) return
    const text = resource.type === 'text/css'
      ? rewriteCssUrls(resource.text, (value) => { const url = remoteUrl(value, resource.base); return local(url, true) ?? url?.href ?? value })
      : rewriteJavaScriptUrls(resource.text, (value) => { const url = moduleUrl(value, resource.base); return local(url, true) ?? url?.href ?? value })
    const blob = new Blob([text], { type: resource.type })
    assets[index] = { ...assets[index], blob, size: blob.size }
  })
  await putAssets(assets)
  return {
    source: rewriteHtmlUrls(source, (value, kind) => kind === 'link' ? value
      : local(kind === 'module' ? moduleUrl(value) : remoteUrl(value, base)) ?? value),
    assets,
    warnings: resourceWarnings(failed),
  }
}
function resourceWarnings(failed: string[]): ImportWarning[] {
  return failed.length ? [{
    message: 'Could not download {count} resources. Add these files in a project ZIP.',
    count: failed.length,
    details: failed.slice(0, 20).map(url => url.slice(0, 200)),
  }] : []
}
