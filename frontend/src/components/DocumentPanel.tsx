import { Copy, Ellipsis, FileText, FolderOpen, Link2, Plus, RotateCcw, Search, SlidersHorizontal, Star, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type Ref } from 'react'
import { useI18n } from '../i18n'
import { documentName, listWorkspaceDrafts, loadPreference, savePreference, subscribeToDocuments, type DraftMetadata } from '../storage'
import { documentExcerpt, documentMatchQuery, documentUrl, matchesDocument, organizationMetadata, searchableDocument, searchTerms, type SearchableDocument } from '../documentSearch'
import { Modal } from './Modal'

const mobileQuery = window.matchMedia('(max-width: 900px)')
function subscribeToMobile(listener: () => void) {
  mobileQuery.addEventListener('change', listener)
  return () => mobileQuery.removeEventListener('change', listener)
}

type DocumentAction = (retry: boolean) => Promise<void>
export interface DocumentPanelHandle { resetFilters: () => void }
interface DocumentPanelProps {
  ref: Ref<DocumentPanelHandle>
  currentId: string
  busy: boolean
  onClose: () => void
  newDocumentAction: (copyFrom?: string) => () => Promise<void>
  onOpen: (id: string, query?: string) => Promise<void>
  onRename: (id: string, name: string, version: number) => Promise<void>
  onOrganize: (id: string, metadata: DraftMetadata, version: number) => Promise<void>
  onTrash: (id: string, version: number) => Promise<void>
  onRestore: (id: string, version: number) => Promise<void>
  hasConflict: boolean
}

interface Filters { view: 'all' | 'favorites' | 'trash'; folder: string; tag: string }
const defaultFilters: Filters = { view: 'all', folder: '', tag: '' }

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>
  const pattern = new RegExp('(' + terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'ig')
  return <>{text.split(pattern).map((part, index) => terms.includes(part.toLocaleLowerCase()) ? <mark key={index}>{part}</mark> : part)}</>
}

