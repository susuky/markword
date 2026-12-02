import { documentPlainText, normalizeDocumentMode } from './documentMode'
import type { DraftMetadata, StoredDraft } from './storage'

export interface DocumentOrganization { folder: string; tags: string[]; favorite: boolean }
export interface SearchableDocument extends DocumentOrganization {
  id: string
  name: string
  version: number
  updatedAt: number
  trashed: boolean
  text: string
}

export function documentOrganization(metadata: DraftMetadata): DocumentOrganization {
  const folder = typeof metadata.folder === 'string' ? metadata.folder.trim() : ''
  const tags = typeof metadata.tags === 'string'
    ? [...new Set(metadata.tags.split(/[,，\n]/).map((tag) => tag.trim().replace(/^#/, '')).filter(Boolean))] : []
  return { folder, tags, favorite: metadata.favorite === true }
}

export function organizationMetadata(folder: string, tags: string, favorite: boolean): DraftMetadata {
  const normalized = documentOrganization({ folder, tags, favorite })
  return { folder: normalized.folder.replace(/\s*\/\s*/g, '/').replace(/^\/+|\/+$/g, ''), tags: normalized.tags.join(', '), favorite }
}

export function searchableDocument(draft: StoredDraft, name: string): SearchableDocument {
  return { id: draft.id, name, version: draft.version ?? 0, updatedAt: draft.updatedAt,
    trashed: Boolean(draft.trashedAt), text: documentPlainText(draft.content, normalizeDocumentMode(draft.metadata.mode)),
    ...documentOrganization(draft.metadata) }
}

export function searchTerms(query: string): string[] {
  return [...new Set(query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean))]
}

export function matchesDocument(document: SearchableDocument, terms: string[]) {
  const haystack = [document.name, document.text, document.folder, ...document.tags].join('\n').toLocaleLowerCase()
  return terms.every((term) => haystack.includes(term))
}

export function documentMatchQuery(text: string, query: string): string {
  const haystack = text.toLocaleLowerCase()
  const phrase = query.trim()
  if (phrase && haystack.includes(phrase.toLocaleLowerCase())) return phrase
  return searchTerms(query).map(term => ({ term, position: haystack.indexOf(term) }))
    .filter(match => match.position >= 0).sort((a, b) => a.position - b.position)[0]?.term ?? ''
}

export function documentExcerpt(text: string, terms: string[], length = 140) {
  const clean = text.replace(/\s+/g, ' ').trim()
  const positions = terms.map((term) => clean.toLocaleLowerCase().indexOf(term)).filter((position) => position >= 0)
  const start = positions.length ? Math.max(0, Math.min(...positions) - 32) : 0
  return (start ? '…' : '') + clean.slice(start, start + length) + (start + length < clean.length ? '…' : '')
}

export function documentUrl(id: string, base = window.location.href) {
  const url = new URL(base)
  url.searchParams.set('document', id)
  url.hash = ''
  return url.href
}

export function documentIdFromUrl(value = window.location.href) {
  try {
    const url = new URL(value, window.location.href)
    const current = new URL(window.location.href)
    if (url.origin !== current.origin || url.pathname !== current.pathname) return null
    return url.searchParams.get('document')?.trim() || null
  } catch { return null }
}
