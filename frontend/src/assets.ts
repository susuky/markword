import { translate } from './i18n'
import { createHtmlModuleResolver, htmlAssetDependencies, referencedHtmlAssetPaths, resolveHtmlAssetPath, resolveHtmlResourcePath, rewriteCssUrls, rewriteHtmlUrls, rewriteJavaScriptUrls } from './htmlAssets'
import { DOCUMENT_MODES, normalizeDocumentMode } from './documentMode'
import type { DocumentMode } from './types'
import type { ImportSummary } from './importSummary'
import { unzipBounded } from './zip'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { normalizeReference, unescapeAll } from 'markdown-it/lib/common/utils.mjs'
import {
  getAssetsByPaths,
  listAssets,
  listWorkspaceDrafts,
  listWorkspaceRevisions,
  putAssets,
  usesSharedWorkspace,
  type AssetKind,
  type DraftMetadata,
  type StoredAsset,
} from './storage'

export const MAX_LOCAL_ASSET_BYTES = 200 * 1024 * 1024
export const PROJECT_ARCHIVE_MIME = 'application/zip'
export type ProjectArchiveScope = 'all' | 'document'
export const MAX_EXPORT_IMAGE_BYTES = 3 * 1024 * 1024
const MAX_EXPORT_MARKDOWN_LENGTH = 5_000_000
const EXPORT_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'])