export function DocumentPanel({ ref, currentId, busy, onClose, newDocumentAction, onOpen, onRename, onOrganize, onTrash, onRestore, hasConflict }: DocumentPanelProps) {
  const { locale, t } = useI18n()
  const mobile = useSyncExternalStore(subscribeToMobile, () => mobileQuery.matches)
  const [documents, setDocuments] = useState<SearchableDocument[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState(() => loadPreference('document-search', ''))
  const [filters, setFilters] = useState<Filters>(() => ({ ...defaultFilters, ...loadPreference('document-filters', defaultFilters) }))
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filtersRef = useRef<HTMLDivElement>(null)
  const filterTriggerRef = useRef<HTMLButtonElement>(null)
  const filterCount = Number(Boolean(filters.folder)) + Number(Boolean(filters.tag))
  const folderLabel = filters.folder === '__unfiled__' ? t('Unfiled') : filters.folder.replaceAll('/', ' / ')
  const filterTitle = [t('Document filters'), folderLabel, filters.tag && '#' + filters.tag].filter(Boolean).join(' · ')
  const trash = filters.view === 'trash'
  const [renaming, setRenaming] = useState<{ id: string; name: string; version: number } | null>(null)
  const [organizing, setOrganizing] = useState<{ id: string; folder: string; tags: string; favorite: boolean; version: number } | null>(null)
  const [link, setLink] = useState<{ id: string; url: string; copied: boolean } | null>(null)
  const [failure, setFailure] = useState<{ message: string; action: DocumentAction } | null>(null)
  const [readError, setReadError] = useState('')
  const generation = useRef(0)
  const mounted = useRef(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const versions = useRef(new Map<string, number>())
  const currentVersion = (id: string) => {
    const version = versions.current.get(id)
    if (version === undefined) throw new Error(t('Document not found'))
    return version
  }
  const clearAction = () => setFailure(null)
  useEffect(() => { setFailure(null) }, [currentId])
  useImperativeHandle(ref, () => ({
    resetFilters() {
      setQuery('')
      setFilters(defaultFilters)
      setFiltersOpen(false)
    },
  }), [])
  const refresh = useCallback(async () => {
    const current = ++generation.current
    try {
      const drafts = await listWorkspaceDrafts()
      if (!mounted.current || current !== generation.current) return
      versions.current = new Map(drafts.map((draft) => [draft.id, draft.version ?? 0]))
      setDocuments(drafts.map((draft) => searchableDocument(draft, documentName(draft))))
      setLoading(false)
      setReadError('')
    } catch {
      if (!mounted.current || current !== generation.current) return
      setReadError(t('Could not read documents. Try again, or download your current document.'))
      setLoading(false)
    }
  }, [t])
  useEffect(() => {
    mounted.current = true
    searchRef.current?.focus({ preventScroll: true })
    void refresh()
    const unsubscribe = subscribeToDocuments(() => void refresh())
    return () => { mounted.current = false; unsubscribe() }
  }, [refresh])
  useEffect(() => { savePreference('document-filters', filters) }, [filters])
  useEffect(() => { savePreference('document-search', query) }, [query])
  useEffect(() => {
    if (!filtersOpen) return
    filtersRef.current?.querySelector('select')?.focus()
    const dismiss = (event: PointerEvent) => {
      if (!filtersRef.current?.contains(event.target as Node)) setFiltersOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [filtersOpen])
  const closeFilters = () => {
    setFiltersOpen(false)
    filterTriggerRef.current?.focus()
  }
  const run = async (action: DocumentAction, retry = false) => {
    clearAction()
    try {
      await action(retry)
      setRenaming(null)
      setOrganizing(null)
    } catch (error) {
      setFailure({ action, message: error instanceof Error ? error.message : t('Could not update the document. Please try again.') })
    }
    await refresh()
  }
  const createDocument = () => {
    const create = newDocumentAction()
    void run(async () => {
      await create()
      if (mobile) onClose()
    })
  }
  const terms = useMemo(() => searchTerms(query), [query])
  const folders = useMemo(() => [...new Set(documents.filter((document) => document.trashed === trash).flatMap((document) => document.folder.split('/').map((_, index, parts) => parts.slice(0, index + 1).join('/'))).filter(Boolean))].sort((a, b) => a.localeCompare(b, locale)), [documents, trash, locale])
  const tags = useMemo(() => [...new Set(documents.filter((document) => document.trashed === trash).flatMap((document) => document.tags))].sort((a, b) => a.localeCompare(b, locale)), [documents, trash, locale])
  const visible = documents.filter((document) => document.trashed === trash
    && (filters.view !== 'favorites' || document.favorite)
    && (!filters.folder || (filters.folder === '__unfiled__' ? !document.folder : document.folder === filters.folder || document.folder.startsWith(filters.folder + '/')))
    && (!filters.tag || document.tags.includes(filters.tag))
    && matchesDocument(document, terms))
  const filtered = Boolean(query.trim() || filters.folder || filters.tag || filters.view === 'favorites')
  const changeView = (view: Filters['view']) => {
    setFilters((current) => ({ ...current, view, folder: '', tag: '' }))
    setFiltersOpen(false)
    setRenaming(null); setOrganizing(null); setLink(null); clearAction()
  }
  const copyLink = async (document: SearchableDocument) => {
    const url = documentUrl(document.id)
    let copied = false
    try { await navigator.clipboard.writeText(url); copied = true } catch { /* The selectable field also supports browser clipboard permissions. */ }
    setLink({ id: document.id, url, copied })
    setRenaming(null); setOrganizing(null)
  }
  const closeItemMenu = (event: React.MouseEvent<HTMLButtonElement>) => event.currentTarget.closest('details')?.removeAttribute('open')

  const panel = <aside className="document-panel" id="workspace-documents" aria-label={t('Documents')} onKeyDown={(event) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (filtersOpen) { closeFilters(); return }
      if (renaming || organizing || link) { setRenaming(null); setOrganizing(null); setLink(null); clearAction() } else onClose()
    }
  }}>
    <header>
      <h2>{t('Documents')}</h2>
      <div className="document-panel__actions">
        <button type="button" className="icon-button" disabled={busy} onClick={createDocument} aria-label={t('New document')} title={t('New document')}><Plus size={19} aria-hidden="true" /></button>
        <button type="button" className="icon-button" onClick={onClose} aria-label={t('Close documents')}><X size={18} aria-hidden="true" /></button>
      </div>
    </header>
    <div className="document-panel__search-row">
      <label className="document-panel__search"><Search size={16} aria-hidden="true" /><input ref={searchRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('Search all documents')} aria-label={t('Search documents')} /></label>
      <div className="document-panel__filter-menu" ref={filtersRef} onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setFiltersOpen(false) }}>
        <button ref={filterTriggerRef} type="button" className={'document-filter-trigger ' + (filterCount ? 'is-active' : '')} aria-label={t('Document filters')} title={filterTitle} aria-haspopup="dialog" aria-expanded={filtersOpen} aria-controls="document-filters" onClick={() => setFiltersOpen((value) => !value)}><SlidersHorizontal size={17} aria-hidden="true" />{filterCount ? <span className="document-filter-count">{filterCount}</span> : null}</button>
        {filtersOpen ? <div id="document-filters" className="document-panel__filters" role="dialog" aria-label={t('Document filters')}>
          <label>{t('Folder')}<select aria-label={t('Filter by folder')} value={filters.folder} onChange={(event) => setFilters({ ...filters, folder: event.target.value })}>
            <option value="">{t('All folders')}</option><option value="__unfiled__">{t('Unfiled')}</option>
            {filters.folder && filters.folder !== '__unfiled__' && !folders.includes(filters.folder) ? <option value={filters.folder}>{filters.folder}</option> : null}
            {folders.map((folder) => <option key={folder} value={folder}>{folder.replaceAll('/', ' / ')}</option>)}
          </select></label>
          <label>{t('Tags')}<select aria-label={t('Filter by tag')} value={filters.tag} onChange={(event) => setFilters({ ...filters, tag: event.target.value })}>
            <option value="">{t('All tags')}</option>
            {filters.tag && !tags.includes(filters.tag) ? <option value={filters.tag}>{filters.tag}</option> : null}
            {tags.map((tag) => <option key={tag} value={tag}>#{tag}</option>)}
          </select></label>
          <div className="document-filter-actions"><button type="button" disabled={!filterCount} onClick={() => setFilters({ ...filters, folder: '', tag: '' })}>{t('Clear filters')}</button><button type="button" onClick={closeFilters}>{t('Done')}</button></div>
        </div> : null}
      </div>
    </div>
    <div className="document-panel__tabs" role="group" aria-label={t('Document list')}>
      <button type="button" aria-pressed={filters.view === 'all'} onClick={() => changeView('all')}>{t('Documents')}</button>
      <button type="button" aria-pressed={filters.view === 'favorites'} onClick={() => changeView('favorites')}><Star size={14} aria-hidden="true" />{t('Favorites')}</button>
      <button type="button" aria-pressed={trash} onClick={() => changeView('trash')}><Trash2 size={14} aria-hidden="true" />{t('Trash')}</button>
    </div>
    {failure || readError || hasConflict ? <p className="document-panel__message" role="alert">
      {failure?.message || readError || t('Another tab saved changes. Save a copy to keep these edits.')}
      {hasConflict
        ? <button type="button" disabled={busy} onClick={() => void run(newDocumentAction(currentId))}>{t('Save a copy')}</button>
        : <button type="button" disabled={busy} onClick={() => failure ? void run(failure.action, true) : void refresh()}>{t('Try again')}</button>}
    </p> : null}
    <ul className="document-list" aria-label={t(trash ? 'Trashed documents' : 'Saved documents')} aria-busy={loading || busy}>
      {visible.map((document) => <li key={document.id} className={currentId === document.id ? 'is-current' : ''}>
        <div className="document-list__row">
          <button type="button" className="document-list__open" disabled={busy || trash} aria-current={currentId === document.id ? 'page' : undefined} onClick={() => void run(async () => { await onOpen(document.id, documentMatchQuery(document.text, query)); if (mobile) onClose() })} title={document.name}>
            <FileText size={16} aria-hidden="true" /><span>
              <strong>{document.favorite ? <Star size={12} className="document-list__star" aria-label={t('Favorite')} /> : null}<Highlight text={document.name} terms={terms} /></strong>
              <small className="document-list__metadata" title={[document.folder.replaceAll('/', ' / '), document.tags.map((tag) => '#' + tag).join(' ')].filter(Boolean).join(' · ')}>
                <span>{document.folder ? document.folder.replaceAll('/', ' / ') : new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(document.updatedAt)}</span>
                {document.tags.length ? <span className="document-list__tags">{document.tags.map((tag) => '#' + tag).join(' ')}</span> : null}
              </small>
              {query.trim() ? <span className="document-list__excerpt"><Highlight text={documentExcerpt(document.text, terms)} terms={terms} /></span> : null}
            </span>
          </button>
          {trash ? <button type="button" className="document-list__restore" disabled={busy} onClick={() => void run((retry) => onRestore(document.id, retry ? currentVersion(document.id) : document.version))} aria-label={t('Restore {name}', { name: document.name })} title={t('Restore')}><RotateCcw size={17} aria-hidden="true" /></button>
            : <details className="document-list__actions"><summary aria-label={t('Actions for {name}', { name: document.name })}><Ellipsis size={18} aria-hidden="true" /></summary><div>
              <button type="button" disabled={busy} onClick={(event) => { closeItemMenu(event); setRenaming(document); setOrganizing(null); setLink(null); clearAction() }}>{t('Rename')}</button>
              <button type="button" disabled={busy} onClick={(event) => { closeItemMenu(event); setOrganizing({ id: document.id, folder: document.folder, tags: document.tags.join(', '), favorite: document.favorite, version: document.version }); setRenaming(null); setLink(null); clearAction() }}><FolderOpen size={14} aria-hidden="true" />{t('Organize')}</button>
              <button type="button" disabled={busy} onClick={(event) => { closeItemMenu(event); void run((retry) => onOrganize(document.id, { favorite: !document.favorite }, retry ? currentVersion(document.id) : document.version)) }}><Star size={14} aria-hidden="true" />{t(document.favorite ? 'Remove from favorites' : 'Add to favorites')}</button>
              <button type="button" disabled={busy} onClick={(event) => { closeItemMenu(event); void copyLink(document) }}><Link2 size={14} aria-hidden="true" />{t('Copy document link')}</button>
              <button type="button" disabled={busy} onClick={(event) => { closeItemMenu(event); void run(newDocumentAction(document.id)) }}><Copy size={14} aria-hidden="true" />{t('Duplicate')}</button>
              <button type="button" disabled={busy} onClick={(event) => { closeItemMenu(event); void run((retry) => onTrash(document.id, retry ? currentVersion(document.id) : document.version)) }}><Trash2 size={14} aria-hidden="true" />{t('Move to trash')}</button>
            </div></details>}
        </div>
        {renaming?.id === document.id ? <form className="document-list__rename" onSubmit={(event) => { event.preventDefault(); void run((retry) => onRename(renaming.id, renaming.name, retry ? currentVersion(renaming.id) : renaming.version)) }}>
          <input aria-label={t('Document name')} autoFocus maxLength={120} onKeyDown={(event) => {
            if ((event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) && (event.key === 'Enter' || event.key === 'Escape')) { event.preventDefault(); event.stopPropagation() }
          }} value={renaming.name} onChange={(event) => { setRenaming({ ...renaming, name: event.target.value }); clearAction() }} />
          <div><button type="button" disabled={busy} onClick={() => { setRenaming(null); clearAction() }}>{t('Cancel')}</button><button type="submit" disabled={busy || !renaming.name.trim()}>{t('Save name')}</button></div>
        </form> : null}
        {organizing?.id === document.id ? <form className="document-list__rename document-list__organize" onSubmit={(event) => {
          event.preventDefault()
          const metadata = organizationMetadata(organizing.folder, organizing.tags, organizing.favorite)
          void run((retry) => onOrganize(organizing.id, metadata, retry ? currentVersion(organizing.id) : organizing.version))
        }}>
          <label>{t('Folder')}<input autoFocus list="document-folder-options" maxLength={120} value={organizing.folder} placeholder={t('Unfiled')} onChange={(event) => setOrganizing({ ...organizing, folder: event.target.value })} /></label>
          <datalist id="document-folder-options">{folders.map((folder) => <option key={folder} value={folder} />)}</datalist>
          <label>{t('Tags')}<input maxLength={600} value={organizing.tags} placeholder={t('History, exam')} onChange={(event) => setOrganizing({ ...organizing, tags: event.target.value })} /></label>
          <label className="document-list__favorite"><input type="checkbox" checked={organizing.favorite} onChange={(event) => setOrganizing({ ...organizing, favorite: event.target.checked })} /><Star size={14} aria-hidden="true" />{t('Favorite')}</label>
          <div><button type="button" disabled={busy} onClick={() => { setOrganizing(null); clearAction() }}>{t('Cancel')}</button><button type="submit" disabled={busy}>{t('Save')}</button></div>
        </form> : null}
        {link?.id === document.id ? <div className="document-list__link">
          <label>{t('Document link')}<input readOnly value={link.url} onFocus={(event) => event.currentTarget.select()} /></label>
          <div><span role="status">{link.copied ? t('Link copied') : t('Select and copy the link')}</span><button type="button" className="icon-button" onClick={() => setLink(null)} aria-label={t('Close document link')}><X size={16} /></button></div>
        </div> : null}
      </li>)}
      {!visible.length ? <li className="document-list__empty">{t(loading ? 'Opening documents…' : filtered ? 'No matching documents.' : trash ? 'The trash is empty.' : 'Create a document to start writing.')}</li> : null}
    </ul>
    <footer><output aria-live="polite">{t(visible.length === 1 ? '1 document' : '{count} documents', { count: visible.length })}</output>{filtered ? <button type="button" onClick={() => { setQuery(''); setFilters({ ...defaultFilters, view: trash ? 'trash' : 'all' }) }}>{t('Clear filters')}</button> : null}</footer>
  </aside>
  return mobile ? <Modal label={t('Documents')} onClose={onClose} closeOnBackdrop={false} className="documents-overlay">{panel}</Modal> : panel
}
