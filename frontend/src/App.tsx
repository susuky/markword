import {
  AlignCenter, ArrowLeftRight, BarChart3, CheckCircle2, Circle,
  ClipboardPaste, Ellipsis, Eye, FileText, FolderOpen, Link2,
  Maximize2, Paperclip, Save, Search, Unlink2, AlertCircle, Table2, PanelsTopLeft, PanelTopClose, PanelTopOpen, Undo2, Redo2, Plus, LayoutTemplate,
} from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { exportDocument } from './api'
import {
  assetMarkdown,
  assetUsedElsewhere,
  createProjectArchive,
  importLocalAssets,
  importProjectArchive,
  readProjectArchiveEntries,
  referencedAssetPaths,
  requestPersistentStorage,
} from './assets'
import { ActivityRail } from './components/ActivityRail'
import { AssetPanel } from './components/AssetPanel'
import { CommandPalette, type CommandAction } from './components/CommandPalette'
import { EditorPane, type EditorHandle } from './components/EditorPane'
import { DocumentPanel, type DocumentPanelHandle } from './components/DocumentPanel'
import { PasteHtmlDialog } from './components/PasteHtmlDialog'
import { extractPastedHtml } from './aiHtmlImport'
import { RenameDocumentDialog } from './components/RenameDocumentDialog'
import { refreshHtmlRuntimeState } from './htmlRuntimeState'
import { HtmlPreview, type HtmlPreviewHandle } from './components/HtmlPreview'
import { ImportSummaryPanel } from './components/ImportSummaryPanel'
import { ExportMenu, PreviewSettings, ToolbarMenu } from './components/DocumentMenus'
import { ExportPreview } from './components/ExportPreview'
import { Modal } from './components/Modal'
import { OutlinePanel, type OutlineHeading } from './components/OutlinePanel'
import { PreviewPane, type PreviewHandle } from './components/PreviewPane'
import type { TableLayout } from './tableLayout'
import { RevisionPanel } from './components/RevisionPanel'
import { ShortcutHelp } from './components/ShortcutHelp'
import { StatsPopover } from './components/StatsPopover'
import { IS_STATIC_DEPLOYMENT } from './deployment'
import { DOCUMENT_MODES, documentAsMarkdown, documentHeadingTitle, documentPlainText, normalizeDocumentMode } from './documentMode'
import { documentIdFromUrl } from './documentSearch'
import { convertDocumentFormat } from './documentConversion'
import { inlineHtmlAssets, referencedHtmlAssetPaths } from './htmlAssets'
import { createWorkspaceArchive, importWorkspaceArchive } from './workspaceArchive'
import { TemplatePicker } from './components/TemplatePicker'
import type { DocumentTemplate } from './documentTemplates'
import { useDebouncedStats } from './hooks/useDebouncedStats'
import { useI18n } from './i18n'
import { readImportSummary, type ImportSummary } from './importSummary'
import { canOpenLocalFile, canSaveLocalFile, FileChangedError, pickLocalFile, writeLocalFile, type LinkedFile } from './localFiles'
import './productivity.css'
import './markdownEditing.css'
import './workspaceDocuments.css'
import { SAMPLE_MARKDOWN } from './sample'
import { DEFAULT_SHORTCUTS, formatShortcut, normalizeShortcuts, shortcutFromEvent, type ShortcutMap } from './shortcuts'
import {
  deleteAsset,
  CURRENT_DRAFT_ID,
  createWorkspaceDocument,
  documentName as storedDocumentName,
  DraftConflictError,
  DraftPersistenceSession,
  getCurrentDraft,
  listAssets,
  listWorkspaceDrafts,
  loadPreference,
  renameWorkspaceDocument,
  updateWorkspaceDocumentMetadata,
  savePreference,
  setDocumentTrashed,
  type DraftMetadata,
  type PersistenceStatus,
  type StoredAsset,
  type StoredDraft,
} from './storage'
import { EXPORT_STYLES, isThemeName } from './themeConfig'
import { DEFAULT_EXPORT_SETTINGS, normalizeExportSettings } from './exportSettings'
import { portableHtml } from './portableHtml'
import { mergeTextEdit } from './textChanges'
import type { ChangeSet } from '@codemirror/state'
import {
  DEFAULT_PREVIEW_TYPOGRAPHY,
  normalizePreviewTypography,
} from './typography'
import type { DocumentMode, ExportStyleName, ThemeName } from './types'

const MAX_LOCAL_FILE_BYTES = 15 * 1024 * 1024
class DocumentActionError extends Error {}

