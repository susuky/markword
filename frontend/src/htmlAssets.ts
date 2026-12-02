import { materializeHtmlRuntimeStructure } from './htmlRuntimeState'
import { htmlLanguage } from '@codemirror/lang-html'
import { parser as javascriptParser } from '@lezer/javascript'
import type { SyntaxNode } from '@lezer/common'
import type { StoredAsset } from './storage'

type Edit = { from: number; to: number; value: string }
type HtmlAsset = Pick<StoredAsset, 'path' | 'type' | 'blob'>

function applyEdits(source: string, edits: Edit[]) {
  for (const edit of edits.sort((a, b) => b.from - a.from)) source = source.slice(0, edit.from) + edit.value + source.slice(edit.to)
  return source
}

function decodeAttribute(value: string) {
  const element = document.createElement('textarea')
  element.innerHTML = value
  return element.value
}
function unquote(value: string) { return /^["']/.test(value) ? value.slice(1, -1) : value }
function attributeValue(source: string, attribute: SyntaxNode) {
  const value = attribute.getChild('AttributeValue') ?? attribute.getChild('UnquotedAttributeValue')
  return value ? { node: value, value: decodeAttribute(unquote(source.slice(value.from, value.to))) } : null
}
function quotedAttribute(value: string, quote = '"') {
  return quote + value.replaceAll('&', '&amp;').replaceAll(quote, quote === '"' ? '&quot;' : '&#39;') + quote
}

/** Visit CSS URL tokens without changing comments, labels or JavaScript strings. */
export function rewriteCssUrls(source: string, rewrite: (url: string) => string) {
  const offset = '<style>'.length
  const wrapped = '<style>' + source.replace(/<\/style/gi, (match) => ' '.repeat(match.length)) + '</style>'
  const edits: Edit[] = []
  htmlLanguage.parser.parse(wrapped).iterate({ enter({ node, name }) {
    let value: SyntaxNode | null = null
    if (name === 'CallLiteral') {
      const tag = node.getChild('CallTag')
      if (tag && wrapped.slice(tag.from, tag.to).toLowerCase() === 'url') value = node.getChild('StringLiteral') ?? node.getChild('ParenthesizedContent')
    } else if (name === 'ImportStatement') value = node.getChild('StringLiteral')
    if (!value) return
    const from = value.from - offset, to = value.to - offset
    const raw = source.slice(from, to)
    const original = unquote(raw).trim()
    const next = rewrite(original)
    if (next === original) return
    const quote = /^["']/.test(raw) ? raw[0] : ''
    edits.push({ from, to, value: quote + (quote ? next.replaceAll(quote, '\\' + quote) : next) + quote })
  } })
  return applyEdits(source, edits)
}

/** Rewrite only actual module specifiers, never examples, comments or ordinary strings. */
export function rewriteJavaScriptUrls(source: string, rewrite: (url: string) => string) {
  const edits: Edit[] = []
  javascriptParser.parse(source).iterate({ enter({ node, name }) {
    if (name !== 'String' || !node.parent || !['ImportDeclaration', 'ExportDeclaration', 'DynamicImport'].includes(node.parent.name)) return
    const raw = source.slice(node.from, node.to)
    const value = raw.slice(1, -1).replace(/\\(u[0-9a-f]{4}|x[0-9a-f]{2}|.)/gi, (_, escape: string) => {
      if (/^[ux]/i.test(escape)) return String.fromCharCode(parseInt(escape.slice(1), 16))
      return ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' } as Record<string, string>)[escape] ?? escape
    })
    const next = rewrite(value)
    if (next !== value) edits.push({ from: node.from, to: node.to, value: JSON.stringify(next) })
  } })
  return applyEdits(source, edits)
}

type HtmlUrlKind = 'resource' | 'module' | 'link'
type ImportTable = Record<string, string | null>

/** Resolve import-map aliases with the same document base as the browser. */
export function createHtmlModuleResolver(source: string, directory = '') {
  const origin = 'https://markword.invalid/'
  const absolute = (url: string, base: string) => {
    try {
      const resolved = new URL(url, origin + base)
      return resolved.origin === 'https://markword.invalid' ? resolved.pathname + resolved.search + resolved.hash : resolved.href
    } catch { return url }
  }
  const specifier = (value: string, base: string) => /^(?:\.{1,2}\/|\/|[a-z][a-z0-9+.-]*:)/i.test(value) ? absolute(value, base) : value
  const imports = new Map<string, string | null>()
  const scopes = new Map<string, Map<string, string | null>>()
  const readTable = (value: unknown, target: Map<string, string | null>) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    for (const [key, address] of Object.entries(value)) {
      if (address !== null && typeof address !== 'string') continue
      const name = specifier(key, directory)
      if (!target.has(name)) target.set(name, address === null ? null : absolute(address, directory))
    }
  }
  const document = new DOMParser().parseFromString(source, 'text/html')
  for (const script of document.querySelectorAll('script[type="importmap"]')) {
    try {
      const map = JSON.parse(script.textContent ?? '')
      readTable(map.imports, imports)
      if (map.scopes && typeof map.scopes === 'object' && !Array.isArray(map.scopes)) {
        for (const [scope, table] of Object.entries(map.scopes)) {
          const key = absolute(scope, directory)
          const entries = scopes.get(key) ?? new Map<string, string | null>()
          readTable(table, entries)
          scopes.set(key, entries)
        }
      }
    } catch { /* Keep invalid source unchanged so it remains editable. */ }
  }
  const match = (value: string, table: Map<string, string | null>) => {
    if (table.has(value)) return table.get(value)
    for (const [key, target] of [...table].sort((a, b) => b[0].length - a[0].length)) {
      if (key.endsWith('/') && value.startsWith(key)) return target?.endsWith('/') ? target + value.slice(key.length) : null
    }
    return undefined
  }
  return (value: string, base = directory) => {
    const normalized = specifier(value, base)
    const importer = absolute(base, '')
    for (const [scope, table] of [...scopes].sort((a, b) => b[0].length - a[0].length)) {
      if (scope === importer || (scope.endsWith('/') && importer.startsWith(scope))) {
        const mapped = match(normalized, table)
        if (mapped !== undefined) return mapped ?? value
      }
    }
    return match(normalized, imports) ?? value
  }
}

export function rewriteHtmlUrls(source: string, rewrite: (url: string, kind?: HtmlUrlKind) => string) {
  const edits: Edit[] = []
  htmlLanguage.parser.parse(source).iterate({ enter({ node, name }) {
    if (name === 'Element') {
      const open = node.getChild('OpenTag')
      const tag = open?.getChild('TagName')
      const close = node.getChild('CloseTag')
      const importMap = tag && source.slice(tag.from, tag.to).toLowerCase() === 'script'
        && open!.getChildren('Attribute').some(attribute => {
          const key = attribute.getChild('AttributeName')
          return key && source.slice(key.from, key.to).toLowerCase() === 'type' && attributeValue(source, attribute)?.value.toLowerCase() === 'importmap'
        })
      if (importMap && close) {
        const original = source.slice(open!.to, close.from)
        try {
          const map = JSON.parse(original)
          let changed = false
          const table = (value: unknown) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return value
            return Object.fromEntries(Object.entries(value).map(([key, address]) => {
              const next = typeof address === 'string' ? rewrite(address, 'resource') : address
              if (next !== address) changed = true
              return [key, next]
            })) as ImportTable
          }
          map.imports = table(map.imports)
          if (map.scopes && typeof map.scopes === 'object' && !Array.isArray(map.scopes)) map.scopes = Object.fromEntries(Object.entries(map.scopes).map(([key, value]) => [key, table(value)]))
          if (changed) edits.push({ from: open!.to, to: close.from, value: JSON.stringify(map).replace(/</g, '\\u003c') })
        } catch { /* Invalid import maps are left in the source. */ }
        return false
      }
    }
    if (name === 'Attribute') {
      const attribute = node.getChild('AttributeName')
      const value = attributeValue(source, node)
      if (!attribute || !value) return
      const key = source.slice(attribute.from, attribute.to).toLowerCase()
      let next = value.value
      if (['src', 'href', 'poster', 'data', 'background'].includes(key)) {
        const tag = node.parent?.getChild('TagName')
        const isLink = key === 'href' && tag && /^(?:a|area)$/i.test(source.slice(tag.from, tag.to))
        next = rewrite(next, isLink ? 'link' : 'resource')
      }
      else if (key === 'srcset') next = next.replace(/(^|,)\s*([^\s,]+)([^,]*)/g, (match, separator: string, url: string) => {
        const value = rewrite(url)
        const start = match.indexOf(url, separator.length)
        return value === url ? match : match.slice(0, start) + value + match.slice(start + url.length)
      })
      else if (key === 'style') next = rewriteCssUrls(next, rewrite)
      if (next !== value.value) edits.push({ from: value.node.from, to: value.node.to, value: quotedAttribute(next, source[value.node.from] === "'" ? "'" : '"') })
      return false
    }
    if (name === 'Script') {
      const original = source.slice(node.from, node.to)
      const value = rewriteJavaScriptUrls(original, (url) => rewrite(url, 'module'))
      if (value !== original) edits.push({ from: node.from, to: node.to, value })
      return false
    }
    if (name === 'StyleSheet') {
      const original = source.slice(node.from, node.to)
      const value = rewriteCssUrls(original, rewrite)
      if (value !== original) edits.push({ from: node.from, to: node.to, value })
      return false
    }
  } })
  return applyEdits(source, edits)
}

export function resolveHtmlResourcePath(value: string, directory = '') {
  const raw = value.split(/[?#]/, 1)[0]
  if (!raw || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(raw) || raw.includes('\\') || raw.includes('\0')) return null
  let decoded: string
  try { decoded = decodeURIComponent(raw) } catch { return null }
  const parts = decoded.startsWith('/') ? [] : directory.split('/').filter(Boolean)
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { if (!parts.length) return null; parts.pop() } else parts.push(part)
  }
  return parts.length ? parts.join('/') : null
}

export function resolveHtmlAssetPath(value: string, directory = '') {
  const path = resolveHtmlResourcePath(value, directory)
  return path?.startsWith('assets/') ? path : null
}

export function referencedHtmlAssetPaths(source: string, directory = '') {
  const paths = new Set<string>()
  const resolveModule = createHtmlModuleResolver(source, directory)
  rewriteHtmlUrls(source, (url, kind) => {
    const path = resolveHtmlAssetPath(kind === 'module' ? resolveModule(url, directory) : url, directory)
    if (path && !url.endsWith('/')) paths.add(path)
    return url
  })
  return paths
}

export function referencedCssAssetPaths(source: string, directory = '') {
  const paths = new Set<string>()
  rewriteCssUrls(source, (url) => { const path = resolveHtmlAssetPath(url, directory); if (path) paths.add(path); return url })
  return paths
}

export async function htmlAssetDependencies(source: string, assets: readonly HtmlAsset[], directory = '') {
  const paths = new Set<string>()
  const visitedPages = new Set<string>()
  const available = new Map(assets.map((asset) => [asset.path, asset]))
  const visitPage = async (html: string, base: string) => {
    const pending = referencedHtmlAssetPaths(html, base)
    const resolveModule = createHtmlModuleResolver(html, base)
    for (const path of pending) {
      paths.add(path)
      const asset = available.get(path)
      if (!asset) continue
      const directory = path.slice(0, path.lastIndexOf('/') + 1)
      const type = assetType(asset)
      if (type === 'text/css') {
        for (const dependency of referencedCssAssetPaths(await asset.blob.text(), directory)) pending.add(dependency)
      } else if (type === 'text/javascript') {
        rewriteJavaScriptUrls(await asset.blob.text(), (url) => {
          const dependency = resolveHtmlAssetPath(resolveModule(url, directory), directory)
          if (dependency) pending.add(dependency)
          return url
        })
      } else if (type === 'text/html' && !visitedPages.has(path)) {
        visitedPages.add(path)
        await visitPage(await asset.blob.text(), directory)
      }
    }
  }
  await visitPage(source, directory)
  return paths
}

function assetType(asset: HtmlAsset) {
  if (/\.css$/i.test(asset.path)) return 'text/css'
  if (/\.(?:js|mjs)$/i.test(asset.path)) return 'text/javascript'
  if (/\.html?$/i.test(asset.path)) return 'text/html'
  return asset.type || asset.blob.type || 'application/octet-stream'
}
async function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/** Resolve resources for rendering/export while keeping the editable source and asset files intact. */
export async function inlineHtmlAssets(source: string, assets: readonly HtmlAsset[], directory = '', options: { forPreview?: boolean } = {}) {
  if (options.forPreview) return inlineHtmlPage(source, assets, directory, options)
  source = materializeHtmlRuntimeStructure(source)
  const dependencies = await htmlAssetDependencies(source, assets, directory)
  const pages = assets.filter(asset => dependencies.has(asset.path) && assetType(asset) === 'text/html')
  if (!pages.length) return inlineHtmlPage(source, assets, directory, options)
  const pageLinks = new Set(['index.html', ...pages.map(asset => asset.path)])
  const documents: Record<string, string> = Object.create(null)
  const root = await inlineHtmlPage(source, assets, directory, { pageLinks })
  documents['index.html'] = root
  for (const page of pages) {
    const base = page.path.slice(0, page.path.lastIndexOf('/') + 1)
    documents[page.path] = await inlineHtmlPage(await page.blob.text(), assets, base, { pageLinks })
  }
  return appendPortablePages(root, documents)
}

/** Blob documents allow normal offline navigation where browsers block data: HTML links. */
function appendPortablePages(source: string, pages: Record<string, string>) {
  const navigation = `(() => {
    const node = document.querySelector('script[data-markword-pages]');
    if (!node) return;
    const pages = JSON.parse(node.textContent);
    const script = document.currentScript.textContent;
    const append = html => html + '<script type="application/json" data-markword-pages>' +
      JSON.stringify(pages).replace(/</g, '\\\\u003c') + '<' + '/script><script data-markword-page-navigation>' + script + '<' + '/script>';
    const destinations = new WeakMap();
    document.addEventListener('click', event => {
      const link = event.target instanceof Element ? event.target.closest('a[href],area[href]') : null;
      const href = link && (destinations.get(link) || link.getAttribute('href'));
      if (!href || !href.startsWith('#markword-page:') || event.defaultPrevented) return;
      destinations.set(link, href);
      const target = decodeURIComponent(href.slice('#markword-page:'.length));
      const index = target.search(/[?#]/);
      const path = index < 0 ? target : target.slice(0, index);
      if (!Object.hasOwn(pages, path)) return;
      const fragment = target.includes('#') ? target.slice(target.indexOf('#')) : '';
      link.href = URL.createObjectURL(new Blob([append(pages[path])], { type: 'text/html' })) + fragment;
    });
  })();`
  const data = JSON.stringify(pages).replace(/</g, '\\u003c')
  return source + '<script type="application/json" data-markword-pages>' + data + '</script><script data-markword-page-navigation>' + navigation + '</script>'
}

async function inlineHtmlPage(source: string, assets: readonly HtmlAsset[], directory = '', options: { forPreview?: boolean; pageLinks?: ReadonlySet<string> } = {}) {
  if (!options.forPreview) source = materializeHtmlRuntimeStructure(source)
  const available = new Map(assets.map((asset) => [asset.path, asset]))
  const cached = new Map<string, string>()
  const code = new Map<string, string>()
  const embeddedPaths = new Map<string, string>()
  const modules = new Set<string>()
  const resolveModule = createHtmlModuleResolver(source, directory)
  const imports: Record<string, string> = Object.create(null)
  const moduleName = (path: string) => 'markword-local/' + path
  const moduleUrl = (url: string, base: string) => {
    const path = resolveHtmlAssetPath(resolveModule(url, base), base)
    if (!path || !available.has(path)) return url
    modules.add(path)
    return moduleName(path)
  }
  const embed = async (path: string, visiting = new Set<string>()): Promise<string | null> => {
    const asset = available.get(path)
    if (!asset) return null
    if (cached.has(path)) return cached.get(path)!
    if (visiting.has(path)) return 'data:text/css,'
    const type = assetType(asset)
    let blob = asset.blob.type === type ? asset.blob : new Blob([asset.blob], { type })
    let text: string | undefined
    const base = path.slice(0, path.lastIndexOf('/') + 1)
    if (type === 'text/css') {
      text = await blob.text()
      const urls = new Map<string, string>()
      const dependencies = new Set<string>()
      rewriteCssUrls(text, (url) => { dependencies.add(url); return url })
      for (const url of dependencies) {
        const dependency = resolveHtmlAssetPath(url, base)
        const embedded = dependency ? await embed(dependency, new Set([...visiting, path])) : null
        if (embedded) urls.set(url, embedded + (url.includes('#') ? url.slice(url.indexOf('#')) : ''))
      }
      text = rewriteCssUrls(text, (url) => urls.get(url) ?? url)
      blob = new Blob([text], { type })
    } else if (type === 'text/javascript') {
      text = rewriteJavaScriptUrls(await blob.text(), (url) => moduleUrl(url, base))
      blob = new Blob([text], { type })
    }
    const url = await dataUrl(blob)
    cached.set(path, url)
    embeddedPaths.set(url, path)
    if (text !== undefined) code.set(url, text)
    return url
  }
  const replacements = new Map<string, string>()
  const urls = new Set<string>()
  rewriteHtmlUrls(source, (url, kind) => {
    const page = kind === 'link' && resolveHtmlResourcePath(url, directory)
    if (!(kind === 'link' && (options.forPreview || (page && options.pageLinks?.has(page))))) urls.add(kind === 'module' ? resolveModule(url, directory) : url)
    return url
  })
  for (const url of urls) {
    const path = resolveHtmlAssetPath(url, directory)
    const embedded = path ? await embed(path) : null
    if (embedded) replacements.set(url, embedded + (url.includes('#') ? url.slice(url.indexOf('#')) : ''))
  }
  // Inline module imports use the page directory; external modules use their own.
  const embedded = rewriteHtmlUrls(source, (url, kind) => {
    if (kind === 'link') {
      if (options.forPreview) return url
      const page = resolveHtmlResourcePath(url, directory)
      if (page && options.pageLinks?.has(page)) return '#markword-page:' + encodeURIComponent(page + (url.match(/[?#].*$/)?.[0] ?? ''))
    }
    return replacements.get(kind === 'module' ? resolveModule(url, directory) : url) ?? url
  })
  const edits: Edit[] = []
  const deferred: string[] = []
  let bodyEnd = embedded.length
  let importMapAt = 0
  let existingImportMap: { from: number; to: number; value: Record<string, unknown> } | undefined
  htmlLanguage.parser.parse(embedded).iterate({ enter({ node, name }) {
    if (name !== 'Element') return
    const open = node.getChild('OpenTag') ?? node.getChild('SelfClosingTag')
    const tag = open?.getChild('TagName')
    if (!open || !tag) return
    const tagName = embedded.slice(tag.from, tag.to).toLowerCase()
    if (tagName === 'head') importMapAt = open.to
    if (tagName === 'body') bodyEnd = node.getChild('CloseTag')?.from ?? embedded.length
    if (tagName !== 'script' && tagName !== 'link') return
    const attributes = open.getChildren('Attribute').map((attribute) => {
      const name = attribute.getChild('AttributeName')!
      return { node: attribute, name: embedded.slice(name.from, name.to).toLowerCase(), value: attributeValue(embedded, attribute)?.value ?? '' }
    })
    if (tagName === 'script' && attributes.some(attribute => attribute.name === 'type' && attribute.value.toLowerCase() === 'importmap')) {
      const close = node.getChild('CloseTag')
      if (!existingImportMap && close) {
        try { existingImportMap = { from: open.to, to: close.from, value: JSON.parse(embedded.slice(open.to, close.from)) } }
        catch { /* Keep invalid source. */ }
      }
      return false
    }
    const url = attributes.find((attribute) => attribute.name === (tagName === 'script' ? 'src' : 'href'))?.value
    let text = url ? code.get(url) : undefined
    if (tagName === 'script' && !url) {
      const script = node.getChild('Script')
      if (script) {
        const original = embedded.slice(script.from, script.to)
        const value = rewriteJavaScriptUrls(original, (url) => moduleUrl(url, directory))
        if (value !== original) edits.push({ from: script.from, to: script.to, value })
      }
      return false
    }
    if (text === undefined || (tagName === 'link' && !attributes.some((attribute) => attribute.name === 'rel' && attribute.value.toLowerCase() === 'stylesheet'))) return
    const modulePath = url && embeddedPaths.get(url)
    if (tagName === 'script' && modulePath && attributes.some(attribute => attribute.name === 'type' && attribute.value.toLowerCase() === 'module')) {
      modules.add(modulePath)
      text = 'import ' + JSON.stringify(moduleName(modulePath)) + ';'
    }
    const removed = new Set(tagName === 'script' ? ['src', 'integrity', 'crossorigin'] : ['href', 'rel', 'integrity', 'crossorigin'])
    const kept = attributes.filter((attribute) => !removed.has(attribute.name)).map((attribute) => embedded.slice(attribute.node.from, attribute.node.to)).join(' ')
    const nextTag = tagName === 'link' ? 'style' : 'script'
    text = text.replace(new RegExp('</' + nextTag, 'gi'), '<\\/' + nextTag)
    const value = '<' + nextTag + (kept ? ' ' + kept : '') + '>' + text + '</' + nextTag + '>'
    const defer = !options.forPreview && tagName === 'script' && attributes.some((attribute) => attribute.name === 'defer')
      && !attributes.some((attribute) => attribute.name === 'type' && attribute.value.toLowerCase() === 'module')
    if (defer) deferred.push(value)
    edits.push({ from: node.from, to: node.to, value: defer ? '' : value })
    return false
  } })
  // Stable module names let circular imports resolve without recursive data URLs.
  for (const path of modules) {
    const asset = available.get(path)!
    const base = path.slice(0, path.lastIndexOf('/') + 1)
    const text = rewriteJavaScriptUrls(await asset.blob.text(), (url) => moduleUrl(url, base))
    imports[moduleName(path)] = await dataUrl(new Blob([text], { type: 'text/javascript' }))
  }
  if (Object.keys(imports).length) {
    if (existingImportMap) {
      const original = existingImportMap.value.imports
      const combined = { ...existingImportMap.value, imports: { ...(original && typeof original === 'object' ? original : {}), ...imports } }
      edits.push({ from: existingImportMap.from, to: existingImportMap.to, value: JSON.stringify(combined).replace(/</g, '\\u003c') })
    } else {
      const map = JSON.stringify({ imports }).replace(/</g, '\\u003c')
      edits.push({ from: importMapAt, to: importMapAt, value: '<script type="importmap">' + map + '</script>' })
    }
  }
  if (deferred.length) edits.push({ from: bodyEnd, to: bodyEnd, value: '\n' + deferred.join('\n') + '\n' })
  return applyEdits(embedded, edits)
}
