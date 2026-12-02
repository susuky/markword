import { markdownLanguage } from '@codemirror/lang-markdown'
import { unescapeAll } from 'markdown-it/lib/common/utils.mjs'
import { importLocalAssets, normalizeAssetUrl, readProjectArchiveEntries, remapAssetPaths, referencedAssetPaths } from './assets'
import { DOCUMENT_MODES, normalizeDocumentMode } from './documentMode'
import { documentName, saveCurrentDraft, type DraftMetadata, type StoredAsset, type StoredDraft } from './storage'
import { documentUrl } from './documentSearch'
import { htmlAssetDependencies, inlineHtmlAssets, rewriteHtmlUrls } from './htmlAssets'
import type { DocumentMode } from './types'

const MANIFEST = 'markword-workspace.json'
const MAX_BYTES = 500 * 1024 * 1024
interface ArchiveDocument { id: string; path: string; metadata: DraftMetadata; createdAt: number; updatedAt: number }
interface WorkspaceManifest {
  kind: 'markword-workspace'
  version: 1
  activeDocumentId?: string
  documents: ArchiveDocument[]
  assets: Array<Pick<StoredAsset, 'path' | 'name' | 'type' | 'kind'>>
}
export interface ImportedWorkspace { documents: StoredDraft[]; assets: StoredAsset[] }

function safePart(value: string) {
  // eslint-disable-next-line no-control-regex -- File names exclude control characters.
  return value.normalize('NFC').replace(/[<>:"/\\|?*#%\u0000-\u001f]/g, '-').replace(/^\.+|[. ]+$/g, '').slice(0, 120) || 'Untitled'
}
function metadataOf(value: unknown): DraftMetadata {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry === null || ['string', 'number', 'boolean'].includes(typeof entry))) : {}
}
function archivePath(value: string, directory = '') {
  if (!value || /^[a-z][a-z0-9+.-]*:|^[\\/]/i.test(value) || value.includes('\\')) return null
  const parts = directory.split('/').filter(Boolean)
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { if (!parts.length) return null; parts.pop() } else parts.push(part)
  }
  return parts.join('/')
}
function relativeUrl(from: string, to: string) {
  const left = from.split('/').slice(0, -1)
  const right = to.split('/')
  while (left.length && right.length && left[0] === right[0]) { left.shift(); right.shift() }
  return (left.length ? '../'.repeat(left.length) : './') + right.map(encodeURIComponent).join('/')
}
function linkSuffix(url: string) { return url.includes('#') ? url.slice(url.indexOf('#')) : '' }
function linkDocumentId(value: string) {
  try { return new URL(value, window.location.href).searchParams.get('document') } catch { return null }
}
function rewriteDocumentUrls(source: string, mode: DocumentMode, rewrite: (url: string) => string) {
  if (mode === 'html') return rewriteHtmlUrls(source, rewrite)
  if (mode !== 'markdown') return source
  const edits: Array<{ from: number; to: number; value: string }> = []
  markdownLanguage.parser.parse(source).iterate({ enter({ node, name }) {
    if (name !== 'URL') return
    const raw = unescapeAll(source.slice(node.from, node.to))
    const url = raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw
    const value = rewrite(url)
    if (value !== url) edits.push({ from: node.from, to: node.to, value: value.replace(/[\s<>()\\]/g, (character) => encodeURIComponent(character).replace(/[()]/g, (part) => '%' + part.charCodeAt(0).toString(16).toUpperCase())) })
  } })
  for (const edit of edits.sort((a, b) => b.from - a.from)) source = source.slice(0, edit.from) + edit.value + source.slice(edit.to)
  return source
}