const ASSET_DIRECTORY = 'assets/'
const PROJECT_MANIFEST = 'markword.json'
const MAX_PROJECT_ARCHIVE_BYTES = 512 * 1024 * 1024
const MAX_PROJECT_UNPACKED_BYTES = 500 * 1024 * 1024
const MAX_PROJECT_ENTRIES = 2000
const IMAGE_EXTENSIONS = new Set(['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'])
const VIDEO_EXTENSIONS = new Set(['m4v', 'mov', 'mp4', 'ogv', 'webm'])
const AUDIO_EXTENSIONS = new Set(['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'wav', 'webm'])

interface ProjectManifest {
  metadata?: DraftMetadata
  mode?: DocumentMode
  version: 1
  document: string
  createdAt: string
  missingAssets?: string[]
  assets?: Array<{
    path: string
    name: string
    type: string
    kind: AssetKind
  }>
}

export interface ProjectArchive {
  metadata: DraftMetadata
  mode: DocumentMode
  markdown: string
  documentName: string
  assets: StoredAsset[]
  importSummary?: ImportSummary
}

function createId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function extensionOf(name: string): string {
  const match = name.toLocaleLowerCase().match(/\.([a-z0-9]{1,12})$/)
  return match?.[1] ?? ''
}

function mimeTypeFromName(name: string): string {
  const extension = extensionOf(name)
  const known: Record<string, string> = {
    aac: 'audio/aac',
    avif: 'image/avif',
    bmp: 'image/bmp',
    css: 'text/css',
    js: 'text/javascript',
    mjs: 'text/javascript',
    json: 'application/json',
    html: 'text/html',
    htm: 'text/html',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    flac: 'audio/flac',
    gif: 'image/gif',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    m4a: 'audio/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    oga: 'audio/ogg',
    ogg: 'audio/ogg',
    ogv: 'video/ogg',
    pdf: 'application/pdf',
    png: 'image/png',
    svg: 'image/svg+xml',
    wav: 'audio/wav',
    webm: VIDEO_EXTENSIONS.has(extension) ? 'video/webm' : 'application/octet-stream',
    webp: 'image/webp',
  }
  return known[extension] ?? 'application/octet-stream'
}

export function assetKind(type: string, name = ''): AssetKind {
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  const extension = extensionOf(name)
  if (IMAGE_EXTENSIONS.has(extension)) return 'image'
  if (VIDEO_EXTENSIONS.has(extension)) return 'video'
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio'
  return 'file'
}

function safeFilename(input: string): string {
  const basename = input.split(/[\\/]/).pop()?.normalize('NFC') ?? 'asset'
  const withoutControls = Array.from(basename, (character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return codePoint <= 31 || codePoint === 127 ? '-' : character
  }).join('')
  const cleaned = withoutControls
    .replace(/[<>:"/\\|?*#%]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
  return (cleaned || 'asset').slice(0, 120)
}

function splitFilename(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return { stem: name, extension: '' }
  return { stem: name.slice(0, dot), extension: name.slice(dot) }
}

function uniqueAssetPath(filename: string, usedPaths: Set<string>): string {
  const safe = safeFilename(filename)
  const { stem, extension } = splitFilename(safe)
  let suffix = 1
  let candidate = `${ASSET_DIRECTORY}${safe}`
  while (usedPaths.has(candidate.toLocaleLowerCase())) {
    suffix += 1
    candidate = `${ASSET_DIRECTORY}${stem}-${suffix}${extension}`
  }
  usedPaths.add(candidate.toLocaleLowerCase())
  return candidate
}

export function normalizeAssetPath(value: string | null | undefined): string | null {
  if (!value) return null
  let path = value.trim()
  if (path.startsWith('<') && path.endsWith('>')) path = path.slice(1, -1)
  path = path.replace(/^\.\//, '').replace(/^\//, '')
  try {
    path = decodeURIComponent(path)
  } catch {
    return null
  }
  const parts = path.split('/')
  if (parts[0] !== 'assets' || parts.length < 2 || parts.some((part) => !part || part === '.' || part === '..')) return null
  return parts.join('/')
}

export function normalizeAssetUrl(value: string | null | undefined): string | null {
  if (!value) return null
  let url = value.trim()
  if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1)
  return normalizeAssetPath(url.split(/[?#]/, 1)[0])
}

function strictEncodeURIComponent(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
}

export function assetMarkdownUrl(path: string): string {
  return `./${path.split('/').map(strictEncodeURIComponent).join('/')}`
}

function escapeMarkdownLabel(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('[', '\\[').replaceAll(']', '\\]')
}

export function assetMarkdown(asset: StoredAsset): string {
  const url = assetMarkdownUrl(asset.path)
  const label = escapeMarkdownLabel(asset.name)
  if (asset.kind === 'image') return `![${label}](${url})`
  if (asset.kind === 'video') return `@[video](${url})`
  if (asset.kind === 'audio') return `@[audio](${url})`
  return `[📎 ${label}](${url})`
}

interface AssetReference {
  path: string
  from: number
  to: number
  image: boolean
  // Reference images become inline images, leaving shared link definitions intact.
  referenceTitle?: string
}

function parseAssetMarkdown(markdown: string) {
  let tree = markdownLanguage.parser.parse(markdown)
  if (markdown.includes('[^')) {
    // The editor's CommonMark parser treats a short footnote as a link
    // definition. Mask its opening bracket without shifting source positions
    // so images in Markword footnote content are parsed as inline Markdown.
    let footnotes = markdown
    tree.iterate({ enter({ node, name, from }) {
      if (name !== 'LinkReference') return
      const label = node.getChild('LinkLabel')
      if (label && markdown.slice(label.from, label.from + 2) === '[^') {
        footnotes = footnotes.slice(0, from) + 'x' + footnotes.slice(from + 1)
      }
    } })
    if (footnotes !== markdown) tree = markdownLanguage.parser.parse(footnotes)
  }
  return tree
}

function localAssetReferences(markdown: string): AssetReference[] {
  // Markdown escapes cannot encode letters; percent URLs and HTML entities can.
  // Skip parsing prose only when neither a literal nor encoded assets/ is possible.
  if (!/assets|[%&]/.test(markdown)) return []
  const references: AssetReference[] = []
  const definitions = new Map<string, { path: string | null; title: string }>()
  const pending: Array<{ label: string; from: number; to: number; image: boolean }> = []
  const tree = parseAssetMarkdown(markdown)
  // URL nodes preserve exact source ranges, including escaped parentheses and
  // angle brackets. Fenced/inline code has no link nodes and stays literal.
  tree.iterate({ enter({ node, name, from, to }) {
    if (name !== 'Image' && name !== 'Link' && name !== 'LinkReference') return
    const url = node.getChild('URL')
    const label = node.getChild('LinkLabel')
    const path = url ? normalizeAssetUrl(unescapeAll(markdown.slice(url.from, url.to))) : null
    if (name === 'LinkReference') {
      if (label) {
        const key = normalizeReference(markdown.slice(label.from + 1, label.to - 1))
        const title = node.getChild('LinkTitle')
        // CommonMark uses the first definition, even if it points outside assets/.
        if (!definitions.has(key)) definitions.set(key, { path, title: title ? markdown.slice(title.from, title.to) : '' })
      }
    } else if (url) {
      if (path) references.push({ path, from: url.from, to: url.to, image: name === 'Image' })
    } else {
      const closing = node.getChildren('LinkMark').find((mark) => markdown.slice(mark.from, mark.to) === ']')
      if (!closing) return
      const explicit = label ? markdown.slice(label.from + 1, label.to - 1) : ''
      pending.push({
        label: normalizeReference(explicit || markdown.slice(from + (name === 'Image' ? 2 : 1), closing.from)),
        from: closing.to,
        to,
        image: name === 'Image',
      })
    }
    // Nested images/links in alt text render as text, not additional resources.
    if (name === 'Image') return false
  } })
  for (const reference of pending) {
    const definition = definitions.get(reference.label)
    if (definition?.path) references.push({ ...reference, path: definition.path, referenceTitle: definition.title })
  }
  return references
}

export function referencedAssetPaths(markdown: string): Set<string> {
  return new Set(localAssetReferences(markdown).map(({ path }) => path))
}

export async function assetUsedElsewhere(path: string, currentDocumentId: string): Promise<boolean> {
  const [drafts, revisions] = await Promise.all([listWorkspaceDrafts(), listWorkspaceRevisions()])
  return [...drafts.filter((draft) => draft.id !== currentDocumentId), ...revisions]
    .some((record) => {
      const mode = normalizeDocumentMode(record.metadata.mode)
      return (mode === 'markdown' ? referencedAssetPaths(record.content) : mode === 'html' ? referencedHtmlAssetPaths(record.content) : new Set<string>()).has(path)
    })
}

function requireReferencedAssets(paths: Iterable<string>, assets: ReadonlyMap<string, StoredAsset>): void {
  for (const path of paths) {
    if (!assets.has(path)) throw new Error(translate('Local asset is missing: {file}. Restore it before exporting.', { file: path }))
  }
}

export async function prepareLocalAssets(files: readonly File[], reservedPaths: ReadonlySet<string> = new Set()): Promise<StoredAsset[]> {
  const existing = await listAssets()
  const usedPaths = new Set([...existing.map((asset) => asset.path.toLocaleLowerCase()), ...reservedPaths])
  const now = Date.now()
  const assets = files.map((file, index): StoredAsset => {
    if (file.size > MAX_LOCAL_ASSET_BYTES) {
      throw new Error(translate('{file} is larger than 200 MB', { file: file.name }))
    }
    const type = file.type || mimeTypeFromName(file.name)
    return {
      id: createId(),
      path: uniqueAssetPath(file.name, usedPaths),
      name: safeFilename(file.name),
      type,
      kind: assetKind(type, file.name),
      size: file.size,
      blob: file,
      createdAt: now + index,
      updatedAt: now + index,
    }
  })
  return assets
}

export async function importLocalAssets(files: readonly File[], reservedPaths: ReadonlySet<string> = new Set()): Promise<StoredAsset[]> {
  const assets = await prepareLocalAssets(files, reservedPaths)
  await putAssets(assets)
  return assets
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error(translate('Could not read local asset')))
    reader.readAsDataURL(blob)
  })
}

export async function inlineAssetsInHtml(html: string): Promise<string> {
  const document = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const elements = Array.from(document.body.querySelectorAll<HTMLElement>('[data-asset-path]'))
  const paths = [...new Set(elements.map((element) => normalizeAssetPath(element.dataset.assetPath)).filter((path): path is string => Boolean(path)))]
  const assets = await getAssetsByPaths(paths)
  requireReferencedAssets(paths, assets)
  const dataUrls = new Map<string, string>()
  for (const [path, asset] of assets) dataUrls.set(path, await blobToDataUrl(asset.blob))

  elements.forEach((element) => {
    const path = normalizeAssetPath(element.dataset.assetPath)
    const dataUrl = path ? dataUrls.get(path) : undefined
    if (dataUrl) {
      if (element instanceof HTMLAnchorElement) element.href = dataUrl
      else if (element instanceof HTMLImageElement || element instanceof HTMLVideoElement || element instanceof HTMLAudioElement) element.src = dataUrl
      element.classList.remove('is-loading', 'is-missing', 'is-resolved')
      element.dataset.markwordAssetPath = path!
    }
    element.removeAttribute('data-asset-path')
  })
  return document.body.innerHTML
}

export async function inlineLocalImagesForExport(markdown: string): Promise<string> {
  if (markdown.length > MAX_EXPORT_MARKDOWN_LENGTH) {
    throw new Error(translate('This document exceeds the export limits. Try a smaller document.'))
  }
  const images = localAssetReferences(markdown).filter(({ image }) => image)
  if (!images.length) return markdown
  const paths = [...new Set(images.map(({ path }) => path))]
  const assets = await getAssetsByPaths(paths)
  requireReferencedAssets(paths, assets)
  const types = new Map<string, string>()
  for (const [path, asset] of assets) {
    const declaredType = (asset.blob.type || asset.type || '').split(';')[0].trim().toLowerCase()
    const type = !declaredType || declaredType === 'application/octet-stream' ? mimeTypeFromName(asset.name) : declaredType
    if (!EXPORT_IMAGE_TYPES.has(type)) {
      throw new Error(translate('Cannot export {file}. Use a PNG, JPEG, GIF, WebP, or BMP image.', { file: asset.name }))
    }
    if (asset.blob.size > MAX_EXPORT_IMAGE_BYTES) {
      throw new Error(translate('Image {file} is larger than 3 MB. Use a smaller image or download portable HTML.', { file: asset.name }))
    }
    types.set(path, type)
  }
  const replacement = (image: AssetReference, url: string) => image.referenceTitle === undefined
    ? url : `(${url}${image.referenceTitle ? ` ${image.referenceTitle}` : ''})`
  const length = images.reduce((total, image) => {
    const bytes = assets.get(image.path)!.blob.size
    const header = `data:${types.get(image.path)};base64,`
    return total + replacement(image, header).length + 4 * Math.ceil(bytes / 3) - (image.to - image.from)
  }, markdown.length)
  if (length > MAX_EXPORT_MARKDOWN_LENGTH) {
    throw new Error(translate('Images make this document too large to export. Use smaller images or download portable HTML.'))
  }
  const dataUrls = new Map<string, string>()
  for (const [path, asset] of assets) {
    dataUrls.set(path, await blobToDataUrl(new Blob([asset.blob], { type: types.get(path) })))
  }
  let result = markdown
  for (const image of images.sort((a, b) => b.from - a.from)) {
    result = result.slice(0, image.from) + replacement(image, dataUrls.get(image.path)!) + result.slice(image.to)
  }
  return result
}

export async function createProjectArchive(markdown: string, title: string, assets: readonly StoredAsset[], mode: DocumentMode = 'markdown', scope: ProjectArchiveScope = 'all', metadata: DraftMetadata = {}): Promise<Blob> {
  const paths = mode === 'markdown' ? referencedAssetPaths(markdown) : mode === 'html' ? await htmlAssetDependencies(markdown, assets) : new Set<string>()
  if (mode === 'html') markdown = rewriteHtmlUrls(markdown, (url) => {
    const path = resolveHtmlAssetPath(url)
    return path ? assetMarkdownUrl(path) + (url.match(/[?#].*$/)?.[0] ?? '') : url
  })
  const available = new Map(assets.map((asset) => [asset.path, asset]))
  if (scope === 'document') requireReferencedAssets(paths, available)
  const missingAssets = [...paths].filter((path) => !available.has(path))
  if (scope === 'document') assets = assets.filter((asset) => paths.has(asset.path))
  const projectBytes = new Blob([markdown]).size + assets.reduce((total, asset) => total + asset.size, 0)
  if (projectBytes > MAX_PROJECT_UNPACKED_BYTES) throw new Error(translate('Project contents exceed 500 MB'))
  if (assets.length + 2 > MAX_PROJECT_ENTRIES) throw new Error(translate('Archive contents exceed the import limits'))
  const [fflate, assetEntries] = await Promise.all([
    import('fflate'),
    Promise.all(assets.map(async (asset) => {
      if (mode === 'html' && (/\.css$/i.test(asset.path) || asset.type === 'text/css')) {
        const directory = asset.path.slice(0, asset.path.lastIndexOf('/') + 1)
        const prefix = '../'.repeat(directory.split('/').filter(Boolean).length)
        const css = rewriteCssUrls(await asset.blob.text(), (url) => {
          const path = resolveHtmlAssetPath(url, directory)
          return path ? prefix + assetMarkdownUrl(path).slice(2) + (url.match(/[?#].*$/)?.[0] ?? '') : url
        })
        return [asset.path, new TextEncoder().encode(css)] as const
      }
      return [asset.path, new Uint8Array(await asset.blob.arrayBuffer())] as const
    })),
  ])
  const documentName = mode === 'html' ? 'index.html' : `${safeFilename(title).replace(/\.(?:md|markdown|txt|mmd|mermaid|html|htm)$/i, '') || 'markword-document'}.${DOCUMENT_MODES[mode].extension}`
  const manifest: ProjectManifest = {
    mode,
    metadata: { ...metadata },
    version: 1,
    document: documentName,
    createdAt: new Date().toISOString(),
    ...(missingAssets.length ? { missingAssets } : {}),
    assets: assets.map(({ path, name, type, kind }) => ({ path, name, type, kind })),
  }
  const entries: Record<string, Uint8Array> = {
    [documentName]: fflate.strToU8(markdown),
    [PROJECT_MANIFEST]: fflate.strToU8(JSON.stringify(manifest, null, 2)),
  }
  assetEntries.forEach(([path, bytes]) => { entries[path] = bytes })
  const contents = Object.values(entries)
  if (contents.some((bytes) => bytes.length > MAX_LOCAL_ASSET_BYTES) || contents.reduce((total, bytes) => total + bytes.length, 0) > MAX_PROJECT_UNPACKED_BYTES) {
    throw new Error(translate('Archive contents exceed the import limits'))
  }
  const archive = await new Promise<Uint8Array>((resolve, reject) => {
    fflate.zip(entries, { level: 0 }, (error, data) => {
      if (error) reject(error)
      else resolve(data)
    })
  })
  return new Blob([archive], { type: PROJECT_ARCHIVE_MIME })
}

function resolveArchivePath(value: string, directory = ''): string | null {
  if (!value || /^[\\/]|^[a-z][a-z0-9+.-]*:/i.test(value) || value.includes('\\') || value.includes('\0')) return null
  const parts = directory.split('/').filter(Boolean)
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/') || null
}

function resolveArchiveUrl(value: string, directory: string): string | null {
  const path = value.split(/[?#]/, 1)[0]
  try {
    return path.startsWith('/assets/') ? normalizeAssetPath(path)
      : resolveArchivePath(decodeURIComponent(path), directory)
  } catch { return null }
}

export function remapAssetPaths(markdown: string, replacements: ReadonlyMap<string, string>, archiveDirectory?: string): string {
  if (!replacements.size) return markdown
  // Exact URL ranges cover reference links and media without rewriting code.
  const edits: Array<{ from: number; to: number; path: string }> = []
  parseAssetMarkdown(markdown).iterate({ enter(node) {
    if (node.name !== 'URL') return
    const rawUrl = unescapeAll(markdown.slice(node.from, node.to))
    const url = rawUrl.startsWith('<') && rawUrl.endsWith('>') ? rawUrl.slice(1, -1) : rawUrl
    const end = url.search(/[?#]/)
    const suffix = end < 0 ? '' : url.slice(end).replace(/[\s<>()\\]/g, strictEncodeURIComponent)
    let original = normalizeAssetUrl(url)
    if (archiveDirectory !== undefined) {
      original = resolveArchiveUrl(url, archiveDirectory)
    }
    const replacement = original && replacements.get(original)
    if (replacement && normalizeAssetUrl(url) !== replacement) {
      edits.push({ from: node.from, to: node.to, path: assetMarkdownUrl(replacement) + suffix })
    }
  } })
  for (const { from, to, path } of edits.sort((a, b) => b.from - a.from)) {
    markdown = markdown.slice(0, from) + path + markdown.slice(to)
  }
  return markdown
}

export async function readProjectArchiveEntries(file: File): Promise<Record<string, Uint8Array>> {
  if (file.size > MAX_PROJECT_ARCHIVE_BYTES) throw new Error(translate('Project archive is larger than 512 MB'))
  return unzipBounded(new Uint8Array(await file.arrayBuffer()), {
    maxTotalBytes: MAX_PROJECT_UNPACKED_BYTES,
    maxEntryBytes: MAX_LOCAL_ASSET_BYTES,
    maxEntries: MAX_PROJECT_ENTRIES,
  })
}

export async function importProjectArchive(file: File, archiveEntries?: Readonly<Record<string, Uint8Array>>): Promise<ProjectArchive> {
  const [fflate, unpacked] = await Promise.all([
    import('fflate'),
    archiveEntries ?? readProjectArchiveEntries(file),
  ])
  const files: Record<string, Uint8Array> = Object.create(null)
  for (const [rawName, bytes] of Object.entries(unpacked)) {
    const name = resolveArchivePath(rawName)
    if (!name || rawName.endsWith('/') || name.split('/').some((part) => part === '__MACOSX' || part === '.DS_Store')) continue
    if (Object.hasOwn(files, name)) throw new Error(translate('Archive is damaged or uses an unsupported format'))
    files[name] = bytes
  }
  const names = Object.keys(files)
  // ZIP tools commonly wrap the entire project in one or more folders.
  let directory = names[0]?.slice(0, names[0].lastIndexOf('/') + 1) ?? ''
  while (directory && names.some((name) => !name.startsWith(directory))) {
    directory = directory.slice(0, directory.slice(0, -1).lastIndexOf('/') + 1)
  }
  const entries = Object.fromEntries(names.map((name) => [name.slice(directory.length), files[name]]))

  let manifest: ProjectManifest | null = null
  if (entries[PROJECT_MANIFEST]) {
    try {
      const parsed = JSON.parse(fflate.strFromU8(entries[PROJECT_MANIFEST])) as Partial<ProjectManifest>
      if (parsed.version === 1 && typeof parsed.document === 'string') manifest = parsed as ProjectManifest
    } catch {
      throw new Error(translate('Project manifest is invalid'))
    }
  }
  const entryNames = Object.keys(entries)
  const markdownNames = entryNames.filter((name) => /\.(?:md|markdown)$/i.test(name))
  const htmlNames = entryNames.filter((name) => /\.html?$/i.test(name))
  const manifestDocument = manifest ? resolveArchivePath(manifest.document) : null
  const documentName = manifestDocument && Object.hasOwn(entries, manifestDocument) ? manifestDocument
    : (!manifest ? htmlNames.find((name) => /^index\.html?$/i.test(name)) : undefined)
      ?? markdownNames.find((name) => !name.includes('/')) ?? markdownNames[0]
      ?? (!manifest ? htmlNames.find((name) => !name.includes('/')) ?? htmlNames[0] : undefined)
  if (!documentName) throw new Error(translate('Project archive does not contain a Markdown or HTML document'))

  const existing = await listAssets()
  const usedPaths = new Set(existing.map((asset) => asset.path.toLocaleLowerCase()))
  const archivePaths = new Set(Object.keys(entries).map(normalizeAssetPath).filter((path): path is string => Boolean(path)))
  const reservedPaths = new Set([...usedPaths, ...Array.from(archivePaths, (path) => path.toLocaleLowerCase())])
  const replacements = new Map<string, string>()
  const manifestAssetEntries = Array.isArray(manifest?.assets) ? manifest.assets : []
  const manifestAssets = new Map(manifestAssetEntries.flatMap((asset) => {
    if (!asset || typeof asset !== 'object' || typeof asset.path !== 'string') return []
    const path = normalizeAssetPath(asset.path)
    return path ? [[path, asset] as const] : []
  }))
  const now = Date.now()
  const importedPaths = new Set<string>()
  const originalHtmlAssets: Array<Pick<StoredAsset, 'path' | 'type' | 'blob'>> = []
  const importedAssets = Object.entries(entries).flatMap(([rawPath, bytes], index): StoredAsset[] => {
    if (rawPath === documentName || rawPath === PROJECT_MANIFEST) return []
    const originalPath = manifest ? normalizeAssetPath(rawPath) : rawPath
    if (!originalPath) return []
    if (importedPaths.has(originalPath)) throw new Error(translate('Archive is damaged or uses an unsupported format'))
    importedPaths.add(originalPath)
    const path = normalizeAssetPath(originalPath) !== originalPath || usedPaths.has(originalPath.toLocaleLowerCase())
      ? uniqueAssetPath(originalPath.split('/').at(-1)!, reservedPaths) : originalPath
    usedPaths.add(path.toLocaleLowerCase())
    if (!manifest || path !== originalPath) replacements.set(originalPath, path)
    const metadata = manifestAssets.get(originalPath)
    const name = safeFilename(typeof metadata?.name === 'string' ? metadata.name : originalPath.split('/').at(-1) ?? 'asset')
    const type = typeof metadata?.type === 'string' && metadata.type.length <= 200 ? metadata.type : mimeTypeFromName(name)
    const kind = metadata?.kind && ['image', 'video', 'audio', 'file'].includes(metadata.kind)
      ? metadata.kind
      : assetKind(type, name)
    originalHtmlAssets.push({ path: originalPath, type, blob: new Blob([bytes], { type }) })
    return [{
      id: createId(),
      path,
      name,
      type,
      kind,
      size: bytes.byteLength,
      blob: new Blob([bytes], { type }),
      createdAt: now + index,
      updatedAt: now + index,
    }]
  })
  let markdown = fflate.strFromU8(entries[documentName])
  let mode = normalizeDocumentMode(manifest?.mode)
  let importSummary: ImportSummary | undefined
  let embeddedAssets: StoredAsset[] = []
  const documentDirectory = documentName.slice(0, documentName.lastIndexOf('/') + 1)
  if (!manifest && /\.html?$/i.test(documentName)) {
    const html = new DOMParser().parseFromString(markdown, 'text/html')
    if (html.querySelector('script#markword-source[type="application/json"]')) {
      const { importHtmlDocument } = await import('./htmlImport')
      const converted = await importHtmlDocument(new File([entries[documentName]], documentName, { type: 'text/html' }), {
        hasAsset: (url) => {
          const path = resolveArchiveUrl(url, documentDirectory)
          return path !== null && replacements.has(path)
        },
        reservedPaths,
      })
      markdown = converted.markdown
      mode = converted.mode
      embeddedAssets = converted.assets
      importSummary = { fileName: documentName, restoredSource: converted.restoredSource, warnings: converted.warnings }
    } else mode = 'html'
  }
  if (mode === 'html') {
    const missing = new Set<string>()
    const externalScripts = new Set<string>()
    const resolveModule = createHtmlModuleResolver(markdown, documentDirectory)
    const available = new Map(originalHtmlAssets.map((asset) => [asset.path, asset]))
    const visitedPages = new Set<string>()
    const moduleResolvers = new Map<string, ReturnType<typeof createHtmlModuleResolver>>()
    const discoverPage = async (html: string, directory: string) => {
      const resolver = createHtmlModuleResolver(html, directory)
      const pending = new Set<string>()
      const discover = (url: string, base: string) => {
        const path = resolveHtmlResourcePath(url, base)
        if (!path || path === documentName || url.endsWith('/')) return url
        if (!available.has(path)) missing.add(path)
        else pending.add(path)
        return url
      }
      const discoverModule = (url: string, base: string) => {
        const resolved = resolver(url, base)
        if (/^(?:https?:)?\/\//i.test(resolved)) externalScripts.add(resolved)
        return discover(resolved, base)
      }
      for (const script of new DOMParser().parseFromString(html, 'text/html').querySelectorAll<HTMLScriptElement>('script[src]')) {
        const url = script.getAttribute('src') ?? ''
        if (/^(?:https?:)?\/\//i.test(url)) externalScripts.add(url)
      }
      rewriteHtmlUrls(html, (url, kind) => kind === 'module' ? discoverModule(url, directory) : discover(url, directory))
      for (const path of pending) {
        const asset = available.get(path)!
        const base = path.slice(0, path.lastIndexOf('/') + 1)
        if (/\.css$/i.test(path) || asset.type === 'text/css') rewriteCssUrls(await asset.blob.text(), (url) => discover(url, base))
        else if (/\.(?:m?js)$/i.test(path) || /(?:java|ecma)script/.test(asset.type)) {
          if (!moduleResolvers.has(path)) moduleResolvers.set(path, resolver)
          rewriteJavaScriptUrls(await asset.blob.text(), (url) => discoverModule(url, base))
        } else if ((/\.html?$/i.test(path) || asset.type === 'text/html') && !visitedPages.has(path)) {
          visitedPages.add(path)
          await discoverPage(await asset.blob.text(), base)
        }
      }
    }
    await discoverPage(markdown, documentDirectory)
    const warnings = missing.size ? [{
      message: '{count} local resources are missing from this ZIP. Add the listed files to restore them.',
      count: missing.size,
      details: [...missing].slice(0, 20),
    }] : []
    if (externalScripts.size) warnings.push({
      message: 'This ZIP uses external scripts. Include local copies to run them in the isolated preview.',
      count: externalScripts.size,
      details: [...externalScripts].slice(0, 20),
    })
    importSummary = { fileName: documentName, preservedHtml: true, restoredSource: false, warnings }
    const relative = (path: string, base: string) => {
      const target = path.split('/')
      const from = base.split('/').filter(Boolean)
      while (from.length && target.length && from[0] === target[0]) { from.shift(); target.shift() }
      return (from.length ? '../'.repeat(from.length) : './') + target.map(strictEncodeURIComponent).join('/')
    }
    const remap = (url: string, base: string, outputBase = '') => {
      const original = resolveHtmlResourcePath(url, base)
      const replacement = original === documentName ? 'index.html' : original && (replacements.get(original) ?? (available.has(original) ? original : null))
      return replacement ? relative(replacement, outputBase) + (url.match(/[?#].*$/)?.[0] ?? '') : url
    }
    markdown = rewriteHtmlUrls(markdown, (url, kind) => remap(kind === 'module' ? resolveModule(url, documentDirectory) : url, documentDirectory))
    for (let index = 0; index < importedAssets.length; index += 1) {
      const original = originalHtmlAssets[index]
      const asset = importedAssets[index]
      const oldBase = original.path.slice(0, original.path.lastIndexOf('/') + 1)
      const newBase = asset.path.slice(0, asset.path.lastIndexOf('/') + 1)
      const html = /\.html?$/i.test(original.path) || original.type === 'text/html'
      const rewrite = html ? rewriteHtmlUrls : /\.css$/i.test(original.path) || original.type === 'text/css' ? rewriteCssUrls
        : /\.(?:m?js)$/i.test(original.path) || /(?:java|ecma)script/.test(original.type) ? rewriteJavaScriptUrls : null
      if (!rewrite) continue
      const source = await original.blob.text()
      const resolver = html ? createHtmlModuleResolver(source, oldBase) : moduleResolvers.get(original.path) ?? resolveModule
      const text = rewrite(source, (url, kind?: string) => remap(rewrite === rewriteJavaScriptUrls || kind === 'module' ? resolver(url, oldBase) : url, oldBase, newBase))
      asset.blob = new Blob([text], { type: asset.type })
      asset.size = asset.blob.size
    }
  }
  if (replacements.size && mode === 'markdown') {
    markdown = remapAssetPaths(markdown, replacements, manifest ? undefined : documentDirectory)
  }
  await putAssets(importedAssets)
  const metadata: DraftMetadata = manifest?.metadata && typeof manifest.metadata === 'object' && !Array.isArray(manifest.metadata)
    ? Object.fromEntries(Object.entries(manifest.metadata).filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value))) : {}
  return { markdown, mode, metadata, documentName, assets: [...importedAssets, ...embeddedAssets], importSummary }
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (usesSharedWorkspace || !navigator.storage?.persist) return false
  try {
    return await navigator.storage.persist()
  } catch {
    return false
  }
}

export function formatBytes(bytes: number, locale?: string): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = units[0]
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024
    unit = units[index]
  }
  return `${value.toLocaleString(locale, { maximumFractionDigits: value >= 10 ? 1 : 2 })} ${unit}`
}