function documentTitle(markdown: string, name?: string | null) {
  const title = name?.trim() || documentHeadingTitle(markdown) || 'markword-document'
  return title.replace(/[\\/:*?"<>|\r\n\t]/g, '_').slice(0, 120) || 'markword-document'
}

function downloadBlob(content: BlobPart, type: string, filename: string) {
  const blob = content instanceof Blob ? content : new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function collectHeadings(markdown: string): OutlineHeading[] {
  const headings: OutlineHeading[] = []
  let fence = ''
  markdown.split('\n').forEach((line, index) => {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      fence = fence === marker ? '' : (fence || marker)
      return
    }
    if (fence) return
    const match = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/)
      ?? line.match(/^\s*<summary>\s*<h([1-6])>(.*?)<\/h\1>\s*<\/summary>\s*$/i)
    if (!match) return
    const text = match[2].replace(/\[([^\]]+)]\([^)]*\)|[*_`~]/g, '$1').trim()
    const level = match[1].startsWith('#') ? match[1].length : Number(match[1])
    headings.push({ id: `${index + 1}-${headings.length}`, level, line: index + 1, text })
  })
  return headings
}

interface AppProps {
  initialDocumentId: string
  documentsOpen: boolean
  onDocumentsOpenChange: (open: boolean) => void
  updateAvailable: boolean
  onUpdateAvailableChange: (available: boolean) => void
  getLinkedFile: (id: string) => LinkedFile | null
  onDocumentSelect: (id: string) => void
  onLinkedFileChange: (id: string, file: LinkedFile | null) => void
}

export default function App({ initialDocumentId, documentsOpen, onDocumentsOpenChange: setDocumentsOpen, getLinkedFile, onDocumentSelect, onLinkedFileChange, updateAvailable, onUpdateAvailableChange: setUpdateAvailable }: AppProps) {
  const { locale, setLocale, t } = useI18n()
  const initialSampleRef = useRef(IS_STATIC_DEPLOYMENT && initialDocumentId === CURRENT_DRAFT_ID ? SAMPLE_MARKDOWN[locale] : '')
  const [mode, setMode] = useState<DocumentMode>('markdown')
  const [markdown, setMarkdown] = useState(initialSampleRef.current)
  const [theme, setTheme] = useState<ThemeName>(() => loadPreference('theme', 'Light'))
  const [split, setSplit] = useState(() => loadPreference('split', 49))
  const [statsOpen, setStatsOpen] = useState(false)
  const [previewTypography, setPreviewTypography] = useState(() => normalizePreviewTypography(
    loadPreference<unknown>('preview-typography', DEFAULT_PREVIEW_TYPOGRAPHY),
  ))
  const [exportStyle, setExportStyle] = useState<ExportStyleName>(() => {
    const style = loadPreference<ExportStyleName>('export-style', 'Classic')
    return typeof style === 'string' && Object.hasOwn(EXPORT_STYLES, style) ? style : 'Classic'
  })
  const [exportSettings, setExportSettings] = useState(() => normalizeExportSettings(loadPreference<unknown>('export-settings', DEFAULT_EXPORT_SETTINGS)))
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false)
  const [exporting, setExporting] = useState<'pdf' | 'docx' | null>(null)
  const [notice, setNotice] = useState('')
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null)
  const [importSummaryOpen, setImportSummaryOpen] = useState(false)
  const [name, setDocumentName] = useState<string | null>(null)
  const [renamingDocument, setRenamingDocument] = useState(false)
  const [documentBusy, setDocumentBusy] = useState(false)
  const noticeTimerRef = useRef<number | null>(null)
  const [activeLine, setActiveLine] = useState(1)
  const [mobileOutlineOpen, setMobileOutlineOpen] = useState(false)
  const [outlineCollapsed, setOutlineCollapsed] = useState(() => loadPreference('outline-collapsed', false))
  const [commandOpen, setCommandOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [pasteHtmlDraft, setPasteHtmlDraft] = useState<string | null>(null)
  const [shortcuts, setShortcuts] = useState(() => {
    try { return normalizeShortcuts(loadPreference('shortcuts', {})) }
    catch { return { ...DEFAULT_SHORTCUTS } }
  })
  const [focusMode, setFocusMode] = useState(false)
  const [typewriterMode, setTypewriterMode] = useState(false)
  const [syncEnabled, setSyncEnabled] = useState(() => loadPreference('sync-enabled', true))
  const [mobileView, setMobileView] = useState<'editor' | 'preview'>(() => loadPreference<unknown>('show-source', !loadPreference('live-editing', true)) !== false ? 'editor' : 'preview')
  const visualEditing = mode === 'markdown'
  const canHideSource = visualEditing || mode === 'html'
  const [showMarkdownSource, setShowMarkdownSource] = useState(() => loadPreference<unknown>('show-source', !loadPreference('live-editing', true)) !== false)
  const [showHtmlSource, setShowHtmlSource] = useState(() => loadPreference('html-show-source', false))
  const showVisualSource = mode === 'html' ? showHtmlSource : showMarkdownSource
  const [toolbarCollapsed, setToolbarCollapsed] = useState(() => loadPreference('toolbar-collapsed', false))
  const toggleSource = useCallback(() => {
    if (mode === 'html') setShowHtmlSource((shown) => !shown)
    else setShowMarkdownSource((shown) => !shown)
    setMobileView('preview')
  }, [mode])
  const runInSource = useCallback((action: () => void) => {
    if (mode === 'html') setShowHtmlSource(true)
    else setShowMarkdownSource(true)
    setMobileView('editor')
    requestAnimationFrame(action)
  }, [mode])
  const [dragActive, setDragActive] = useState(false)
  const [revisionsOpen, setRevisionsOpen] = useState(false)
  const [assetsOpen, setAssetsOpen] = useState(false)
  const [assets, setAssets] = useState<StoredAsset[]>([])
  const [assetVersion, setAssetVersion] = useState(0)
  const [assetBusy, setAssetBusy] = useState(false)
  const [importingWord, setImportingWord] = useState(false)
  const wordImportBusyRef = useRef(false)
  const fileBusyRef = useRef(false)
  const [fileBusy, setFileBusy] = useState<'opening' | 'saving' | null>(null)
  const [linkedFile, setLinkedFile] = useState<LinkedFile | null>(() => getLinkedFile(initialDocumentId))
  const [fileError, setFileError] = useState('')
  const [fileSaveFailed, setFileSaveFailed] = useState(false)
  const [clientExporting, setClientExporting] = useState<'html' | 'project' | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [storageReady, setStorageReady] = useState(false)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatus>('idle')
  const remoteChangeRef = useRef<(draft: StoredDraft, changes: ChangeSet) => void>(() => {})
  const [persistence, setPersistence] = useState(() => new DraftPersistenceSession({
    documentId: initialDocumentId, onStatusChange: setPersistenceStatus,
    onRemoteChange: (draft, changes) => remoteChangeRef.current(draft, changes),
  }))
  const persistenceRef = useRef(persistence)
  persistenceRef.current = persistence
  const storageReadyRef = useRef(storageReady)
  storageReadyRef.current = storageReady
  const initialPersistence = useRef(persistence).current
  const initialHydratedRef = useRef(false)
  const documentId = persistence.documentId
  const deferredDocument = useDeferredValue(useMemo(() => ({ documentId, markdown }), [documentId, markdown]))
  const deferredMarkdown = deferredDocument.documentId === documentId ? deferredDocument.markdown : markdown
  const documentVersionRef = useRef(0)
  const importSummaryData = importSummary ? JSON.stringify(importSummary) : null
  const currentDocumentRef = useRef({ markdown, mode, theme, importSummary: importSummaryData, name })
  currentDocumentRef.current = { markdown, mode, theme, importSummary: importSummaryData, name }
  const activeLineRef = useRef(1)
  const workspaceRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const shell = workspaceRef.current?.closest<HTMLElement>('.app-shell')
    if (!shell) return
    const updateViewport = () => {
      const height = window.visualViewport?.height ?? window.innerHeight
      shell.style.setProperty('--editor-viewport-height', `${height}px`)
      shell.dataset.shortViewport = String(height < 500)
    }
    updateViewport()
    window.addEventListener('resize', updateViewport)
    window.visualViewport?.addEventListener('resize', updateViewport)
    return () => {
      window.removeEventListener('resize', updateViewport)
      window.visualViewport?.removeEventListener('resize', updateViewport)
      shell.style.removeProperty('--editor-viewport-height')
      delete shell.dataset.shortViewport
    }
  }, [hydrated])

  const documentPanelRef = useRef<DocumentPanelHandle>(null)
  const editorRef = useRef<EditorHandle>(null)
  const previewRef = useRef<PreviewHandle>(null)
  const htmlPreviewRef = useRef<HtmlPreviewHandle>(null)
  const [librarySearch, setLibrarySearch] = useState<{ id: string; query: string } | null>(null)
  useEffect(() => {
    if (!librarySearch || librarySearch.id !== documentId || documentBusy) return
    const visual = mode === 'markdown' || mode === 'html'
    setMobileView(visual ? 'preview' : 'editor')
    const frame = requestAnimationFrame(() => {
      if (mode === 'html') htmlPreviewRef.current?.search(librarySearch.query)
      else if (mode === 'markdown') previewRef.current?.search(librarySearch.query)
      else editorRef.current?.search(librarySearch.query)
      setLibrarySearch(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [librarySearch, documentId, mode, documentBusy])
  const writingPaneRef = useRef<'source' | 'preview' | null>(null)
  const searchDocument = useCallback(() => {
    if (canHideSource && (!showVisualSource || writingPaneRef.current === 'preview')) {
      setMobileView('preview')
      if (mode === 'html') htmlPreviewRef.current?.search()
      else previewRef.current?.search()
    } else runInSource(() => editorRef.current?.search())
  }, [canHideSource, mode, runInSource, showVisualSource])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const assetInputRef = useRef<HTMLInputElement>(null)
  const countedText = useMemo(() => documentPlainText(markdown, mode), [markdown, mode])
  const { stats, available } = useDebouncedStats(countedText)
  // Explicit Save still needs the live HTML frame even if the last snapshot was saved.
  const saveStatus = !IS_STATIC_DEPLOYMENT && fileBusy === 'saving' ? 'saving' : persistenceStatus
  const saveWarning = saveStatus === 'error' || saveStatus === 'conflict'
  const saveLabel = t(saveStatus === 'conflict'
    ? IS_STATIC_DEPLOYMENT ? 'Changed in another tab. Download a backup.' : 'Changed elsewhere. Save to keep a copy.'
    : saveStatus === 'saved' ? IS_STATIC_DEPLOYMENT ? 'Saved in this browser' : 'Saved locally'
      : saveStatus === 'error' ? IS_STATIC_DEPLOYMENT ? 'Draft not saved. Download a backup.' : 'Could not save. Try again.'
        : saveStatus === 'saving' ? 'Saving…' : 'Draft not saved')
  const fileDirty = linkedFile && (fileSaveFailed || (linkedFile.editorContent ?? linkedFile.content) !== markdown || linkedFile.mode !== mode)
  const fileSaveLabel = t(fileBusy === 'saving' ? 'Saving file…' : fileDirty ? 'File has unsaved changes' : 'Saved to file')
  const totalLines = Math.max(1, markdown.split('\n').length)
  const headings = useMemo(() => mode === 'markdown' ? collectHeadings(markdown) : [], [markdown, mode])
  const title = name || documentHeadingTitle(markdown, mode) || t('Untitled document')
  const referencedAssets = useMemo(() => mode === 'markdown' ? referencedAssetPaths(markdown) : mode === 'html' ? referencedHtmlAssetPaths(markdown) : new Set<string>(), [markdown, mode])
  activeLineRef.current = activeLine

  const changeMarkdown = useCallback((content: string, remote = false, changes?: ChangeSet, previous?: string) => {
    if (!remote && currentDocumentRef.current.mode === 'html') {
      const refreshed = refreshHtmlRuntimeState(content, currentDocumentRef.current.markdown)
      if (refreshed !== content) { content = refreshed; changes = undefined; previous = undefined }
    }
    if (!remote && content !== currentDocumentRef.current.markdown) documentVersionRef.current += 1
    currentDocumentRef.current.markdown = content
    setMarkdown(content)
    // Persist the edit during the input event, before a refresh can discard React effects.
    if (!remote && storageReadyRef.current) persistenceRef.current.update(content, undefined, changes, previous)
  }, [])

  const changeVisualMarkdown = useCallback((next: string, previous: string, target: Element | null) => {
    editorRef.current?.replaceFromPreview(mergeTextEdit(previous, next, currentDocumentRef.current.markdown), target)
    return true
  }, [])

  const changeVisualHtml = useCallback((next: string, target?: Element, previous = currentDocumentRef.current.markdown) => {
    editorRef.current?.replaceFromPreview(mergeTextEdit(previous, next, currentDocumentRef.current.markdown), target ?? null)
  }, [])

  const readCurrentSource = useCallback(async () => {
    if (currentDocumentRef.current.mode === 'html') await htmlPreviewRef.current?.flush()
    return currentDocumentRef.current.markdown
  }, [])

  const changeMode = useCallback((nextMode: DocumentMode, remote = false) => {
    if (!remote && nextMode !== currentDocumentRef.current.mode) documentVersionRef.current += 1
    currentDocumentRef.current.mode = nextMode
    setMode(nextMode)
    if (nextMode === 'html') setMobileView('preview')
  }, [])

  const changeImportSummary = useCallback((summary: ImportSummary | null) => {
    currentDocumentRef.current.importSummary = summary ? JSON.stringify(summary) : null
    setImportSummary(summary)
    setImportSummaryOpen(Boolean(summary?.warnings.length))
    setStatsOpen(false)
  }, [])

  remoteChangeRef.current = (draft, changes) => {
    if (draft.id !== persistenceRef.current.documentId) return
    editorRef.current?.replaceFromRemote(draft.content, changes)
    changeMarkdown(draft.content, true)
    changeMode(normalizeDocumentMode(draft.metadata.mode), true)
    const nextName = typeof draft.metadata.name === 'string' ? draft.metadata.name : null
    const summary = readImportSummary(draft.metadata.importSummary)
    currentDocumentRef.current.name = nextName
    currentDocumentRef.current.importSummary = summary ? JSON.stringify(summary) : null
    setDocumentName(nextName)
    setImportSummary(summary)
    if (isThemeName(draft.metadata.theme)) {
      currentDocumentRef.current.theme = draft.metadata.theme
      setTheme(draft.metadata.theme)
    }
  }

  useEffect(() => {
    if (initialHydratedRef.current || persistenceRef.current !== initialPersistence) return
    let cancelled = false
    void Promise.all([
      initialPersistence.initialize(initialSampleRef.current, { theme: 'Light' }),
      listAssets().catch(() => []),
    ]).then(([draft, storedAssets]) => {
      if (cancelled || initialHydratedRef.current || persistenceRef.current !== initialPersistence) return
      initialHydratedRef.current = true
      changeMarkdown(draft.content, true)
      changeMode(normalizeDocumentMode(draft.metadata.mode))
      const summary = readImportSummary(draft.metadata.importSummary)
      setImportSummary(summary)
      setDocumentName(typeof draft.metadata.name === 'string' ? draft.metadata.name : null)
      setAssets(storedAssets)
      const savedTheme = draft.metadata.theme
      if (isThemeName(savedTheme)) setTheme(savedTheme)
      setHydrated(true)
      setStorageReady(true)
    }).catch(() => {
      if (!cancelled) {
        setPersistenceStatus('error')
        setHydrated(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [changeMarkdown, changeMode, initialPersistence])

  useEffect(() => {
    if (storageReady) persistence.start()
    return () => persistence.stop()
  }, [persistence, storageReady])

  useEffect(() => {
    if (storageReady) {
      const current = currentDocumentRef.current
      persistence.update(current.markdown, { theme: current.theme, mode: current.mode, importSummary: current.importSummary, name: current.name })
    }
  }, [storageReady, mode, persistence, theme, importSummaryData, name])

  useEffect(() => { onLinkedFileChange(documentId, linkedFile) }, [documentId, linkedFile, onLinkedFileChange])

  useEffect(() => {
    savePreference('theme', theme)
    savePreference('split', split)
    savePreference('outline-collapsed', outlineCollapsed)
    savePreference('sync-enabled', syncEnabled)
    savePreference('export-style', exportStyle)
    savePreference('export-settings', exportSettings)
    savePreference('preview-typography', previewTypography)
    savePreference('show-source', showMarkdownSource)
    savePreference('html-show-source', showHtmlSource)
    savePreference('toolbar-collapsed', toolbarCollapsed)
  }, [exportSettings, exportStyle, outlineCollapsed, previewTypography, showMarkdownSource, showHtmlSource, split, syncEnabled, theme, toolbarCollapsed])

  const setMarkdownFontSize = useCallback((size: number) => {
    setPreviewTypography((current) => normalizePreviewTypography({ ...current, markdownFontSize: size }))
  }, [])

  const setMermaidFontSize = useCallback((size: number) => {
    setPreviewTypography((current) => normalizePreviewTypography({ ...current, mermaidFontSize: size }))
  }, [])

  const resetPreviewFontSizes = useCallback(() => {
    setPreviewTypography(DEFAULT_PREVIEW_TYPOGRAPHY)
  }, [])

  const showNotice = useCallback((message: string) => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    setNotice(message)
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null
      setNotice('')
    }, 3000)
  }, [])

  const onDocumentChange = useCallback(async (id: string, revealSummary = false, message = '') => {
    const version = documentVersionRef.current
    const nextPersistence = new DraftPersistenceSession({
      documentId: id, onStatusChange: setPersistenceStatus,
      onRemoteChange: (draft, changes) => remoteChangeRef.current(draft, changes),
    })
    const [draft, storedAssets] = await Promise.all([
      nextPersistence.initialize(),
      listAssets().catch(() => []),
    ])
    if (version !== documentVersionRef.current) throw new DocumentActionError(t('Your document changed while switching. Your edits are kept; try again.'))

    // Commit the session and its content together; the workspace stays mounted while reading.
    setPersistence(nextPersistence)
    persistenceRef.current = nextPersistence
    changeMarkdown(draft.content, true)
    changeMode(normalizeDocumentMode(draft.metadata.mode))
    const summary = readImportSummary(draft.metadata.importSummary)
    setImportSummary(summary)
    setImportSummaryOpen(revealSummary && Boolean(summary?.warnings.length))
    setDocumentName(typeof draft.metadata.name === 'string' ? draft.metadata.name : null)
    setAssets(storedAssets)
    if (isThemeName(draft.metadata.theme)) setTheme(draft.metadata.theme)
    setLinkedFile(getLinkedFile(id))
    setStorageReady(true)
    setActiveLine(1)
    writingPaneRef.current = null
    setMobileOutlineOpen(false)
    setStatsOpen(false)
    setRevisionsOpen(false)
    setExportPreviewOpen(false)
    setFileError('')
    setFileSaveFailed(false)
    showNotice(message)
    onDocumentSelect(id)
  }, [changeMarkdown, changeMode, getLinkedFile, onDocumentSelect, showNotice, t])

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
  }, [])

  const saveAndUpdate = async () => {
    if (!hydrated || updateBusy || fileBusyRef.current || assetBusy || clientExporting) return
    setUpdateBusy(true)
    setUpdateError('')
    try {
      await readCurrentSource()
      const version = documentVersionRef.current
      const current = currentDocumentRef.current
      // Include edits whose React persistence effect has not run yet.
      persistence.update(current.markdown, { theme: current.theme, mode: current.mode, importSummary: current.importSummary, name: current.name })
      const saved = await persistence.flush()
      const latest = currentDocumentRef.current
      if (version !== documentVersionRef.current || saved.content !== latest.markdown
        || saved.metadata.mode !== latest.mode || saved.metadata.theme !== latest.theme
        || fileBusyRef.current) {
        setUpdateError(t('Your document changed while saving. Save again to update.'))
        return
      }
      window.location.reload()
    } catch {
      setUpdateError(t('Your draft could not be saved. Download a backup before reloading, or try saving again.'))
    } finally {
      setUpdateBusy(false)
    }
  }

  const refreshAssets = useCallback(async () => {
    const storedAssets = await listAssets()
    setAssets(storedAssets)
    setAssetVersion((version) => version + 1)
    return storedAssets
  }, [])

  const insertAssets = useCallback((importedAssets: readonly StoredAsset[]) => {
    if (!importedAssets.length) return
    const source = importedAssets.map(assetMarkdown).join('\n\n')
    if (visualEditing && (!showVisualSource || writingPaneRef.current === 'preview')) {
      previewRef.current?.insertMarkdown(source)
      setMobileView('preview')
    } else {
      editorRef.current?.insertBlock(source)
      setMobileView('editor')
    }
  }, [showVisualSource, visualEditing])

  const handleAssetFiles = useCallback(async (files: readonly File[], insert = mode !== 'html') => {
    if (!files.length || assetBusy || wordImportBusyRef.current) return
    setAssetBusy(true)
    try {
      const importedAssets = await importLocalAssets(files)
      await refreshAssets()
      if (insert) insertAssets(importedAssets)
      void requestPersistentStorage()
      showNotice(t('{count} local assets imported', { count: importedAssets.length }))
    } catch (error) {
      showNotice(error instanceof Error ? error.message : t('Could not import local assets'))
    } finally {
      setAssetBusy(false)
    }
  }, [assetBusy, insertAssets, mode, refreshAssets, showNotice, t])

  const loadFile = useCallback(async (inputFile?: File) => {
    if (!hydrated || fileBusyRef.current || wordImportBusyRef.current || assetBusy) return
    if (!inputFile && !canOpenLocalFile) { fileInputRef.current?.click(); return }
    fileBusyRef.current = true
    setFileBusy('opening')
    try { await readCurrentSource() } catch (error) {
      fileBusyRef.current = false
      setFileBusy(null)
      showNotice(error instanceof Error ? error.message : t('Could not save. Try again.'))
      return
    }
    const openingVersion = documentVersionRef.current
    const canReplaceDocument = () => {
      if (document.querySelector('dialog.source-block-overlay[open], dialog.table-editor-overlay[open], .markdown-link-form, .html-link-form')) {
        window.dispatchEvent(new Event('markword:open-deferred'))
        showNotice(t('The file has not been opened. Apply or cancel this edit, then open the file again.'))
        return false
      }
      if (documentVersionRef.current === openingVersion) return true
      showNotice(t('Your document changed while opening this file. Your edits are kept; open the file again when you are ready.'))
      return false
    }
    const backUpBeforeReplacing = async () => {
      if (!canReplaceDocument()) return false
      const current = currentDocumentRef.current
      persistence.update(current.markdown, { theme: current.theme, mode: current.mode, importSummary: current.importSummary, name: current.name })
      try {
        await persistence.snapshot('pre-open')
      } catch {
        showNotice(t('Could not back up the current document. It has not been replaced. Download a backup and try again.'))
        return false
      }
      return canReplaceDocument()
    }
    const openDocument = async (content: string, nextMode: DocumentMode, summary: ImportSummary | null, linked: LinkedFile | null, message: string, fileName: string, metadata: DraftMetadata = {}) => {
      if (!await backUpBeforeReplacing()) return
      const draft = await createWorkspaceDocument(content, {
        theme: currentDocumentRef.current.theme,
        name: nextMode !== 'html' && documentHeadingTitle(content, nextMode) ? null : fileName.replace(/\.[^.]+$/, '').slice(0, 120) || null,
        importSummary: summary ? JSON.stringify(summary) : null,
        ...metadata, mode: nextMode,
      })
      if (!canReplaceDocument()) return
      onLinkedFileChange(draft.id, linked)
      await onDocumentChange(draft.id, Boolean(summary?.warnings.length), message)
    }
    try {
      const picked = inputFile ? null : await pickLocalFile(t('Documents and projects'))
      const file = inputFile ?? picked?.file
      if (!file) return
      if (/\.zip$/i.test(file.name)) {
        if (assetBusy) return
        setAssetBusy(true)
        try {
          if (!await backUpBeforeReplacing()) return
          const entries = await readProjectArchiveEntries(file)
          if (!canReplaceDocument()) return
          const workspace = await importWorkspaceArchive(file, entries)
          if (workspace) {
            await refreshAssets()
            if (canReplaceDocument()) await onDocumentChange(workspace.documents[0].id, false,
              t('{count} documents imported', { count: workspace.documents.length }))
            return
          }
          const project = await importProjectArchive(file, entries)
          await refreshAssets()
          await openDocument(project.markdown, project.mode, project.importSummary ?? null, null,
            project.importSummary?.warnings.length ? '' : t('Opened project {file}', { file: file.name }), project.documentName, project.metadata)
        } catch (error) {
          showNotice(error instanceof Error ? error.message : t('Could not open project archive'))
        } finally {
          setAssetBusy(false)
        }
        return
      }
      if (/\.doc$/i.test(file.name)) {
        showNotice(t('Save this Word file as .docx, then try again.'))
        return
      }
      if (!/\.(md|markdown|txt|mmd|mermaid|docx|html|htm)$/i.test(file.name)) {
        showNotice(t('Please choose a Markdown, text, Mermaid, Word (.docx), HTML, or project ZIP file'))
        return
      }
      if (file.size > MAX_LOCAL_FILE_BYTES) {
        showNotice(t('This file is larger than 15 MiB. Please choose a smaller file.'))
        return
      }
      if (/\.html?$/i.test(file.name)) {
        setAssetBusy(true)
        try {
          const content = await file.text()
          const html = new DOMParser().parseFromString(content, 'text/html')
          if (!html.querySelector('script#markword-source[type="application/json"]')) {
            const { importRemoteHtmlAssets } = await import('./remoteHtmlAssets')
            const imported = await importRemoteHtmlAssets(content)
            if (imported.assets.length) await refreshAssets()
            const summary: ImportSummary | null = imported.assets.length || imported.warnings.length
              ? { fileName: file.name, restoredSource: false, preservedHtml: true, warnings: imported.warnings } : null
            await openDocument(imported.source, 'html', summary,
              picked && canSaveLocalFile ? { handle: picked.handle, content, byteLength: file.size, mode: 'html' } : null,
              imported.warnings.length ? '' : t('Opened {file}', { file: file.name }), file.name)
            return
          }
          showNotice(t('Converting HTML…'))
          const { importHtmlDocument } = await import('./htmlImport')
          const converted = await importHtmlDocument(file)
          await refreshAssets()
          const message = converted.warnings.length ? '' : t(converted.restoredSource
            ? 'Restored editable content from {file}'
            : 'Converted {file} to Markdown', { file: file.name })
          await openDocument(converted.markdown, converted.mode, { fileName: file.name, restoredSource: converted.restoredSource, warnings: converted.warnings }, null, message, file.name)
        } catch {
          showNotice(t('Could not import this HTML file. It may be empty, damaged, or missing embedded attachments. Your current document is unchanged.'))
        } finally {
          setAssetBusy(false)
        }
        return
      }
      if (/\.docx$/i.test(file.name)) {
        if (assetBusy) return
        wordImportBusyRef.current = true
        setImportingWord(true)
        setNotice('')
        try {
          const { importWordDocument } = await import('./wordImport')
          const converted = await importWordDocument(file)
          await refreshAssets()
          await openDocument(converted.markdown, 'markdown', { fileName: file.name, restoredSource: false, warnings: converted.warnings }, null,
            converted.warnings.length ? '' : t('Converted {file} to Markdown', { file: file.name }), file.name)
        } catch {
          showNotice(t('Could not convert this Word file. Try saving it as .docx again; your current document is unchanged.'))
        } finally {
          wordImportBusyRef.current = false
          setImportingWord(false)
        }
        return
      }
      try {
        const content = await file.text()
        const nextMode = /\.(mmd|mermaid)$/i.test(file.name) ? 'mermaid' : /\.txt$/i.test(file.name) ? 'text' : 'markdown'
        await openDocument(content, nextMode, null, picked && canSaveLocalFile ? { handle: picked.handle, content, byteLength: file.size, mode: nextMode } : null,
          t('Opened {file}', { file: file.name }), file.name)
      } catch {
        showNotice(t('Could not read this file. Please try again.'))
      }
    } catch {
      showNotice(t('Could not open the file picker. Try dragging the file into the editor.'))
    } finally {
      fileBusyRef.current = false
      setFileBusy(null)
    }
  }, [assetBusy, hydrated, onDocumentChange, onLinkedFileChange, persistence, readCurrentSource, refreshAssets, showNotice, t])

  const handleDroppedFiles = useCallback(async (files: readonly File[]) => {
    const documentFile = files.find((file) => /\.(?:md|markdown|txt|mmd|mermaid|docx|doc|html|htm|zip)$/i.test(file.name))
    const assetFiles = files.filter((file) => file !== documentFile)
    if (documentFile) await loadFile(documentFile)
    if (assetFiles.length) await handleAssetFiles(assetFiles, !documentFile && mode !== 'html')
  }, [handleAssetFiles, loadFile, mode])

  const downloadSource = useCallback(async () => {
    try {
    const source = await readCurrentSource()
    downloadBlob(source, `${DOCUMENT_MODES[mode].mime};charset=utf-8`, `${documentTitle(markdown, name)}.${DOCUMENT_MODES[mode].extension}`)
    showNotice(t('{format} downloaded', { format: t(DOCUMENT_MODES[mode].label) }))
    } catch (error) { showNotice(error instanceof Error ? error.message : t('Could not save. Try again.')) }
  }, [markdown, mode, name, readCurrentSource, showNotice, t])

  const saveFile = useCallback(async (saveAs = false) => {
    if (fileBusyRef.current || wordImportBusyRef.current || assetBusy) return
    if (!canSaveLocalFile) {
      if (mode !== 'html') { void downloadSource(); return }
      try {
        const portable = await inlineHtmlAssets(await readCurrentSource(), await listAssets())
        downloadBlob(portable, 'text/html;charset=utf-8', documentTitle(markdown, name) + '.html')
        showNotice(t('Portable HTML downloaded'))
      } catch (error) { showNotice(error instanceof Error ? error.message : t('Could not create portable HTML')) }
      return
    }
    fileBusyRef.current = true
    setFileBusy('saving')
    setFileError('')
    try {
      const source = await readCurrentSource()
      const fileContent = mode === 'html' ? await inlineHtmlAssets(source, await listAssets()) : source
      const saved = await writeLocalFile(fileContent, mode, `${documentTitle(markdown, name)}.${DOCUMENT_MODES[mode].extension}`, linkedFile, saveAs)
      if (saved) {
        setLinkedFile({ ...saved, editorContent: source })
        setFileSaveFailed(false)
        showNotice(t('Saved {file}', { file: saved.handle.name }))
      }
    } catch (error) {
      setFileSaveFailed(true)
      setFileError(t(error instanceof FileChangedError
        ? 'The original file was changed elsewhere. Save a new copy, or reopen the original to review those changes.'
        : 'The file could not be saved. Your document is still here. Try saving a new copy or download a backup.'))
    } finally {
      fileBusyRef.current = false
      setFileBusy(null)
    }
  }, [assetBusy, downloadSource, linkedFile, markdown, mode, name, readCurrentSource, showNotice, t])

  const saveDocument = useCallback(async () => {
    if (IS_STATIC_DEPLOYMENT) { await saveFile(); return }
    if (fileBusyRef.current || wordImportBusyRef.current || assetBusy || clientExporting) return
    fileBusyRef.current = true
    setFileBusy('saving')
    try {
      await readCurrentSource()
      const current = currentDocumentRef.current
      if (!storageReady) {
        const version = documentVersionRef.current
        const draft = await createWorkspaceDocument(current.markdown, { theme: current.theme, mode: current.mode, importSummary: current.importSummary, name: current.name })
        if (version === documentVersionRef.current) await onDocumentChange(draft.id, false, t('Saved locally'))
        else showNotice(t('Copy saved'))
        return
      }
      persistence.update(current.markdown, { theme: current.theme, mode: current.mode, importSummary: current.importSummary, name: current.name })
      try { await persistence.flush() }
      catch (error) {
        if (!(error instanceof DraftConflictError)) throw error
        const latest = currentDocumentRef.current
        const version = documentVersionRef.current
        persistence.update(latest.markdown, { theme: latest.theme, mode: latest.mode, importSummary: latest.importSummary, name: latest.name })
        const copy = await persistence.createCopy({ name: t('Copy of {name}', { name: storedDocumentName({ content: latest.markdown, metadata: { name: latest.name } }) }).slice(0, 120) })
        if (version === documentVersionRef.current) await onDocumentChange(copy.id, false, t('Copy saved'))
        else showNotice(t('Copy saved'))
      }
    } catch {
      showNotice(t('Could not save. Try again.'))
    } finally {
      fileBusyRef.current = false
      setFileBusy(null)
    }
  }, [assetBusy, clientExporting, onDocumentChange, persistence, readCurrentSource, saveFile, showNotice, storageReady, t])

  const downloadHtml = useCallback(async () => {
    if (clientExporting) return
    setClientExporting('html')
    try {
      if (mode === 'html') {
        const source = await readCurrentSource()
        const portable = await inlineHtmlAssets(source, await listAssets())
        downloadBlob(portable, 'text/html;charset=utf-8', documentTitle(markdown, name) + '.html')
        showNotice(t('Portable HTML downloaded'))
        return
      }
      const { renderHtmlSnapshot } = await import('./htmlExport')
      const snapshot = await renderHtmlSnapshot(markdown, mode, theme, previewTypography.mermaidFontSize)
      downloadBlob(portableHtml(markdown, mode, theme, exportStyle, locale, snapshot.html, snapshot.css, documentTitle(markdown, name), exportSettings), 'text/html;charset=utf-8', `${documentTitle(markdown, name)}.html`)
      showNotice(t('Portable HTML downloaded'))
    } catch (error) {
      showNotice(error instanceof Error ? error.message : t('Could not create portable HTML'))
    } finally {
      setClientExporting(null)
    }
  }, [clientExporting, exportSettings, exportStyle, locale, markdown, mode, name, previewTypography.mermaidFontSize, readCurrentSource, showNotice, t, theme])

  const downloadProject = useCallback(async (scope: 'all' | 'document' = 'document') => {
    if (clientExporting) return
    setClientExporting('project')
    try {
      const source = await readCurrentSource()
      const title = documentTitle(source, name)
      const archive = await createProjectArchive(source, title, assets, mode, scope, { ...persistence.currentMetadata, mode, name })
      downloadBlob(archive, 'application/zip', `${title}.markword.zip`)
      const available = new Set(assets.map((asset) => asset.path))
      const missingCount = [...referencedAssets].filter((path) => !available.has(path)).length
      showNotice(scope === 'all' && missingCount
        ? t('ZIP downloaded with {count} missing assets listed in the archive.', { count: missingCount })
        : t('Project ZIP downloaded'))
    } catch (error) {
      showNotice(error instanceof Error ? error.message : t('Could not create project ZIP'))
    } finally {
      setClientExporting(null)
    }
  }, [assets, clientExporting, mode, name, persistence, readCurrentSource, referencedAssets, showNotice, t])

  const downloadWorkspace = useCallback(async () => {
    if (clientExporting) return
    setClientExporting('project')
    try {
      await readCurrentSource()
      const current = currentDocumentRef.current
      persistence.update(current.markdown, { theme: current.theme, mode: current.mode, importSummary: current.importSummary, name: current.name })
      await persistence.flush()
      const [documents, localAssets] = await Promise.all([listWorkspaceDrafts(), listAssets()])
      const archive = await createWorkspaceArchive(documents, localAssets, documentId)
      downloadBlob(archive, 'application/zip', 'Markword-documents.zip')
      showNotice(t('All documents ZIP downloaded'))
    } catch (error) {
      showNotice(error instanceof Error ? t(error.message) : t('Could not create all documents ZIP'))
    } finally {
      setClientExporting(null)
    }
  }, [clientExporting, documentId, persistence, readCurrentSource, showNotice, t])

  const downloadLocalAsset = useCallback((asset: StoredAsset) => {
    downloadBlob(asset.blob, asset.type || 'application/octet-stream', asset.name)
  }, [])

  const removeLocalAsset = useCallback(async (asset: StoredAsset) => {
    setAssetBusy(true)
    let deleted = false
    try {
      const elsewhere = await assetUsedElsewhere(asset.path, documentId)
      const message = elsewhere
        ? t('Another document or saved revision uses this asset. Deleting it affects those copies too. Delete it anyway?')
        : referencedAssets.has(asset.path) ? t('This asset is referenced by the document. Delete it anyway?') : t('Delete this local asset?')
      if (!window.confirm(message)) return
      await deleteAsset(asset.id)
      deleted = true
      await refreshAssets()
      showNotice(t('Local asset deleted'))
    } catch {
      showNotice(t(deleted ? 'The asset was deleted, but the list could not be refreshed. Reopen the asset list to check it.'
        : 'Could not delete local asset. Your documents and the asset are kept. Try again.'))
    } finally {
      setAssetBusy(false)
    }
  }, [documentId, referencedAssets, refreshAssets, showNotice, t])

  const handleEditorScroll = useCallback((line: number, atEnd: boolean) => {
    setActiveLine(line)
    if (syncEnabled) previewRef.current?.scrollToLine(line, atEnd)
  }, [syncEnabled])

  const handlePreviewScroll = useCallback((line: number) => {
    setActiveLine(line)
    if (syncEnabled) editorRef.current?.scrollToLine(line)
  }, [syncEnabled])

  const handlePreviewLayout = useCallback(() => {
    if (syncEnabled) previewRef.current?.scrollToLine(activeLineRef.current)
  }, [syncEnabled])

  const jumpToLine = useCallback((line: number) => {
    setShowMarkdownSource(true)
    setMobileView('editor')
    setMobileOutlineOpen(false)
    setActiveLine(line)
    editorRef.current?.jumpToLine(line)
    if (syncEnabled) previewRef.current?.scrollToLine(line)
  }, [syncEnabled])

  const editPreviewTable = useCallback((line: number) => {
    editorRef.current?.editTable(line)
  }, [])

  const resizePreviewTable = useCallback((line: number, layout: TableLayout, source: string) => {
    return editorRef.current?.resizeTable(line, layout, source) ?? false
  }, [])

  const beginResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!workspaceRef.current || window.matchMedia('(max-width: 900px)').matches) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const editor = workspaceRef.current.querySelector('.pane--editor')
    const preview = workspaceRef.current.querySelector('.pane--preview')
    if (!editor || !preview) return
    const onMove = (moveEvent: PointerEvent) => {
      const left = editor.getBoundingClientRect().left
      const width = editor.getBoundingClientRect().width + preview.getBoundingClientRect().width
      setSplit(Math.min(70, Math.max(30, ((moveEvent.clientX - left) / width) * 100)))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const handleExport = useCallback(async (format: 'pdf' | 'docx') => {
    if (IS_STATIC_DEPLOYMENT || !markdown.trim() || exporting) return
    setExporting(format)
    setNotice('')
    try {
      const source = mode === 'html'
        ? await htmlPreviewRef.current!.captureExport()
        : await readCurrentSource()
      const content = mode === 'html' ? { html: source } : { markdown: documentAsMarkdown(source, mode) }
      await exportDocument(format, content, theme, exportStyle, exportSettings, documentTitle(source, name))
      showNotice(t('{format} download started', { format: format.toUpperCase() }))
    } catch (error) {
      showNotice(error instanceof Error ? error.message : t('Export failed. Please try again.'))
    } finally {
      setExporting(null)
    }
  }, [exportSettings, exportStyle, exporting, markdown, mode, name, readCurrentSource, showNotice, t, theme])

  const createManualSnapshot = useCallback(async () => {
    try {
      await readCurrentSource()
      await persistence.snapshot('manual')
      showNotice(t('Current revision created'))
    } catch (error) {
      showNotice(error instanceof Error ? error.message : t('Could not create revision'))
    }
  }, [persistence, readCurrentSource, showNotice, t])

  const updateShortcuts = useCallback((next: ShortcutMap) => {
    try {
      savePreference('shortcuts', next)
      setShortcuts(next)
      return true
    } catch {
      return false
    }
  }, [])

  const runDocumentAction = useCallback(async (operation: (draft: StoredDraft, select: (id: string) => Promise<void>) => Promise<void>, { copyCurrent = false, allowPending = false }: { copyCurrent?: boolean; allowPending?: boolean } = {}) => {
    if (!storageReady) throw new DocumentActionError(t('Could not save your current document. Download a backup before switching.'))
    if (document.querySelector('.markdown-link-form, .html-link-form')) throw new DocumentActionError(t('Apply or cancel the link edit before changing documents.'))
    if (fileBusyRef.current || wordImportBusyRef.current || assetBusy || clientExporting) {
      throw new DocumentActionError(t('Finish the current operation before switching documents.'))
    }
    fileBusyRef.current = true
    setDocumentBusy(true)
    setFileBusy('opening')
    try {
      await readCurrentSource()
      if (persistence !== persistenceRef.current) throw new DocumentActionError(t('Your document changed while switching. Your edits are kept; try again.'))
      const version = documentVersionRef.current
      const current = currentDocumentRef.current
      persistence.update(current.markdown, { theme: current.theme, mode: current.mode, importSummary: current.importSummary, name: current.name })
      let draft: StoredDraft
      try {
        draft = copyCurrent
          ? await persistence.createCopy({ name: t('Copy of {name}', { name: storedDocumentName({ content: current.markdown, metadata: { name: current.name } }) }).slice(0, 120) })
          : await (allowPending ? persistence.prepareToLeave() : persistence.flush())
      } catch (error) {
        throw new DocumentActionError(t(error instanceof DraftConflictError
          ? 'Another tab saved changes. Save a copy to keep these edits.'
          : error instanceof DOMException && error.name === 'QuotaExceededError'
            ? 'Browser storage is full. Download a backup before switching.'
            : 'Could not save your current document. Download a backup before switching.'))
      }
      const select = (id: string) => {
        if (version !== documentVersionRef.current) throw new DocumentActionError(t('Your document changed while switching. Your edits are kept; try again.'))
        return onDocumentChange(id)
      }
      if (version !== documentVersionRef.current) throw new DocumentActionError(t('Your document changed while switching. Your edits are kept; try again.'))
      await operation(draft, select)
    } catch (error) {
      if (error instanceof DocumentActionError) throw error
      throw new DocumentActionError(t(error instanceof DraftConflictError
        ? 'The document changed in another tab. Refresh the list and try again.'
        : 'Could not update the document. Your content is kept. Try again, or download a backup.'))
    } finally {
      fileBusyRef.current = false
      setDocumentBusy(false)
      setFileBusy(null)
    }
  }, [assetBusy, clientExporting, onDocumentChange, persistence, readCurrentSource, storageReady, t])

  const convertMode = async (nextMode: DocumentMode) => {
    const currentMode = currentDocumentRef.current.mode
    if (nextMode === currentMode) return
    try { await readCurrentSource() } catch (error) { showNotice(error instanceof Error ? error.message : t('Could not save. Try again.')); return }
    if (!((currentMode === 'markdown' && nextMode === 'html') || (currentMode === 'html' && nextMode === 'markdown'))) {
      changeMode(nextMode)
      return
    }
    try {
      await runDocumentAction(async (draft, select) => {
        const converted = await convertDocumentFormat(draft.content, currentMode, nextMode, currentDocumentRef.current.theme, previewTypography.mermaidFontSize)
        if (converted.warnings.length) {
          const summary: ImportSummary = { fileName: storedDocumentName(draft) + '.html', restoredSource: false, warnings: converted.warnings }
          const copy = await createWorkspaceDocument(converted.content, {
            ...draft.metadata, mode: nextMode,
            name: t('{name} (Markdown)', { name: storedDocumentName(draft) }).slice(0, 120),
            importSummary: JSON.stringify(summary),
          })
          await select(copy.id)
          changeImportSummary(summary)
          showNotice(t('Created a Markdown copy; the original HTML document is kept.'))
        } else {
          await persistence.snapshot('pre-open')
          persistence.update(converted.content, { ...draft.metadata, mode: nextMode, importSummary: null })
          changeMarkdown(converted.content, true)
          changeMode(nextMode)
          changeImportSummary(null)
        }
      })
      setMobileView('preview')
    } catch (error) { showNotice((error as Error).message) }
  }

  const newDocumentAction = useCallback((copyFrom?: string) => {
    const create = async (draft: StoredDraft) => {
      if (!copyFrom) return createWorkspaceDocument('', { mode: 'markdown', theme: currentDocumentRef.current.theme, name: null })
      if (copyFrom === documentId) return draft // copyCurrent already saved the latest edits as a copy.
      const original = await getCurrentDraft(copyFrom)
      if (!original || original.trashedAt) throw new DocumentActionError(t('Document not found'))
      return createWorkspaceDocument(original.content, { ...original.metadata, name: t('Copy of {name}', { name: storedDocumentName(original) }).slice(0, 120) })
    }
    // Retrying a failed read must reopen the draft already saved by this click.
    let createdId: string | undefined
    return () => runDocumentAction(async (draft, select) => {
      createdId ??= (await create(draft)).id
      await select(createdId)
      if (copyFrom) return
      // The library may be closed or about to unmount on mobile.
      savePreference('document-search', '')
      savePreference('document-filters', {})
      documentPanelRef.current?.resetFilters()
    }, { copyCurrent: !createdId && copyFrom === documentId })
  }, [documentId, runDocumentAction, t])

  const createDocument = useCallback(() => {
    const create = newDocumentAction()
    void create().catch((error: Error) => showNotice(error.message))
  }, [newDocumentAction, showNotice])

  const openPastedHtml = useCallback(async (html: string) => {
    await runDocumentAction(async (_draft, select) => {
      const { importRemoteHtmlAssets } = await import('./remoteHtmlAssets')
      const imported = await importRemoteHtmlAssets(html)
      if (imported.assets.length) await refreshAssets()
      const summary: ImportSummary | null = imported.assets.length || imported.warnings.length
        ? { fileName: (documentHeadingTitle(html, 'html') || 'HTML').slice(0, 250) + '.html', restoredSource: false, preservedHtml: true, warnings: imported.warnings } : null
      await select((await createWorkspaceDocument(imported.source, {
        mode: 'html', theme: currentDocumentRef.current.theme, name: null,
        importSummary: summary ? JSON.stringify(summary) : null,
      })).id)
      setImportSummaryOpen(Boolean(imported.warnings.length))
    })
    setShowHtmlSource(false)
    setMobileView('preview')
  }, [refreshAssets, runDocumentAction])

  const openDocument = async (id: string, query?: string) => {
    if (id !== documentId) await runDocumentAction(async (_draft, select) => {
      const target = await getCurrentDraft(id)
      if (!target || target.trashedAt) throw new DocumentActionError(t('This document is unavailable. Refresh the list and try again.'))
      await select(id)
    }, { allowPending: true })
    if (query) setLibrarySearch({ id, query })
  }

  const renameCurrentDocument = (nextName: string) => runDocumentAction(async (draft) => {
    const trimmed = nextName.trim().slice(0, 120)
    if (!trimmed) throw new DocumentActionError(t('Enter a document name'))
    currentDocumentRef.current.name = trimmed
    setDocumentName(trimmed)
    persistence.update(draft.content, { ...draft.metadata, name: trimmed })
    await persistence.flush()
  })

  const renameDocument = (id: string, nextName: string, version: number) => id === documentId
    ? renameCurrentDocument(nextName)
    : runDocumentAction(async () => { await renameWorkspaceDocument(id, nextName, version) })

  const organizeDocument = (id: string, metadata: DraftMetadata, version: number) => runDocumentAction(async (draft) => {
    if (id !== documentId) { await updateWorkspaceDocumentMetadata(id, metadata, version); return }
    persistence.update(draft.content, { ...draft.metadata, ...metadata })
    await persistence.flush()
  })

  const createFromTemplate = async (template: DocumentTemplate) => {
    try {
      await runDocumentAction(async (_draft, select) => {
        const next = await createWorkspaceDocument(template.content, { mode: template.mode, theme: currentDocumentRef.current.theme, name: null })
        await select(next.id)
      })
      if (template.mode === 'html') setShowHtmlSource(false)
      else setShowMarkdownSource(false)
      setMobileView('preview')
      setTemplatesOpen(false)
    } catch (error) { showNotice((error as Error).message) }
  }

  const openLinkedDocument = (href: string) => {
    const id = documentIdFromUrl(href)
    if (id) void openDocument(id).catch((error: Error) => showNotice(error.message))
  }
  const linkedDocumentRef = useRef(openLinkedDocument)
  linkedDocumentRef.current = openLinkedDocument
  useEffect(() => {
    const follow = (event: MouseEvent) => {
      const anchor = (event.target as Element).closest?.('a[href]')
      const href = anchor?.getAttribute('href')
      if (!href || !documentIdFromUrl(href)) return
      event.preventDefault()
      event.stopPropagation()
      linkedDocumentRef.current(href)
    }
    const navigate = () => linkedDocumentRef.current(window.location.href)
    document.addEventListener('click', follow, true)
    window.addEventListener('popstate', navigate)
    return () => { document.removeEventListener('click', follow, true); window.removeEventListener('popstate', navigate) }
  }, [])

  const trashDocument = (id: string, version: number) => runDocumentAction(async (draft, select) => {
    let nextId: string | undefined
    if (id === documentId) {
      nextId = (await listWorkspaceDrafts()).find((entry) => !entry.trashedAt && entry.id !== id)?.id
      if (!nextId) nextId = (await createWorkspaceDocument('', { mode: 'markdown', theme: currentDocumentRef.current.theme })).id
    }
    await setDocumentTrashed(id, true, id === documentId ? draft.version ?? 0 : version)
    if (nextId) await select(nextId)
  })

  const restoreDocument = (id: string, version: number) => runDocumentAction(async () => {
    await setDocumentTrashed(id, false, version)
  })

  const closeDocuments = useCallback(() => {
    setDocumentsOpen(false)
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[aria-controls="workspace-documents"]')?.focus())
  }, [setDocumentsOpen])

  const enterFocus = useCallback(() => {
    setMobileView(canHideSource && !showVisualSource ? 'preview' : 'editor')
    setFocusMode(true)
    if (canHideSource && !showVisualSource) {
      requestAnimationFrame(() => {
        const frame = document.querySelector<HTMLIFrameElement>('.html-preview-frame')
        const active = frame?.contentDocument?.activeElement as HTMLElement | null
        if (active?.isContentEditable) active.focus({ preventScroll: true })
        else {
          const selection = document.getSelection()
          const node = selection?.anchorNode
          const anchor = node?.nodeType === Node.ELEMENT_NODE ? node as Element : node?.parentElement
          const field = anchor?.closest<HTMLElement>('.markdown-body [contenteditable="true"], .markdown-body [contenteditable="plaintext-only"]')
            ?? document.querySelector<HTMLElement>('.markdown-body [contenteditable="true"], .markdown-body [contenteditable="plaintext-only"]')
          const range = field && selection?.rangeCount && field.contains(selection.anchorNode) && field.contains(selection.focusNode)
            ? selection.getRangeAt(0).cloneRange() : null
          field?.focus({ preventScroll: true })
          if (range) { selection!.removeAllRanges(); selection!.addRange(range) }
        }
      })
    } else requestAnimationFrame(() => editorRef.current?.focus())
  }, [canHideSource, showVisualSource])
  const exitFocus = useCallback(() => {
    setFocusMode(false)
    requestAnimationFrame(() => {
      const trigger = document.querySelector<HTMLButtonElement>('.focus-trigger')
      if (trigger?.getClientRects().length) trigger.focus()
      else document.querySelector<HTMLButtonElement>('.utility-command')?.focus()
    })
  }, [])

  const commandActions = useMemo<CommandAction[]>(() => [
    { id: 'commands', label: t('Open command palette'), run: () => setCommandOpen(true) },
    { id: 'documents', label: t('Documents'), description: t('Find and switch between saved documents'), keywords: 'notes workspace library 文件 工作區', run: () => { setImportSummaryOpen(false); setStatsOpen(false); setDocumentsOpen(true) } },
    { id: 'templates', label: t('Templates'), keywords: 'class notes reading study 模板 課堂 筆記', run: () => setTemplatesOpen(true) },
    { id: 'paste-html', label: t('Paste HTML'), keywords: 'AI clipboard import code 貼上 人工智慧 HTML 程式碼', run: () => setPasteHtmlDraft('') },
    { id: 'new-document', label: t('New document'), keywords: 'create blank 新建 文件', run: createDocument },
    { id: 'open', label: t('Open document or project'), description: t('Open Markdown, text, Mermaid, Word, HTML, or a Markword ZIP'), keywords: 'file upload import word docx html project 匯入 轉換 檔案 專案', run: () => void loadFile() },
    { id: 'assets', label: t('Manage local assets'), description: t('Images, video, audio, and attachments'), keywords: 'asset media image video attachment 圖片 影片 附件', run: () => { previewRef.current?.captureInsertion(); setAssetsOpen(true) } },
    ...(mode !== 'html' ? [{ id: 'insert-asset', label: t('Insert: Local asset'), description: t('Import files from this device'), keywords: '/ asset media image video attachment 圖片 影片 附件', run: () => { previewRef.current?.captureInsertion(); assetInputRef.current?.click() } }] : []),
    { id: 'save-md', label: !IS_STATIC_DEPLOYMENT ? t('Save') : canSaveLocalFile ? t('Save file') : t('Download {format}', { format: t(DOCUMENT_MODES[mode].label) }), keywords: 'file save 儲存', run: () => void saveDocument() },
    ...(canSaveLocalFile ? [{ id: 'save-as', label: t('Save as…'), description: t('Choose a file name and location'), keywords: 'save copy 另存新檔', run: () => void saveFile(true) }] : []),
    { id: 'download-source', label: t('Download source'), description: t('Keep the editable source'), keywords: 'download export 匯出 下載', run: downloadSource },
    { id: 'save-project', label: t('Download project ZIP'), description: t('Document and referenced local assets'), keywords: 'export zip share 匯出 分享', run: () => void downloadProject() },
    { id: 'save-asset-library', label: t('Download document and asset library ZIP'), description: t('Current document and all local assets; revisions not included'), keywords: 'export zip backup library 匯出 備份 資產庫', run: () => void downloadProject('all') },
    { id: 'save-workspace', label: t('All documents ZIP'), description: t('Documents, folders, tags and local assets'), keywords: 'export zip backup all documents 匯出 全部 文件 備份', run: () => void downloadWorkspace() },
    { id: 'save-html', label: t('Download portable HTML'), keywords: 'export self contained 匯出', run: () => void downloadHtml() },
    { id: 'search', label: t('Search document'), run: searchDocument },
    ...(canHideSource ? [{ id: 'live-editing', label: t(showVisualSource ? 'Single-page editing' : 'Split editing'), keywords: 'single split source 單頁 雙欄 原始碼', run: toggleSource }] : []),
    ...(mode !== 'html' ? [{ id: 'insert-heading', label: t('Insert: Heading 2'), description: t('## Heading'), keywords: '/ heading 標題', run: () => runInSource(() => editorRef.current?.insert(`\n${t('## Heading')}\n`, 4)) }] : []),
    ...(mode === 'markdown' ? [{ id: 'insert-table', label: t('Insert: Table'), description: t('Edit cells, rows, and columns'), keywords: '/ table 表格', run: () => editorRef.current?.editTable() }] : []),
    ...(mode !== 'html' ? [{ id: 'insert-code', label: t('Insert: Code block'), description: t('Fenced code block'), keywords: '/ code 程式碼', run: () => runInSource(() => editorRef.current?.insert('\n```text\n\n```\n', 9)) },
    { id: 'insert-mermaid', label: t('Insert: Mermaid diagram'), description: t('Basic flowchart'), keywords: '/ diagram 圖表', run: () => runInSource(() => editorRef.current?.insert(mode === 'mermaid' ? `flowchart TD\n  A[${t('Start')}] --> B[${t('Done')}]\n` : `\n\`\`\`mermaid\ngraph TD\n  A[${t('Start')}] --> B[${t('Done')}]\n\`\`\`\n`)) },
    ] : []),
    { id: 'focus', label: t(focusMode ? 'Exit focus mode' : 'Enter focus mode'), run: focusMode ? exitFocus : enterFocus },
    { id: 'typewriter', label: t(typewriterMode ? 'Disable typewriter mode' : 'Enable typewriter mode'), run: () => setTypewriterMode((enabled) => !enabled) },
    ...(mode !== 'html' ? [{ id: 'sync', label: t(syncEnabled ? 'Disable synchronized scrolling' : 'Enable synchronized scrolling'), run: () => setSyncEnabled((enabled) => !enabled) }] : []),
    { id: 'fold', label: t('Fold all sections'), run: () => runInSource(() => editorRef.current?.foldAll()) },
    { id: 'unfold', label: t('Unfold all sections'), run: () => runInSource(() => editorRef.current?.unfoldAll()) },
    { id: 'snapshot', label: t('Create current revision'), description: t('Save to local revision history'), run: () => void createManualSnapshot() },
    { id: 'revisions', label: t('Open revision history'), description: t('Preview, download, or restore an older revision'), run: () => setRevisionsOpen(true) },
    { id: 'shortcuts', label: t('Show keyboard shortcuts'), run: () => setHelpOpen(true) },
  ].map((action) => ({ ...action, shortcut: formatShortcut(shortcuts[action.id]) })), [canHideSource, createDocument, createManualSnapshot, downloadHtml, downloadSource, downloadProject, downloadWorkspace, enterFocus, exitFocus, focusMode, loadFile, mode, runInSource, saveDocument, saveFile, searchDocument, setDocumentsOpen, shortcuts, showVisualSource, syncEnabled, t, toggleSource, typewriterMode])

  const onWorkspaceKeyDown = useCallback((event: KeyboardEvent) => {
    if (!hydrated) return
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return
    const target = event.target as HTMLElement | null
    if (target?.closest('dialog[open], [role="dialog"]')) return
    if (event.key === 'Escape' && target?.closest('.visual-search')) return
    if (event.key === 'Escape' && document.querySelector('.menu-wrap > button[aria-expanded="true"]')) return
    const shortcut = shortcutFromEvent(event)
    const isTyping = Boolean(target?.closest('input, select, textarea, [contenteditable], .cm-editor'))
    if (shortcut === '?' && isTyping) return
    const action = shortcut && commandActions.find((command) => shortcuts[command.id] === shortcut)
    if (documentBusy) { if (action) event.preventDefault(); return }
    if (action) {
      event.preventDefault()
      event.stopPropagation()
      action.run()
    } else if (shortcut && Object.values(DEFAULT_SHORTCUTS).includes(shortcut)) {
      // Do not let a removed app binding trigger a competing editor or browser command.
      event.preventDefault()
      event.stopPropagation()
    } else if (event.key === 'Escape' && focusMode) {
      exitFocus()
    } else if (event.key === 'Escape') {
      if (documentsOpen && !target?.closest('.document-panel')) closeDocuments()
      setMobileOutlineOpen(false)
      setStatsOpen(false)
      setImportSummaryOpen(false)
    }
  }, [closeDocuments, commandActions, documentBusy, documentsOpen, exitFocus, focusMode, hydrated, shortcuts])
  useEffect(() => {
    window.addEventListener('keydown', onWorkspaceKeyDown, true)
    return () => window.removeEventListener('keydown', onWorkspaceKeyDown, true)
  }, [onWorkspaceKeyDown])

  if (!hydrated) {
    return <main className="app-shell productivity-shell"><div className="app-loading">{t('Loading local draft…')}</div></main>
  }

  return (
    <main className={`app-shell productivity-shell ${focusMode ? 'is-focus-mode' : ''} ${typewriterMode ? 'is-typewriter-mode' : ''} ${toolbarCollapsed ? 'is-toolbar-collapsed' : ''} ${canHideSource && !showVisualSource ? 'is-visual-only' : ''} ${documentsOpen || (mode === 'markdown' && !outlineCollapsed) ? 'has-sidebar' : ''} ${mobileOutlineOpen ? 'has-mobile-outline' : ''}`} data-document-mode={mode} onPasteCapture={(event) => {
      if (mode !== 'markdown' || currentDocumentRef.current.markdown.trim() || !(event.target as Element).closest('.markdown-body')) return
      const text = event.clipboardData.getData('text/plain')
      const html = extractPastedHtml(text)
      if (html === null) return
      event.preventDefault()
      event.stopPropagation()
      void openPastedHtml(html).catch((error: Error) => { setPasteHtmlDraft(text); showNotice(error.message) })
    }}>
      <input ref={fileInputRef} className="visually-hidden-file" type="file" disabled={importingWord} accept=".md,.markdown,.txt,.mmd,.mermaid,.docx,.html,.htm,.zip,text/plain,text/markdown,text/html,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/zip" onChange={(event) => {
        const file = event.target.files?.[0]
        if (file) void loadFile(file)
        event.currentTarget.value = ''
      }} />
      <input ref={assetInputRef} className="visually-hidden-file" type="file" multiple onChange={(event) => {
        const files = Array.from(event.target.files ?? [])
        if (files.length) void handleAssetFiles(files)
        event.currentTarget.value = ''
      }} />
      <ActivityRail mode={mode} documentsOpen={documentsOpen} outlineOpen={!documentsOpen && !outlineCollapsed} mobileOutlineOpen={mobileOutlineOpen}
        busy={documentBusy || Boolean(fileBusy) || assetBusy || Boolean(clientExporting)} assetsCount={assets.length}
        onCreate={createDocument}
        onDocuments={() => { setImportSummaryOpen(false); setStatsOpen(false); setDocumentsOpen(!documentsOpen); setMobileOutlineOpen(false) }}
        onOutline={() => {
          setDocumentsOpen(false)
          if (window.matchMedia('(max-width: 900px)').matches) setMobileOutlineOpen((open) => !open)
          else setOutlineCollapsed(documentsOpen ? false : !outlineCollapsed)
        }}
        onAssets={() => { previewRef.current?.captureInsertion(); setAssetsOpen(true) }} onRevisions={() => setRevisionsOpen(true)}
        onLanguage={() => setLocale(locale === 'en' ? 'zh-TW' : 'en')} onHelp={() => setHelpOpen(true)} />
      <div className="workspace-sidebar">
        {mode === 'markdown' && mobileOutlineOpen ? <button className="outline-scrim" type="button" aria-label={t('Collapse document outline')} onClick={() => setMobileOutlineOpen(false)} /> : null}
        {documentsOpen ? <DocumentPanel ref={documentPanelRef} currentId={documentId} busy={Boolean(fileBusy) || assetBusy || Boolean(clientExporting)} onClose={closeDocuments}
          newDocumentAction={newDocumentAction} onOpen={openDocument} onRename={renameDocument} onOrganize={organizeDocument} onTrash={trashDocument} onRestore={restoreDocument}
          hasConflict={persistenceStatus === 'conflict'} /> : null}
        {mode === 'markdown' && !documentsOpen ? <OutlinePanel mobileOpen={mobileOutlineOpen} onMobileClose={() => setMobileOutlineOpen(false)} headings={headings} collapsed={outlineCollapsed} activeLine={activeLine} onCollapsedChange={setOutlineCollapsed} onJump={(line) => {
          if (visualEditing && !showVisualSource) {
            setMobileOutlineOpen(false)
            setMobileView('preview')
            setActiveLine(line)
            previewRef.current?.scrollToLine(line)
          } else jumpToLine(line)
        }} /> : null}
      </div>
      <header className="app-header">
        <button className="document-heading" type="button" aria-label={t('Rename {name}', { name: title })} aria-haspopup="dialog" disabled={documentBusy || Boolean(fileBusy) || assetBusy || Boolean(clientExporting)} onClick={() => setRenamingDocument(true)}><FileText size={18} aria-hidden="true" /><span title={title}>{title}</span><span className="document-extension">.{DOCUMENT_MODES[mode].extension}</span></button>
        <nav className="header-actions" aria-label={t('Document tools')} inert={documentBusy}>
          <button className="toolbar-button utility-command" type="button" onClick={() => setCommandOpen(true)} aria-label={t('Command palette')} title={t('Command palette')}><Search size={17} aria-hidden="true" />{shortcuts.commands && <kbd>{formatShortcut(shortcuts.commands)}</kbd>}</button>
          <button className={`toolbar-button focus-trigger ${focusMode ? 'is-active' : ''}`} type="button" onClick={focusMode ? exitFocus : enterFocus} aria-pressed={focusMode} aria-label={t('Toggle focus mode')} title={t('Toggle focus mode')}><Maximize2 size={17} aria-hidden="true" /></button>
          <span className="header-divider" aria-hidden="true" />
          <button className="toolbar-button paste-html-trigger" type="button" disabled={Boolean(fileBusy) || importingWord} onClick={() => setPasteHtmlDraft('')} aria-label={t('Paste HTML')} title={t('Paste HTML')}><ClipboardPaste size={17} aria-hidden="true" /><span>{t('Paste HTML')}</span></button>
          <button className="toolbar-button open-trigger" type="button" disabled={Boolean(fileBusy) || importingWord} onClick={() => void loadFile()} aria-label={t(importingWord ? 'Converting Word…' : 'Open document or project')} title={t('Open document or project')}><FolderOpen size={17} aria-hidden="true" /><span>{t(importingWord ? 'Converting Word…' : 'Open')}</span></button>
          <button className="toolbar-button save-trigger" type="button" disabled={Boolean(fileBusy) || assetBusy} onClick={() => void saveDocument()} aria-label={t(!IS_STATIC_DEPLOYMENT ? 'Save' : canSaveLocalFile ? 'Save file' : 'Download source')} title={t(!IS_STATIC_DEPLOYMENT ? 'Save' : canSaveLocalFile ? 'Save file' : 'Download source')}><Save size={17} aria-hidden="true" /><span>{t(fileBusy === 'saving' ? 'Saving…' : !IS_STATIC_DEPLOYMENT || canSaveLocalFile ? 'Save' : 'Download')}</span></button>
          <button className="toolbar-button workspace-toolbar-toggle" type="button" aria-label={t(toolbarCollapsed ? 'Show toolbar' : 'Hide toolbar')} title={t(toolbarCollapsed ? 'Show toolbar' : 'Hide toolbar')} aria-controls="workspace-tools" aria-expanded={!toolbarCollapsed} onClick={() => setToolbarCollapsed((collapsed) => !collapsed)}>{toolbarCollapsed ? <PanelTopOpen size={17} aria-hidden="true" /> : <PanelTopClose size={17} aria-hidden="true" />}</button>
          <ExportMenu mode={mode} disabled={!markdown.trim()} exporting={exporting} clientExporting={clientExporting} exportStyle={exportStyle} onStyleChange={setExportStyle} onPreview={() => setExportPreviewOpen(true)} hasAssets={referencedAssets.size > 0} onSource={downloadSource} onSaveAs={canSaveLocalFile ? () => void saveFile(true) : undefined} onProject={(scope) => void downloadProject(scope)} onWorkspace={() => void downloadWorkspace()} onHtml={() => void downloadHtml()} onExport={(format) => void handleExport(format)} />
        </nav>
      </header>

      <nav id="workspace-tools" className="workspace-toolbar" aria-label={t('Workspace tools')}>
        <select className="document-mode" aria-label={t('Document mode')} value={mode} disabled={documentBusy} onChange={(event) => void convertMode(normalizeDocumentMode(event.target.value))}>
          {(Object.keys(DOCUMENT_MODES) as DocumentMode[]).map((value) => <option key={value} value={value}>{t(DOCUMENT_MODES[value].label)}</option>)}
        </select>
        <div className="mobile-view-tabs" role="tablist" aria-label={t(canHideSource ? 'Source and writing' : 'Editor and preview')} onKeyDown={(event) => {
          if (documentBusy || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const next = event.key === 'Home' ? 'editor' : event.key === 'End' ? 'preview' : mobileView === 'editor' ? 'preview' : 'editor'
          setMobileView(next)
          document.getElementById(`mobile-tab-${next}`)?.focus()
        }}>
          <button type="button" disabled={documentBusy} role="tab" id="mobile-tab-editor" aria-controls="workspace-editor" tabIndex={mobileView === 'editor' ? 0 : -1} aria-selected={mobileView === 'editor'} className={mobileView === 'editor' ? 'is-active' : ''} onClick={() => setMobileView('editor')}><FileText size={15} />{t(canHideSource ? 'Source' : 'Editor')}</button>
          <button type="button" disabled={documentBusy} role="tab" id="mobile-tab-preview" aria-controls="workspace-preview" tabIndex={mobileView === 'preview' ? 0 : -1} aria-selected={mobileView === 'preview'} className={mobileView === 'preview' ? 'is-active' : ''} onClick={() => setMobileView('preview')}><Eye size={15} />{t(canHideSource ? 'Write' : 'Preview')}</button>
        </div>
        <div className="mobile-tool-menu">
          <ToolbarMenu label={t('More tools')} trigger={<Ellipsis size={19} aria-hidden="true" />}>
            {(close) => <div className="mobile-tool-panel" role="dialog" aria-label={t('More tools')}>
              <button type="button" onClick={() => { close(); commandActions.find(action => action.id === 'search')?.run() }}><Search size={17} />{t('Search document')}</button>
              {visualEditing && <button type="button" onClick={() => { close(); previewRef.current?.addBlock() }}><Plus size={17} />{t('Add content')}</button>}
              <button type="button" onClick={() => { close(); setPasteHtmlDraft('') }}><ClipboardPaste size={17} />{t('Paste HTML')}</button>
              <button type="button" onClick={() => { close(); setTemplatesOpen(true) }}><LayoutTemplate size={17} />{t('Templates')}</button>
              <button type="button" onClick={() => { close(); editorRef.current?.undo() }}><Undo2 size={17} />{t('Undo')}</button>
              <button type="button" onClick={() => { close(); editorRef.current?.redo() }}><Redo2 size={17} />{t('Redo')}</button>
              <button type="button" onClick={() => { close(); enterFocus() }}><Maximize2 size={17} />{t('Toggle focus mode')}</button>
              {mode !== 'html' && <PreviewSettings theme={theme} onThemeChange={setTheme} markdownSize={previewTypography.markdownFontSize} mermaidSize={previewTypography.mermaidFontSize} onMarkdownSizeChange={setMarkdownFontSize} onMermaidSizeChange={setMermaidFontSize} onReset={resetPreviewFontSizes} />}
            </div>}
          </ToolbarMenu>
        </div>
        {canHideSource ? <div className="view-mode-switch" role="group" aria-label={t('Editor layout')}>
          <button className={`view-mode-trigger ${!showVisualSource ? 'is-active' : ''}`} type="button" disabled={documentBusy} onClick={() => { if (showVisualSource) toggleSource() }} aria-pressed={!showVisualSource} aria-label={t('Write')} title={t('Single-page editing')}><FileText size={15} aria-hidden="true" /><span>{t('Write')}</span></button>
          <button className={`view-mode-trigger ${showVisualSource ? 'is-active' : ''}`} type="button" disabled={documentBusy} onClick={() => { if (!showVisualSource) toggleSource() }} aria-pressed={showVisualSource} aria-label={t('Split')} title={t('Split editing')}><PanelsTopLeft size={15} aria-hidden="true" /><span>{t('Split')}</span></button>
        </div> : <span className="toolbar-spacer" />}
        <button type="button" className="toolbar-button templates-trigger" aria-label={t('Templates')} title={t('Templates')} onClick={() => setTemplatesOpen(true)}><LayoutTemplate size={17} aria-hidden="true" /><span>{t('Templates')}</span></button>
        <div className="preview-tools" inert={documentBusy}>
            {visualEditing ? <button className="toolbar-button" type="button" aria-label={t('Add content')} title={t('Add content')} onClick={() => previewRef.current?.addBlock(writingPaneRef.current === 'source' ? editorRef.current?.cursorPosition() : undefined)}><Plus size={17} aria-hidden="true" /></button> : null}
            {visualEditing ? <div className="markdown-edit-controls">
              <ToolbarMenu label={t('Preview editing tools')} trigger={<Ellipsis size={17} aria-hidden="true" />}>
                {(close) => <div className="markdown-edit-menu" role="dialog" aria-label={t('Preview editing tools')}>
                  <button type="button" className="toolbar-button" onClick={() => { editorRef.current?.undo(); close() }}><Undo2 size={17} aria-hidden="true" />{t('Undo')}</button>
                  <button type="button" className="toolbar-button" onClick={() => { editorRef.current?.redo(); close() }}><Redo2 size={17} aria-hidden="true" />{t('Redo')}</button>
                  <div className="markdown-edit-help"><p>{t('Enter creates a paragraph or list item. Press / on an empty line to add a block.')}</p><p>{t('Click code to edit. Enter adds a line; Esc finishes editing.')}</p><p>{t('Edit tables with “Edit table”. Use “Edit source” for formulas and media.')}</p></div>
                </div>}
              </ToolbarMenu>
            </div> : null}
            {mode === 'html' ? <>
              <button type="button" className="toolbar-button" aria-label={t('Undo')} title={t('Undo')} onClick={() => editorRef.current?.undo()}><Undo2 size={17} aria-hidden="true" /></button>
              <button type="button" className="toolbar-button" aria-label={t('Redo')} title={t('Redo')} onClick={() => editorRef.current?.redo()}><Redo2 size={17} aria-hidden="true" /></button>
            </> : <>
            <PreviewSettings theme={theme} onThemeChange={setTheme} markdownSize={previewTypography.markdownFontSize} mermaidSize={previewTypography.mermaidFontSize} onMarkdownSizeChange={setMarkdownFontSize} onMermaidSizeChange={setMermaidFontSize} onReset={resetPreviewFontSizes} />
            <button className={`toolbar-button sync-toggle ${syncEnabled ? 'is-active' : ''}`} type="button" aria-label={t('Toggle synchronized scrolling')} title={t(syncEnabled ? 'Disable synchronized scrolling' : 'Enable synchronized scrolling')} aria-pressed={syncEnabled} onClick={() => setSyncEnabled((enabled) => !enabled)}>{syncEnabled ? <Link2 size={17} aria-hidden="true" /> : <Unlink2 size={17} aria-hidden="true" />}</button>
            </>}
          </div>
      </nav>

      <section
        className={`workspace productivity-workspace ${mobileOutlineOpen ? 'has-mobile-outline' : ''} mobile-view-${mobileView} ${dragActive ? 'is-drag-active' : ''}`}
        ref={workspaceRef}
        onDragEnter={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragActive(true) } }}
        onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' } }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false) }}
        onDrop={(event) => {
          event.preventDefault()
          setDragActive(false)
          const files = Array.from(event.dataTransfer.files)
          if (files.length) void handleDroppedFiles(files)
        }}
      >
        <section id="workspace-editor" role="tabpanel" aria-labelledby="mobile-tab-editor" aria-label={t('Editor')} className="pane pane--editor" style={{ flex: `${split} 1 0` }} inert={documentBusy} onFocusCapture={(event) => {
          if ((event.target as Element).closest('.cm-editor')) writingPaneRef.current = 'source'
        }}>
          <header className="pane-header">
            <div className="pane-title">
              <FileText size={16} aria-hidden="true" />{t('Editor')}

            </div>
            <div className="editor-pane-actions">
              <div className="pane-tools">
                {mode === 'markdown' ? <button type="button" className="table-tool" onClick={() => editorRef.current?.editTable()} title={t('Insert or edit table')} aria-label={t('Insert or edit table')}><Table2 size={17} aria-hidden="true" /><span>{t('Table')}</span></button> : null}
                <button type="button" onClick={() => editorRef.current?.search()} title={t('Search document')} aria-label={t('Search document')}><Search size={17} aria-hidden="true" /></button>
                <button type="button" className={typewriterMode ? 'is-active' : ''} aria-pressed={typewriterMode} onClick={() => setTypewriterMode((enabled) => !enabled)} title={t('Typewriter mode')} aria-label={t('Typewriter mode')}><AlignCenter size={17} aria-hidden="true" /></button>
              </div>
            </div>
          </header>
          <EditorPane key={documentId} ref={editorRef} documentId={documentId} mode={mode} value={markdown} onChange={changeMarkdown} onScrollLine={handleEditorScroll} typewriter={typewriterMode} onSlashCommand={() => setCommandOpen(true)} onPasteFiles={mode === 'html' ? undefined : (files) => void handleAssetFiles(files)} />
        </section>

        <button className="splitter" type="button" onPointerDown={beginResize} onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return
          event.preventDefault()
          setSplit((value) => event.key === 'Home' ? 50 : Math.min(70, Math.max(30, value + (event.key === 'ArrowRight' ? 5 : -5))))
        }} aria-label={t('Resize editor and preview')} title={t('Drag or use arrow keys to resize')}><ArrowLeftRight size={14} aria-hidden="true" /></button>

        <section id="workspace-preview" role="tabpanel" aria-labelledby="mobile-tab-preview" aria-label={t('Preview')} className="pane pane--preview" style={{ flex: `${100 - split} 1 0` }} inert={documentBusy} onFocusCapture={(event) => {
          if ((event.target as Element).closest('.markdown-body, .markdown-block-controls, .html-preview-pane, .html-preview-frame')) writingPaneRef.current = 'preview'
        }}>
          <header className="pane-header preview-header"><div className="pane-title"><Eye size={16} aria-hidden="true" />{t('Preview')}</div></header>
          {mode === 'html' ? <HtmlPreview key={documentId} ref={htmlPreviewRef} value={markdown} onShortcut={onWorkspaceKeyDown} shortcuts={shortcuts} searchShortcut={shortcuts.search} onTemplates={() => setTemplatesOpen(true)} onFollowLink={openLinkedDocument} onEscape={() => setFocusMode(false)} onChange={changeVisualHtml} onSave={() => void saveDocument()} onOpenFile={(file) => void loadFile(file)} onUndo={() => editorRef.current?.undo()} onRedo={() => editorRef.current?.redo()} /> : <PreviewPane key={documentId} ref={previewRef} mode={mode} markdown={visualEditing ? markdown : deferredMarkdown} theme={theme} markdownFontSize={previewTypography.markdownFontSize} mermaidFontSize={previewTypography.mermaidFontSize} assetVersion={assetVersion} onScrollLine={handlePreviewScroll} onLayout={handlePreviewLayout} onSourceLine={jumpToLine} onEditTable={editPreviewTable} onResizeTable={resizePreviewTable} editing={visualEditing} onVisualChange={changeVisualMarkdown} onUndo={() => editorRef.current?.undo()} onRedo={() => editorRef.current?.redo()} />}
        </section>

        {dragActive ? <div className="drop-target" aria-hidden="true"><Paperclip size={34} /><strong>{t('Drop to open or insert files')}</strong><span>{t('Markdown, text, Mermaid, Word (.docx), HTML, project ZIP, and media')}</span></div> : null}
        {statsOpen ? <StatsPopover stats={stats} available={available} staticDeployment={IS_STATIC_DEPLOYMENT} onClose={() => setStatsOpen(false)} onClear={() => { if (window.confirm(t('Clear this document? Download a copy first if you want to keep it.'))) { changeMarkdown(''); changeImportSummary(null) } }} /> : null}
        {importSummaryOpen && importSummary ? <ImportSummaryPanel summary={importSummary} onClose={() => setImportSummaryOpen(false)} /> : null}
      </section>

      <footer className="status-bar">
        <button className={`status-action ${statsOpen ? 'is-active' : ''}`} type="button" aria-label={t('Word count')} aria-expanded={statsOpen} onClick={() => { setImportSummaryOpen(false); setStatsOpen((open) => !open) }}><BarChart3 size={15} aria-hidden="true" />{t('Characters {count}', { count: stats.chars_no_spaces.toLocaleString(locale) })}</button>
        {importSummary ? <button className={`status-action import-summary-trigger ${importSummaryOpen ? 'is-active' : ''}`} type="button" aria-label={t('Import summary')} aria-controls="import-summary" aria-expanded={importSummaryOpen} onClick={() => { setStatsOpen(false); setImportSummaryOpen((open) => !open) }}><FileText size={15} aria-hidden="true" /><span>{t('Import summary')}</span>{importSummary.warnings.length ? <small>{importSummary.warnings.length}</small> : null}</button> : null}
        <span className="status-lines">{t('Lines {count}', { count: stats.line_count.toLocaleString(locale) })}</span>
        <div className="save-status-group">
          {linkedFile ? <span className={`file-save-status ${fileDirty ? 'status-warn' : 'status-ok'}`} role="status" title={`${linkedFile.handle.name} · ${fileSaveLabel}`}><Save size={14} aria-hidden="true" /><span className="file-save-status__name">{linkedFile.handle.name}</span><span>{fileSaveLabel}</span></span> : null}
          <span className={`save-status ${saveWarning ? 'status-warn' : saveStatus === 'saved' ? 'status-ok' : ''}`} role="status" title={saveLabel}>{saveStatus === 'saved' ? <CheckCircle2 size={14} aria-hidden="true" /> : saveWarning ? <AlertCircle size={14} aria-hidden="true" /> : <Circle size={12} aria-hidden="true" />}<span>{saveLabel}</span></span>
        </div>
        {mode !== 'html' && <span className="status-line">{t('Line {line} / {total}', { line: Math.round(activeLine), total: totalLines })}</span>}

      </footer>
      {focusMode ? <button className="focus-exit" type="button" onClick={exitFocus}>{t('Esc to exit focus')}</button> : null}
      <CommandPalette open={commandOpen} actions={commandActions.filter((action) => action.id !== 'commands')} onClose={() => setCommandOpen(false)} />
      {renamingDocument && <RenameDocumentDialog initialName={title} onRename={renameCurrentDocument} onClose={() => setRenamingDocument(false)} />}
      {pasteHtmlDraft !== null && <PasteHtmlDialog initialValue={pasteHtmlDraft} onOpen={openPastedHtml} onClose={() => setPasteHtmlDraft(null)} />}
      {templatesOpen && <TemplatePicker onChoose={template => void createFromTemplate(template)} onClose={() => setTemplatesOpen(false)} />}
      {helpOpen && <ShortcutHelp open onClose={() => setHelpOpen(false)} actions={commandActions} shortcuts={shortcuts} onChange={updateShortcuts} onReset={() => updateShortcuts({ ...DEFAULT_SHORTCUTS })} />}
      {exportPreviewOpen ? <ExportPreview markdown={markdown} mode={mode} captureHtml={() => htmlPreviewRef.current!.captureExport()} theme={theme} title={documentTitle(markdown, name)} style={exportStyle} onStyleChange={setExportStyle} settings={exportSettings} onSettingsChange={setExportSettings} mermaidFontSize={previewTypography.mermaidFontSize} onClose={() => setExportPreviewOpen(false)} /> : null}
      <AssetPanel
        open={assetsOpen}
        assets={assets}
        busy={assetBusy || importingWord || Boolean(clientExporting)}
        onAdd={() => { previewRef.current?.captureInsertion(); assetInputRef.current?.click() }}
        onClose={() => setAssetsOpen(false)}
        onDelete={(asset) => void removeLocalAsset(asset)}
        onDownload={downloadLocalAsset}
        onExportProject={() => void downloadProject('all')}
        onInsert={mode === 'html' ? undefined : (asset) => { insertAssets([asset]); setAssetsOpen(false) }}
      />
      {revisionsOpen ? (
        <Modal onClose={() => setRevisionsOpen(false)} label={t('Revision history')} className="revision-overlay">
          <RevisionPanel
            currentContent={markdown}
            currentMetadata={{ theme, mode, importSummary: importSummaryData, name }}
            persistence={persistence}
            onClose={() => setRevisionsOpen(false)}
            onRestore={(content, metadata) => {
              changeMarkdown(content, true)
              changeMode(normalizeDocumentMode(metadata.mode))
              setDocumentName(typeof metadata.name === 'string' ? metadata.name : null)
              changeImportSummary(readImportSummary(metadata.importSummary))
              const restoredTheme = metadata.theme
              if (isThemeName(restoredTheme)) setTheme(restoredTheme)
            }}
          />
        </Modal>
      ) : null}
      {fileError ? <Modal label={t('File not saved')} onClose={() => setFileError('')} className="file-error-overlay">
        <section className="file-error-panel">
          <h2>{t('File not saved')}</h2>
          <p role="alert">{fileError}</p>
          <div>
            <button type="button" onClick={() => setFileError('')}>{t('Close')}</button>
            <button type="button" onClick={() => { downloadSource(); setFileError('') }}>{t('Download source')}</button>
            <button type="button" className="file-error-panel__primary" onClick={() => void saveFile(true)}>{t('Save as…')}</button>
          </div>
        </section>
      </Modal> : null}
      {updateAvailable ? <Modal label={t('Update available')} onClose={() => { if (!updateBusy) setUpdateAvailable(false) }} className="update-overlay">
        <section className="file-error-panel">
          <h2>{t('Update available')}</h2>
          <p>{t('A new version is ready. Save your draft before updating.')}</p>
          {updateError ? <p role="alert">{updateError}</p> : null}
          <div>
            <button type="button" disabled={updateBusy} onClick={() => setUpdateAvailable(false)}>{t('Later')}</button>
            <button type="button" onClick={downloadSource}>{t('Download source')}</button>
            <button type="button" disabled={Boolean(clientExporting) || assetBusy || Boolean(fileBusy)} onClick={() => void downloadProject('all')}>{t('Download document and asset library ZIP')}</button>
            <button type="button" className="file-error-panel__primary" disabled={updateBusy || Boolean(fileBusy) || assetBusy || Boolean(clientExporting)} onClick={() => void saveAndUpdate()}>{t(updateBusy ? 'Saving…' : 'Save and update')}</button>
          </div>
        </section>
      </Modal> : null}
      {notice ? <div className="toast" role="status">{notice}</div> : null}
    </main>
  )
}