/** A folder of ordinary editable documents, shared assets and their organization. */
export async function createWorkspaceArchive(drafts: readonly StoredDraft[], assets: readonly StoredAsset[], activeDocumentId?: string): Promise<Blob> {
  const active = drafts.filter((draft) => !draft.trashedAt)
  if (!active.length) throw new Error('No documents to export')
  const usedNames = new Set<string>()
  const documents: ArchiveDocument[] = active.map((draft) => {
    const mode = normalizeDocumentMode(draft.metadata.mode)
    const folder = typeof draft.metadata.folder === 'string' ? draft.metadata.folder.split('/').filter(Boolean).map(safePart).join('/') : ''
    const prefix = 'docs/' + (folder ? folder + '/' : '')
    const stem = safePart(documentName(draft))
    const extension = '.' + DOCUMENT_MODES[mode].extension
    let path = prefix + stem + extension
    for (let suffix = 2; usedNames.has(path.toLocaleLowerCase()); suffix++) path = prefix + stem + '-' + suffix + extension
    usedNames.add(path.toLocaleLowerCase())
    return { id: draft.id, path, metadata: { ...draft.metadata, mode }, createdAt: draft.createdAt, updatedAt: draft.updatedAt }
  })
  const paths = new Map(documents.map((document) => [document.id, document.path]))
  const available = new Set(assets.map((asset) => asset.path))
  const { strToU8, zip } = await import('fflate')
  const entries: Record<string, Uint8Array> = Object.create(null)
  for (const [index, draft] of active.entries()) {
    const mode = normalizeDocumentMode(draft.metadata.mode)
    const dependencies = mode === 'markdown' ? referencedAssetPaths(draft.content) : mode === 'html' ? await htmlAssetDependencies(draft.content, assets) : new Set<string>()
    for (const path of dependencies) if (!available.has(path)) throw new Error('Local asset is missing: ' + path)
    let source = mode === 'html' ? await inlineHtmlAssets(draft.content, assets) : draft.content
    source = rewriteDocumentUrls(source, mode, (url) => {
      const id = linkDocumentId(url)
      const target = id ? paths.get(id) : undefined
      if (target) return relativeUrl(documents[index].path, target) + linkSuffix(url)
      const asset = normalizeAssetUrl(url)
      return asset ? relativeUrl(documents[index].path, asset) + (url.match(/[?#].*$/)?.[0] ?? '') : url
    })
    entries[documents[index].path] = strToU8(source)
  }
  for (const asset of assets) entries[asset.path] = new Uint8Array(await asset.blob.arrayBuffer())
  const manifest: WorkspaceManifest = { kind: 'markword-workspace', version: 1, activeDocumentId, documents,
    assets: assets.map(({ path, name, type, kind }) => ({ path, name, type, kind })) }
  entries[MANIFEST] = strToU8(JSON.stringify(manifest, null, 2))
  if (Object.keys(entries).length > 2000 || Object.values(entries).reduce((sum, bytes) => sum + bytes.length, 0) > MAX_BYTES) throw new Error('Archive contents exceed the import limits')
  const archive = await new Promise<Uint8Array>((resolve, reject) => zip(entries, { level: 0 }, (error, bytes) => error ? reject(error) : resolve(bytes)))
  return new Blob([archive], { type: 'application/zip' })
}

/** Create new documents and reconnect links to the imported copies. */
export async function importWorkspaceArchive(file: File, archiveEntries?: Readonly<Record<string, Uint8Array>>): Promise<ImportedWorkspace | null> {
  const entries = archiveEntries ?? await readProjectArchiveEntries(file)
  const manifestPath = Object.keys(entries).find((path) => path === MANIFEST)
    ?? Object.keys(entries).find((path) => path.endsWith('/' + MANIFEST))
  if (!manifestPath) return null
  const root = manifestPath.slice(0, -MANIFEST.length)
  const files: Record<string, Uint8Array> = Object.fromEntries(Object.entries(entries).filter(([path]) => path.startsWith(root)).map(([path, bytes]) => [path.slice(root.length), bytes]))
  const { strFromU8 } = await import('fflate')
  const manifest = JSON.parse(strFromU8(entries[manifestPath])) as WorkspaceManifest
  if (manifest.kind !== 'markword-workspace' || manifest.version !== 1 || !Array.isArray(manifest.documents) || !manifest.documents.length) throw new Error('Project manifest is invalid')
  const ids = new Set<string>(), paths = new Set<string>()
  const records = manifest.documents.map((entry) => {
    const path = typeof entry.path === 'string' ? archivePath(entry.path) : null
    if (typeof entry.id !== 'string' || !path?.startsWith('docs/') || !files[path] || ids.has(entry.id) || paths.has(path)) throw new Error('Project manifest is invalid')
    ids.add(entry.id); paths.add(path)
    return { ...entry, path, metadata: metadataOf(entry.metadata), newId: 'doc-' + crypto.randomUUID() }
  })
  const idMap = new Map(records.map((record) => [record.id, record.newId]))
  const pathMap = new Map(records.map((record) => [record.path, record.newId]))
  const assetRecords = Array.isArray(manifest.assets) ? manifest.assets : []
  const originalAssets = assetRecords.map((asset) => {
    const path = typeof asset.path === 'string' ? archivePath(asset.path) : null
    if (!path?.startsWith('assets/') || !files[path]) throw new Error('Project manifest is invalid')
    const type = typeof asset.type === 'string' ? asset.type : 'application/octet-stream'
    return { path, name: typeof asset.name === 'string' ? asset.name : path.split('/').at(-1)!, type, blob: new Blob([files[path]], { type }) }
  })
  // Resolve all HTML resources before adding documents to the workspace.
  const contents = await Promise.all(records.map(async (record) => {
    const source = strFromU8(files[record.path])
    return normalizeDocumentMode(record.metadata.mode) === 'html' ? inlineHtmlAssets(source, originalAssets, record.path.slice(0, record.path.lastIndexOf('/') + 1)) : source
  }))
  const assets = await importLocalAssets(originalAssets.map((asset) => new File([asset.blob], asset.name, { type: asset.type })))
  const assetPaths = new Map(originalAssets.map((asset, index) => [asset.path, assets[index].path]))
  const documents: StoredDraft[] = []
  for (const [index, record] of records.entries()) {
    const mode = normalizeDocumentMode(record.metadata.mode)
    const directory = record.path.slice(0, record.path.lastIndexOf('/') + 1)
    let source = mode === 'markdown' ? remapAssetPaths(contents[index], assetPaths, directory) : contents[index]
    source = rewriteDocumentUrls(source, mode, (url) => {
      const oldId = linkDocumentId(url)
      let target = oldId ? idMap.get(oldId) : undefined
      if (!target && !/^[a-z][a-z0-9+.-]*:|^\//i.test(url)) {
        try { const path = archivePath(decodeURIComponent(url.split(/[?#]/, 1)[0]), directory); if (path) target = pathMap.get(path) } catch { /* Keep the original URL if it is not a file link. */ }
      }
      return target ? documentUrl(target) + linkSuffix(url) : url
    })
    documents.push(await saveCurrentDraft(source, { ...record.metadata, mode }, null, record.newId))
  }
  const selected = idMap.get(manifest.activeDocumentId ?? '')
  if (selected) documents.sort((left, right) => Number(right.id === selected) - Number(left.id === selected))
  return { documents, assets }
}
