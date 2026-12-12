import { inlineHtmlAssets, referencedHtmlAssetPaths } from '../htmlAssets'
import { listAssets } from '../storage'
import { ArrowDown, ArrowUp, Database, Play, Pencil, FilePlus2, ChevronUp, Copy, GripVertical, ImagePlus, Layers, Link2, ListTree, Plus, Settings2, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { blobToDataUrl, MAX_EXPORT_IMAGE_BYTES } from '../assets'
import { createHtmlEditingDocument, createStaticHtml, getHtmlBlockId, getHtmlBlockLabel, isEditableLink, serializeHtml } from '../htmlEditing'
import { moveHtmlBlock, applyHtmlBlockAction, getHtmlBlockCapabilities, getHtmlBlockImage, getHtmlBlockSettings, replaceHtmlBlockImage, setHtmlBlockLayout, setHtmlBlockStyle, type HtmlBlock, type HtmlBlockAlign, type HtmlBlockWidth, type HtmlLayout } from '../htmlBlocks'
import { useI18n } from '../i18n'
import { hasHtmlScripts, renderHtmlDocument, type HtmlRenderSnapshot } from '../htmlRuntime'
import { HtmlRuntimePreview, type HtmlRuntimePreviewHandle } from './HtmlRuntimePreview'
import { persistHtmlRuntimeState, refreshHtmlRuntimeState } from '../htmlRuntimeState'
import { HtmlDataPanel } from './HtmlDataPanel'
import { Modal } from './Modal'
import { textChanges } from '../textChanges'
import { EMPTY_TEXT_SELECTION, installHtmlRichText, readHtmlRichSelection, remapHtmlRichSelection, restoreHtmlRichSelection, type HtmlRichBookmark } from '../htmlRichText'
import { HtmlTextToolbar } from './HtmlTextToolbar'
import { HtmlTableTools } from './HtmlTableTools'
import { applyTableAction, tableBounds, tableGrid } from '../htmlTables'
import { focusTableCell, installHtmlTableInteraction, paintTableSelection, type TableBookmark, type TableSelection } from '../htmlTableInteraction'
import { installHtmlCanvas, placeHtmlBlock } from '../htmlCanvas'
import { HtmlVisualPanel } from './HtmlVisualPanel'
import { createHtmlVisual, defaultHtmlVisual, readHtmlVisual, type HtmlVisualSpec } from '../htmlVisuals'
import { documentIdFromUrl } from '../documentSearch'
import { VisualSearch } from './VisualSearch'
import { replaceVisualMatches, type VisualMatch } from '../visualSearch'
import { DEFAULT_SHORTCUTS, shortcutFromEvent, type ShortcutMap } from '../shortcuts'
import { prepareHtmlDocumentExport } from '../htmlDocumentExport'

const BLOCK_ATTRIBUTE = 'data-markword-edit-block'
const SELECTED_ATTRIBUTE = 'data-markword-edit-selected'
const DRAG_TYPE = 'application/x-markword-html-block'
const colorHex = (value: string) => '#' + (value.match(/\d+/g)?.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, '0')).join('') || 'ffffff')
type Model = ReturnType<typeof createHtmlEditingDocument>
type InsertKind = 'section' | 'paragraph' | 'heading1' | 'heading2' | 'bullets' | 'numbered' | 'tasks' | 'quote' | 'table' | 'divider' | 'columns' | 'callout' | 'toggle' | 'image-text' | 'chart' | 'timeline' | 'flowchart'
type CommitOptions = { textFocus?: 'start' | 'select'; openSettings?: boolean; richFocus?: HtmlRichBookmark }
type Selection = { id: string; display: string; gap: number; align: string; fontSize: number; color: string; background: string; padding: number }
type FrameFocus = { text: string; from: number; to: number; start?: number; control?: string }

function frameText(document: Document) {
  const fields = Array.from(document.querySelectorAll<HTMLElement>('[data-markword-edit-text]'))
  return { fields, text: fields.map((field) => field.textContent ?? '').join('\n') }
}

function readFrameFocus(frame: HTMLIFrameElement): FrameFocus | null {
  const document = frame.contentDocument
  const active = document?.activeElement as HTMLElement | null
  if (!document || !active || frame.ownerDocument.activeElement !== frame) return null
  if (active.hasAttribute('data-markword-edit-control')) {
    const control = active as HTMLInputElement | HTMLTextAreaElement
    return { text: control.value, from: control.selectionStart ?? 0, to: control.selectionEnd ?? 0, control: active.id ? `#${CSS.escape(active.id)}` : `[data-markword-edit-control="${active.getAttribute('data-markword-edit-control')}"]` }
  }
  const selection = document.getSelection()
  if (!active.isContentEditable || !selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!active.contains(range.startContainer) || !active.contains(range.endContainer)) return null
  const { fields, text } = frameText(document)
  const start = fields.slice(0, fields.indexOf(active)).reduce((length, field) => length + (field.textContent?.length ?? 0) + 1, 0)
  const before = document.createRange()
  before.selectNodeContents(active)
  before.setEnd(range.startContainer, range.startOffset)
  const from = start + before.toString().length
  before.setEnd(range.endContainer, range.endOffset)
  return { text, start, from, to: start + before.toString().length }
}

function restoreFrameFocus(document: Document, bookmark: FrameFocus) {
  if (bookmark.control) {
    const control = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(bookmark.control)
    if (!control) return
    control.focus({ preventScroll: true })
    if (control.selectionStart !== null && control.selectionStart !== undefined) {
      const changes = textChanges(bookmark.text, control.value)
      control.setSelectionRange(changes.mapPos(bookmark.from, 1), changes.mapPos(bookmark.to, 1))
    }
    return
  }
  const { fields, text } = frameText(document)
  const changes = textChanges(bookmark.text, text)
  const start = changes.mapPos(bookmark.start ?? bookmark.from, 1)
  let position = 0
  let focused: HTMLElement | null = null
  for (const field of fields) {
    const end = position + (field.textContent?.length ?? 0)
    if (start <= end) { focused = field; break }
    position = end + 1
  }
  if (!focused) return
  const length = focused.textContent?.length ?? 0
  const from = Math.max(0, Math.min(length, changes.mapPos(bookmark.from, 1) - position))
  const to = Math.max(from, Math.min(length, changes.mapPos(bookmark.to, 1) - position))
  const walker = document.createTreeWalker(focused, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  range.selectNodeContents(focused)
  range.collapse(true)
  position = 0
  let started = false
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const next = position + node.length
    if (!started && from <= next) {
      range.setStart(node, Math.max(0, from - position))
      started = true
    }
    if (started && to <= next) { range.setEnd(node, Math.max(0, to - position)); break }
    position = next
  }
  focused.focus({ preventScroll: true })
  document.getSelection()?.removeAllRanges()
  document.getSelection()?.addRange(range)
}

export type HtmlPreviewHandle = { flush: () => Promise<string>; search: (query?: string) => void; captureExport: () => Promise<string> }

export function HtmlPreview({ value, onChange, onSave, onOpenFile, onUndo, onRedo, onTemplates, onFollowLink, onEscape, onShortcut, shortcuts = DEFAULT_SHORTCUTS, searchShortcut = DEFAULT_SHORTCUTS.search, ref }: { ref?: Ref<HtmlPreviewHandle>; shortcuts?: ShortcutMap; searchShortcut?: string; value: string; onChange: (value: string, target?: Element, previous?: string) => void; onSave: () => void; onOpenFile: (file: File) => void; onUndo: () => void; onRedo: () => void; onTemplates?: () => void; onFollowLink?: (href: string) => void; onEscape?: () => void; onShortcut?: (event: KeyboardEvent) => void }) {
  const { locale, t } = useI18n()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const richTextRef = useRef<ReturnType<typeof installHtmlRichText> | null>(null)
  const [textSelection, setTextSelection] = useState(EMPTY_TEXT_SELECTION)
  const modelRef = useRef<Model | null>(null)
  const modelSourceRef = useRef(value)
  const valueRef = useRef(value)
  valueRef.current = value
  const frameDocumentRef = useRef<Document | null>(null)
  const composingRef = useRef(false)
  const compositionFrameRef = useRef<number | null>(null)
  const [compositionVersion, setCompositionVersion] = useState(0)
  const emittedRef = useRef<string | null>(null)
  const pendingRef = useRef<({ source: string; id: string | null; scrollY: number; focus: string | null } & CommitOptions) | null>(null)
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  const actionsRef = useRef({ onSave, onOpenFile, onUndo, onRedo, onEscape, onFollowLink, onShortcut })
  actionsRef.current = { onSave, onOpenFile, onUndo, onRedo, onEscape, onFollowLink, onShortcut }
  const disposeRef = useRef<(() => void) | undefined>(undefined)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const insertImageRef = useRef(false)
  const imageTargetRef = useRef<{ model: Model; element: HTMLElement | null } | null>(null)
  const draggedRef = useRef<string | null>(null)
  const [blocks, setBlocks] = useState<HtmlBlock[]>([])
  const [selection, setSelection] = useState<Selection | null>(null)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsOpenRef = useRef(settingsOpen)
  settingsOpenRef.current = settingsOpen
  const [dropTarget, setDropTarget] = useState<{ id: string; placement: 'before' | 'after' } | null>(null)
  const [error, setError] = useState('')
  const [imageBusy, setImageBusy] = useState(false)
  const [link, setLink] = useState<{ id: string; url: string } | null>(null)
  const [linkError, setLinkError] = useState(false)
  const [interactive, setInteractive] = useState(false)
  const [dataOpen, setDataOpen] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [confirmStatic, setConfirmStatic] = useState(false)
  const [outlineSearch, setOutlineSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchRequest, setSearchRequest] = useState(0)
  const [searchQuery, setSearchQuery] = useState<string | undefined>()
  const [searchVersion, setSearchVersion] = useState(0)
  const searchRoot = useCallback(() => frameRef.current?.contentDocument?.body ?? null, [])
  const searchableText = useCallback((node: Text) => Boolean(node.parentElement?.closest('[data-markword-edit-rich], [data-markword-edit-text]')), [])
  const searchActionRef = useRef({ open: () => {}, shortcut: searchShortcut })
  const [tableSelection, setTableSelection] = useState<TableSelection | null>(null)
  const tableSelectionRef = useRef(tableSelection)
  tableSelectionRef.current = tableSelection
  const [selectingCells, setSelectingCells] = useState(false)
  const selectingCellsRef = useRef(selectingCells)
  selectingCellsRef.current = selectingCells
  const tableFocusRef = useRef<TableBookmark | null>(null)
  const [visualEditor, setVisualEditor] = useState<{ spec: HtmlVisualSpec; target: HTMLElement | null; anchor: HTMLElement | null } | null>(null)
  const snapshotRef = useRef<{ source: string; snapshot: HtmlRenderSnapshot } | null>(null)
  const scripted = hasHtmlScripts(value)
  const runtimeRef = useRef<HtmlRuntimePreviewHandle>(null)
  const closingCapture = useRef<Promise<string> | null>(null)
  useEffect(() => {
    if (!interactive) closingCapture.current = null
  }, [interactive])
  const runtimeShortcuts = useMemo(() => [...new Set([...Object.values(DEFAULT_SHORTCUTS), ...Object.values(shortcuts)].filter(Boolean))], [shortcuts])
  const acceptRuntimeSnapshot = (snapshot: HtmlRenderSnapshot, explicit = false) => {
    const previous = valueRef.current
    const next = snapshot.interacted || explicit ? persistHtmlRuntimeState(previous, snapshot) : previous
    snapshotRef.current = { source: next, snapshot }
    if (next !== previous) {
      valueRef.current = next
      changeRef.current(next, undefined, previous)
    }
    return next
  }
  const flushRuntime = async () => {
    // Save and export cannot request another reply from a frame about to unmount.
    if (!runtimeRef.current) return valueRef.current
    return closingCapture.current ?? acceptRuntimeSnapshot(await runtimeRef.current.capture(), true)
  }
  const leaveRuntime = async () => {
    closingCapture.current = flushRuntime()
    try {
      await closingCapture.current
      setInteractive(false)
    } catch (error) {
      closingCapture.current = null
      throw error
    }
  }
  const captureExport = async () => {
    const source = await flushRuntime()
    const cached = snapshotRef.current
    const snapshot = cached?.source === source
      ? cached.snapshot
      : await renderHtmlDocument(await inlineHtmlAssets(source, await listAssets(), '', { forPreview: true }))
    return prepareHtmlDocumentExport(snapshot.html)
  }
  const openSearch = (query?: string) => {
    void (async () => {
      if (interactive) { await leaveRuntime(); snapshotRef.current = null }
      setSettingsOpen(false)
      setLink(null)
      setSearchQuery(query)
      setSearchOpen(true)
      setSearchRequest(value => value + 1)
    })().catch(cause => setError(cause instanceof Error ? cause.message : 'Could not save. Try again.'))
  }
  searchActionRef.current = { open: openSearch, shortcut: searchShortcut }
  const runtimeShortcut = (event: KeyboardEvent) => {
    if (searchActionRef.current.shortcut && shortcutFromEvent(event) === searchActionRef.current.shortcut) {
      event.preventDefault()
      searchActionRef.current.open()
      return
    }
    actionsRef.current.onShortcut?.(event)
  }
  useImperativeHandle(ref, () => ({ flush: flushRuntime, search: openSearch, captureExport }))





  const select = useCallback((id: string | null, scroll = false, openSettings = true) => {
    const document = frameRef.current?.contentDocument
    document?.querySelectorAll(`[${SELECTED_ATTRIBUTE}]`).forEach((node) => node.removeAttribute(SELECTED_ATTRIBUTE))
    const element = id === null ? null : document?.querySelector<HTMLElement>(`[${BLOCK_ATTRIBUTE}="${id}"]`)
    if (!element || !modelRef.current?.elements.has(id!)) { setSelection(null); setSettingsOpen(false); return }
    element.setAttribute(SELECTED_ATTRIBUTE, '')
    const style = document!.defaultView!.getComputedStyle(element)
    setSelection({ id: id!, display: style.display, gap: Number.parseFloat(style.gap) || 0, align: style.textAlign, fontSize: Number.parseFloat(style.fontSize) || 16, color: style.color, background: style.backgroundColor, padding: Number.parseFloat(style.paddingTop) || 0 })
    setSettingsOpen(openSettings)
    setOutlineOpen(false)
    setError('')
    if (scroll) element.scrollIntoView({ block: 'nearest' })
  }, [])

  const publish = () => {
    if (!modelRef.current) return
    const previous = modelSourceRef.current
    const source = refreshHtmlRuntimeState(serializeHtml(modelRef.current.original), previous)
    modelSourceRef.current = source
    emittedRef.current = source
    changeRef.current(source, undefined, previous)
  }

  const commit = useCallback((element: HTMLElement | null, options: CommitOptions = {}) => {
    const model = modelRef.current
    if (!model) return
    const previous = modelSourceRef.current
    const source = refreshHtmlRuntimeState(serializeHtml(model.original), previous)
    if (source === previous) return
    const active = document.activeElement
    pendingRef.current = { source, id: element ? getHtmlBlockId(element) : null, scrollY: frameRef.current?.contentWindow?.scrollY ?? 0, focus: active?.closest('.html-block-settings') ? active.getAttribute('aria-label') : null, ...options }
    emittedRef.current = null
    modelSourceRef.current = source
    changeRef.current(source, undefined, previous)
  }, [])

  const replaceMatches = (matches: VisualMatch[], replacement: string) => {
    const model = modelRef.current
    if (!model || !matches.length) return false
    const hosts = new Set<HTMLElement>()
    const fields = new Set<HTMLElement>()
    for (const match of matches) for (const part of match.parts) {
      const host = part.node.parentElement?.closest<HTMLElement>('[data-markword-edit-rich]')
      const field = part.node.parentElement?.closest<HTMLElement>('[data-markword-edit-text]')
      if (host) hosts.add(host)
      else if (field && model.texts.has(field.getAttribute('data-markword-edit-text')!)) fields.add(field)
      else return false
    }
    replaceVisualMatches(matches, replacement)
    richTextRef.current?.sync([...hosts])
    for (const field of fields) model.texts.get(field.getAttribute('data-markword-edit-text')!)!.textContent = field.textContent ?? ''
    publish()
    setBlocks(model.blocks.map(block => ({ ...block, label: getHtmlBlockLabel(model.elements.get(block.id)!) })))
    return true
  }

  const edit = (operation: (element: HTMLElement) => HTMLElement | null | void) => {
    const element = selection && modelRef.current?.elements.get(selection.id)
    if (!element) return
    try {
      const next = operation(element)
      setError('')
      commit(next === undefined ? element : next)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update this block.') }
  }

  useEffect(() => {
    const frame = frameRef.current
    // Text edits already changed the frame; reloading would discard the caret.
    if (!frame || interactive || value === emittedRef.current || composingRef.current) return
    const controller = new AbortController()
    const load = async () => {
    let snapshot: HtmlRenderSnapshot | undefined
    const resolved = referencedHtmlAssetPaths(value).size ? await inlineHtmlAssets(value, await listAssets(), '', { forPreview: true }) : value
    if (controller.signal.aborted) return
    const runScripts = hasHtmlScripts(resolved)
    const cached = snapshotRef.current?.source === value ? snapshotRef.current.snapshot : undefined
    setRendering(runScripts && !cached)
    if (runScripts) {
      try { snapshot = cached ?? await renderHtmlDocument(resolved, controller.signal) }
      catch (cause) {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : 'Could not render this page.')
      }
      if (controller.signal.aborted) return
      setRendering(false)
    }
    if (composingRef.current) return
    snapshotRef.current = snapshot ? { source: value, snapshot } : null
    const model = createHtmlEditingDocument(value, snapshot, resolved)
    const bookmark = readFrameFocus(frame)
    const richBookmark = frame.ownerDocument.activeElement === frame && frame.contentDocument ? remapHtmlRichSelection(frame.contentDocument, model, readHtmlRichSelection(frame.contentDocument)) : null
    const scrollY = frame.contentWindow?.scrollY ?? 0
    const liveDocument = frame.contentDocument === frameDocumentRef.current ? frameDocumentRef.current : null
    const pending = pendingRef.current?.source === value ? pendingRef.current : null
    disposeRef.current?.()
    emittedRef.current = null
    pendingRef.current = null
    imageTargetRef.current = null
    modelRef.current = model
    modelSourceRef.current = value
    setBlocks(model.blocks)
    setLink(null)
    setLinkError(false)
    setSelection(null)
    if (!pending?.id) setSettingsOpen(false)
    let dispose: (() => void) | undefined
    const attach = () => {
      dispose?.()
      const document = frame.contentDocument
      if (!document) return
      frameDocumentRef.current = document
      setSearchVersion(version => version + 1)
      const style = document.createElement('style')
      style.textContent = `[${SELECTED_ATTRIBUTE}]{outline:2px solid #167469!important;outline-offset:-2px!important}`
      document.head.append(style)
      if (pending) {
        frame.contentWindow?.scrollTo(0, pending.scrollY)
        select(pending.id, false, pending.openSettings ?? true)
        const active = frame.ownerDocument.activeElement
        const returnToText = active === frame || active === frame.ownerDocument.body || Boolean(active?.closest('.html-text-tools'))
        if (pending.richFocus && returnToText) restoreHtmlRichSelection(document, pending.richFocus)
        if (!pending.richFocus && pending.textFocus && pending.id !== null) {
          const block = document.querySelector<HTMLElement>(`[${BLOCK_ATTRIBUTE}="${pending.id}"]`)
          const field = block?.querySelector<HTMLElement>('[data-markword-edit-text]')
          if (field) {
            field.focus()
            const range = document.createRange()
            range.selectNodeContents(field)
            if (pending.textFocus === 'start') range.collapse(true)
            document.getSelection()?.removeAllRanges()
            document.getSelection()?.addRange(range)
            field.scrollIntoView({ block: 'nearest' })
          }
        }
        if (!pending.richFocus && !pending.textFocus && pending.focus) requestAnimationFrame(() => {
          const control = frame.ownerDocument.querySelector<HTMLElement>(`.html-block-settings [aria-label="${CSS.escape(pending.focus!)}"]`)
          if (!control?.matches(':disabled')) control?.focus({ preventScroll: true })
        })
      } else {
        if (richBookmark) restoreHtmlRichSelection(document, richBookmark)
        else if (bookmark) restoreFrameFocus(document, bookmark)
        frame.contentWindow?.scrollTo(0, scrollY)
      }
      const richText = installHtmlRichText(document, model, {
        onInput: (target) => {
          if (modelRef.current !== model) return
          const previous = modelSourceRef.current
          const source = refreshHtmlRuntimeState(serializeHtml(model.original), previous)
          modelSourceRef.current = source
          emittedRef.current = source
          changeRef.current(source, target, previous)
          setBlocks(model.blocks.map((block) => ({ ...block, label: getHtmlBlockLabel(model.elements.get(block.id)!) })))
        },
        onCommit: (element, richFocus) => commit(element, { richFocus, openSettings: false }),
        onSelection: setTextSelection,
        isComposing: () => composingRef.current,
      })
      richTextRef.current = richText
      const input = (event: Event) => {
        if (modelRef.current !== model) return
        const element = event.target as HTMLElement
        const node = model.texts.get(element.getAttribute('data-markword-edit-text') ?? '')
        const control = model.controls.get(element.getAttribute('data-markword-edit-control') ?? '')
        if (!node && !control) return
        if (control) {
          if (control.tagName === 'TEXTAREA') control.textContent = (element as HTMLTextAreaElement).value
          else if (control.tagName === 'SELECT') Array.from((control as HTMLSelectElement).options).forEach((option, index) => option.toggleAttribute('selected', (element as HTMLSelectElement).options[index].selected))
          else if ((control as HTMLInputElement).type === 'radio') {
            for (const peer of model.controls.values()) {
              if (peer.tagName === 'INPUT' && (peer as HTMLInputElement).type === 'radio' && (peer === control || (control.name && peer.name === control.name && peer.form === control.form))) peer.toggleAttribute('checked', peer === control && (element as HTMLInputElement).checked)
            }
          } else if ((control as HTMLInputElement).type === 'checkbox') control.toggleAttribute('checked', (element as HTMLInputElement).checked)
          else control.setAttribute('value', (element as HTMLInputElement).value)
        } else node!.textContent = element.textContent ?? ''
        const previous = modelSourceRef.current
        const source = refreshHtmlRuntimeState(serializeHtml(model.original), previous)
        modelSourceRef.current = source
        emittedRef.current = source
        changeRef.current(source, element, previous)
        setBlocks(model.blocks.map((block) => ({ ...block, label: getHtmlBlockLabel(model.elements.get(block.id)!) })))
      }
      const click = (event: MouseEvent) => {
        const target = event.target as Element
        if (target.closest('button, a, summary [data-markword-edit-text]')) event.preventDefault()
        const block = target.closest(`[${BLOCK_ATTRIBUTE}]`)
        const typing = Boolean(target.closest('[data-markword-edit-text], input, textarea, select'))
        const narrow = frame.ownerDocument.defaultView!.matchMedia('(max-width: 900px)').matches
        select(block?.getAttribute(BLOCK_ATTRIBUTE) ?? null, false, !typing || !narrow)
        const anchor = target.closest('a')
        if (!anchor) return
        const id = anchor.getAttribute('data-markword-edit-link')
        const original = id === null ? null : model.links.get(id)
        if (original) { setLink({ id: id!, url: original.getAttribute('href') ?? '' }); setLinkError(false) }
      }
      const continueWriting = (field: HTMLElement) => {
      const node = model.texts.get(field.getAttribute('data-markword-edit-text') ?? '')
      const parent = node?.parentElement
      // Keep arbitrary imported controls and styled inline runs intact. Plain
      // paragraphs/headings/list items can continue exactly like a note editor.
      if (node && parent?.matches('p, h1, h2, h3, h4, h5, h6, li') && !parent.closest('a, button, table') && Array.from(parent.childNodes).every(child => child === node || (child.nodeType === Node.TEXT_NODE && !child.textContent?.trim()) || (child instanceof HTMLElement && child.matches('input[type=checkbox]')))) {
        const range = document.getSelection()?.rangeCount ? document.getSelection()!.getRangeAt(0) : null
        if (range && field.contains(range.startContainer) && field.contains(range.endContainer)) {
          const prefix = document.createRange()
          prefix.selectNodeContents(field)
          prefix.setEnd(range.startContainer, range.startOffset)
          const start = prefix.toString().length
          prefix.setEnd(range.endContainer, range.endOffset)
          const end = prefix.toString().length
          const text = node.data
          const next = model.original.createElement(parent.matches('li') ? 'li' : 'p')
          if (parent.matches('p, li') && parent.getAttribute('style')) next.setAttribute('style', parent.getAttribute('style')!)
          if (parent.matches('li') && parent.querySelector(':scope > input[type=checkbox]')) {
            const checkbox = model.original.createElement('input')
            checkbox.type = 'checkbox'
            next.append(checkbox)
          }
          node.data = text.slice(0, start)
          next.append(model.original.createTextNode(text.slice(end)))
          parent.after(next)
          commit(next, { textFocus: 'start', openSettings: false })
          return
        }
      }
      field.blur()
      }
      const keydown = (event: KeyboardEvent) => {
        if (!event.defaultPrevented && !event.isComposing && event.keyCode !== 229) {
          const shortcut = shortcutFromEvent(event)
          if (searchActionRef.current.shortcut && shortcut === searchActionRef.current.shortcut) {
            event.preventDefault()
            event.stopPropagation()
            searchActionRef.current.open()
            return
          }
        }
        actionsRef.current.onShortcut?.(event)
        if (event.defaultPrevented) return
        if (!event.isComposing && event.keyCode !== 229 && shortcutFromEvent(event) === DEFAULT_SHORTCUTS.search) {
          event.preventDefault()
          return
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          actionsRef.current.onSave()
        }
        if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
          event.preventDefault()
          if (event.key.toLowerCase() === 'y' || event.shiftKey) actionsRef.current.onRedo()
          else actionsRef.current.onUndo()
        }
        if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && !composingRef.current && (event.target as HTMLElement).isContentEditable) {
          event.preventDefault()
          continueWriting(event.target as HTMLElement)
        }
        if (event.key === 'Escape') { select(null); setLink(null); actionsRef.current.onEscape?.() }
      }
      const beforeInput = (event: InputEvent) => {
        if ((event.target as HTMLElement).isContentEditable && !event.isComposing && !composingRef.current && ['insertParagraph', 'insertLineBreak'].includes(event.inputType)) {
          event.preventDefault()
          continueWriting(event.target as HTMLElement)
        }
      }
      const compositionStart = () => {
        if (compositionFrameRef.current !== null) cancelAnimationFrame(compositionFrameRef.current)
        composingRef.current = true
      }
      const compositionEnd = (event: Event) => {
        input(event)
        compositionFrameRef.current = requestAnimationFrame(() => {
          compositionFrameRef.current = null
          composingRef.current = false
          const rebuild = richText.finishComposition()
          if (rebuild) emittedRef.current = null
          if (rebuild || modelSourceRef.current !== valueRef.current) setCompositionVersion((version) => version + 1)
        })
      }
      const tableInteraction = installHtmlTableInteraction(document, model.elements, {
        selection: () => tableSelectionRef.current,
        selecting: () => selectingCellsRef.current,
        onSelection: (next) => { tableSelectionRef.current = next; setTableSelection(next) },
        commit: (table, point) => {
          if (point) tableFocusRef.current = { id: getHtmlBlockId(table), point }
          commit(table, { openSettings: false })
        },
      })
      const canvas = installHtmlCanvas(document, model.elements, {
        label: t,
        controlsVisible: () => !frame.ownerDocument.defaultView!.matchMedia('(max-width: 900px)').matches || settingsOpenRef.current,
        select: (id) => select(id, false, settingsOpenRef.current),
        commit: (element) => commit(element, { openSettings: false }),
        onError: setError,
      })
      if (tableFocusRef.current) { focusTableCell(document, tableFocusRef.current); tableFocusRef.current = null }
      const submit = (event: Event) => event.preventDefault()
      const dragover = (event: DragEvent) => {
        if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
      }
      const drop = (event: DragEvent) => {
        const file = event.dataTransfer?.files[0]
        if (!file) return
        event.preventDefault()
        actionsRef.current.onOpenFile(file)
      }
      document.addEventListener('input', input)
      document.addEventListener('click', click)
      document.addEventListener('auxclick', click)
      document.addEventListener('keydown', keydown)
      document.addEventListener('beforeinput', beforeInput)
      document.addEventListener('compositionstart', compositionStart)
      document.addEventListener('compositionend', compositionEnd)
      document.addEventListener('submit', submit)
      document.addEventListener('dragover', dragover)
      document.addEventListener('drop', drop)
      dispose = () => {
        tableInteraction()
        canvas()
        richText.dispose()
        if (richTextRef.current === richText) richTextRef.current = null
        document.removeEventListener('input', input)
        document.removeEventListener('click', click)
        document.removeEventListener('auxclick', click)
        document.removeEventListener('keydown', keydown)
        document.removeEventListener('beforeinput', beforeInput)
        document.removeEventListener('compositionstart', compositionStart)
        document.removeEventListener('compositionend', compositionEnd)
        document.removeEventListener('submit', submit)
        document.removeEventListener('dragover', dragover)
        document.removeEventListener('drop', drop)
      }
    }
    if (liveDocument) {
      // Update synchronously so navigation cannot swallow the next keystroke.
      const next = new DOMParser().parseFromString(model.preview, 'text/html')
      for (const [current, updated] of [[liveDocument.documentElement, next.documentElement], [liveDocument.body, next.body]]) {
        Array.from(current.attributes).forEach((attribute) => current.removeAttribute(attribute.name))
        Array.from(updated.attributes).forEach((attribute) => current.setAttribute(attribute.name, attribute.value))
      }
      liveDocument.head.replaceChildren(...Array.from(next.head.childNodes))
      liveDocument.body.replaceChildren(...Array.from(next.body.childNodes))
      attach()
    } else {
      frame.addEventListener('load', attach)
      frame.srcdoc = model.preview
    }
    disposeRef.current = () => { frame.removeEventListener('load', attach); dispose?.() }
    }
    void load()
    return () => {
      controller.abort()
      // Clear this load synchronously, before a replacement load can start.
      setRendering(false)
    }
  }, [value, interactive, select, compositionVersion, commit, t])

  useEffect(() => () => {
    disposeRef.current?.()
    if (compositionFrameRef.current !== null) cancelAnimationFrame(compositionFrameRef.current)
  }, [])

  useEffect(() => {
    frameRef.current?.contentDocument?.dispatchEvent(new Event('markword:canvas-controls'))
  }, [settingsOpen, selection])

  useEffect(() => {
    const frame = frameRef.current
    if (!frame || !settingsOpen || !window.matchMedia('(max-width: 900px)').matches) return
    let pending = 0
    const revealSelection = () => {
      cancelAnimationFrame(pending)
      pending = requestAnimationFrame(() => {
        const current = tableSelectionRef.current
        if (!current) return
        const table = frame.contentDocument?.querySelector<HTMLTableElement>(`table[${BLOCK_ATTRIBUTE}="${CSS.escape(current.id)}"]`)
        if (!table) return
        const cell = tableGrid(table).grid[current.range.start.row]?.[current.range.start.column]?.cell
        cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
    }
    const observer = new ResizeObserver(revealSelection)
    observer.observe(frame)
    revealSelection()
    return () => { observer.disconnect(); cancelAnimationFrame(pending) }
  }, [settingsOpen, selection])

  const pageBody = modelRef.current?.original.body
  const emptyPage = !value.trim() || Boolean(pageBody && !pageBody.childElementCount && !pageBody.textContent?.trim())
  const selected = selection ? modelRef.current?.elements.get(selection.id) : undefined
  const capabilities = selected ? getHtmlBlockCapabilities(selected) : null
  const settings = selected ? getHtmlBlockSettings(selected) : null
  const parent = selection ? blocks.find((block) => block.id === selection.id)?.parentId : null
  const simpleTable = selected?.closest<HTMLTableElement>('table') ?? null
  const selectedVisual = selected?.closest<HTMLElement>('[data-markword-visual]') ?? null
  const visualSpec = selectedVisual ? readHtmlVisual(selectedVisual) : null
  const grid = simpleTable ? tableGrid(simpleTable) : null
  const defaultPoint = { row: Math.max(0, (grid?.rows.length ?? 1) - 1), column: Math.max(0, (grid?.width ?? 1) - 1) }
  const tableRange = tableSelection?.id === (simpleTable ? getHtmlBlockId(simpleTable) : null) ? tableSelection!.range : { start: defaultPoint, end: defaultPoint }
  const boundedRange = grid ? { start: { row: Math.min(tableRange.start.row, grid.rows.length - 1), column: Math.min(tableRange.start.column, grid.width - 1) }, end: { row: Math.min(tableRange.end.row, grid.rows.length - 1), column: Math.min(tableRange.end.column, grid.width - 1) } } : tableRange

  const hasSpacing = capabilities?.layout && (settings?.layout || ['flex', 'grid', 'inline-flex', 'inline-grid'].includes(selection?.display ?? ''))

  const checkMoveLayout = (element: HTMLElement) => {
    const rendered = frameRef.current?.contentDocument?.querySelector<HTMLElement>(`[${BLOCK_ATTRIBUTE}="${getHtmlBlockId(element)}"]`)
    const parent = rendered?.parentElement
    if (!parent) return
    const view = parent.ownerDocument.defaultView!
    const parentStyle = view.getComputedStyle(parent)
    const fixedPlacement = Array.from(parent.children).some((child) => {
      if (!child.hasAttribute(BLOCK_ATTRIBUTE)) return false
      const style = view.getComputedStyle(child)
      return ['absolute', 'fixed'].includes(style.position) || Number(style.order) !== 0
        || (parentStyle.display.includes('grid') && [style.gridColumnStart, style.gridRowStart].some((value) => value !== 'auto' && !value.startsWith('span ')))
    })
    if (fixedPlacement || parentStyle.flexDirection.endsWith('reverse')) throw new Error('Choose a layout for the parent block before reordering positioned content.')
  }

  const blockLabel = (block: HtmlBlock) => {
    if (block.kind === 'main') return t('Page')
    if (block.kind === 'table') return t('Table')
    if (block.label === block.kind) {
      if (block.kind === 'p') return t('Paragraph')
      if (block.kind === 'li') return t('List item')
      if (block.kind === 'table') return t('Table')
      if (block.kind === 'hr') return t('Divider')
    }
    if (/^h[1-6]$/.test(block.kind) && blocks.find((candidate) => candidate.id === block.parentId)?.label === block.label) return t('Heading')
    return block.label
  }

  const prepareNewNote = (document: Document) => {
    if (!modelSourceRef.current.trim()) {
      // New notes get a readable, responsive layout; imported HTML keeps its own CSS.
      const viewport = document.createElement('meta')
      viewport.name = 'viewport'
      viewport.content = 'width=device-width, initial-scale=1'
      const charset = document.createElement('meta')
      charset.setAttribute('charset', 'utf-8')
      const style = document.createElement('style')
      style.textContent = 'body{box-sizing:border-box;max-width:900px;margin:0 auto;padding:24px clamp(16px,4vw,40px) 64px;color:#262626;font:16px/1.75 system-ui,sans-serif;overflow-wrap:anywhere}h1,h2,h3{line-height:1.35;margin:1.2em 0 .5em}p{min-height:1.5em;margin:.65em 0}figure{margin:1em 0}img{max-width:100%;height:auto}table{max-width:100%}input[type=checkbox]{margin-inline-end:.5em}details{margin:.75em 0}hr{border:0;border-top:1px solid #d8d8d8}'
      document.head.append(charset, viewport, style)
      if (!document.doctype) document.prepend(document.implementation.createDocumentType('html', '', ''))
    }
  }

  const insert = (kind: InsertKind, imageSource?: string, target = selected) => {
    const model = modelRef.current
    if (!model) return
    const document = model.original
    prepareNewNote(document)
    const textBlock = (tag: string, text = t('Write here')) => {
      const block = document.createElement(tag)
      block.textContent = text
      return block
    }
    let element: HTMLElement
    if (kind === 'section') {
      element = document.createElement('section')
      element.append(textBlock('h2', t('Section title')), textBlock('p'))
    } else if (kind === 'image-text') {
      element = document.createElement('figure')
      const image = document.createElement('img')
      image.setAttribute('src', imageSource!)
      image.alt = ''
      image.style.cssText = 'max-width:100%;height:auto'
      element.append(image, textBlock('figcaption', t('Image description')))
      setHtmlBlockLayout(element, 'image-left')
    } else if (kind === 'heading1' || kind === 'heading2') {
      element = textBlock(kind === 'heading1' ? 'h1' : 'h2', t('Section title'))
    } else if (kind === 'bullets' || kind === 'numbered' || kind === 'tasks') {
      element = document.createElement(kind === 'numbered' ? 'ol' : 'ul')
      const item = textBlock('li')
      if (kind === 'tasks') {
        element.style.listStyle = 'none'
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        item.prepend(checkbox)
      }
      element.append(item)
    } else if (kind === 'quote') {
      element = textBlock('blockquote')
      element.style.cssText = 'border-inline-start:3px solid #9a826b;padding-inline-start:1em;margin-inline:0;color:#5b5148'
    } else if (kind === 'table') {
      const table = document.createElement('table')
      table.style.cssText = 'width:100%;border-collapse:collapse;table-layout:fixed;overflow-wrap:anywhere'
      const header = table.createTHead().insertRow()
      for (let column = 1; column <= 2; column++) {
        const cell = textBlock('th', t('Column {number}', { number: column }))
        cell.style.cssText = 'border:1px solid #c8c8c8;padding:.5em;background:#f2f2f2;text-align:start'
        header.append(cell)
      }
      const body = table.createTBody()
      for (let row = 0; row < 2; row++) {
        const tr = body.insertRow()
        for (let column = 0; column < 2; column++) {
          const cell = tr.insertCell()
          cell.textContent = t('Write here')
          cell.style.cssText = 'border:1px solid #c8c8c8;padding:.5em'
        }
      }
      element = table
    } else if (kind === 'divider') {
      element = document.createElement('hr')
    } else if (kind === 'columns') {
      element = document.createElement('section')
      element.append(textBlock('p'), textBlock('p'))
      setHtmlBlockLayout(element, 'two-columns')
    } else if (kind === 'callout') {
      element = document.createElement('aside')
      element.style.cssText = 'background:#fff4d6;border-radius:8px;padding:12px 16px;color:#533b18'
      element.append(textBlock('p'))
    } else if (kind === 'toggle') {
      element = document.createElement('details')
      element.setAttribute('open', '')
      element.append(textBlock('summary', t('Section title')), textBlock('p'))
    } else element = textBlock('p', '')
    let anchor = target
    while (anchor && !anchor.parentElement?.matches('body, main, article, section, div, aside, header, footer, details')) anchor = anchor.parentElement ?? undefined
    if (anchor && !anchor.matches('main, article')) anchor.after(element)
    else (anchor ?? document.querySelector('main') ?? document.body).append(element)
    commit(element, { textFocus: 'select', openSettings: false })
  }

  const chooseImage = (insertNew: boolean) => {
    if (!modelRef.current) return
    insertImageRef.current = insertNew
    imageTargetRef.current = { model: modelRef.current, element: selected ?? null }
    imageInputRef.current?.click()
  }

  const readImage = async (file: File) => {
    const target = imageTargetRef.current
    const insertNew = insertImageRef.current
    if (!target) return
    setImageBusy(true)
    setError('')
    try {
      if (!/^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/.test(file.type)) throw new Error('Choose a PNG, JPEG, GIF, WebP, AVIF, BMP, or SVG image.')
      if (file.size > MAX_EXPORT_IMAGE_BYTES) throw new Error('Choose an image smaller than 3 MB.')
      const source = await blobToDataUrl(file)
      const image = new Image()
      image.src = source
      await image.decode().catch(() => { throw new Error('Could not read this image. Choose another file.') })
      if (target.model !== modelRef.current) throw new Error('The document changed. Select the image again.')
      if (insertNew) insert('image-text', source, target.element ?? undefined)
      else if (target.element) {
        replaceHtmlBlockImage(target.element, source)
        commit(target.element)
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not read this image. Choose another file.') }
    finally { setImageBusy(false) }
  }

  const applyVisual = (spec: HtmlVisualSpec) => {
    const model = modelRef.current
    if (!model || !visualEditor) return
    prepareNewNote(model.original)
    const element = createHtmlVisual(model.original, spec)
    if (visualEditor.target && model.original.body.contains(visualEditor.target)) visualEditor.target.replaceWith(element)
    else {
      let anchor = visualEditor.anchor
      if (anchor && !model.original.body.contains(anchor)) anchor = null
      while (anchor && !anchor.parentElement?.matches('body,main,article,section,div,aside,details')) anchor = anchor.parentElement
      if (anchor && !anchor.matches('main,article')) anchor.after(element)
      else (anchor ?? model.original.querySelector('main') ?? model.original.body).append(element)
    }
    setVisualEditor(null)
    commit(element, { openSettings: false })
  }

  return <section className="html-preview-pane" data-settings-open={dataOpen || (!interactive && settingsOpen && Boolean(selected))} aria-label={t('Editable preview')}>
    <div className="html-edit-toolbar">
      {!interactive && <button type="button" className="toolbar-button html-structure-toggle" aria-label={t('Page structure')} aria-expanded={outlineOpen} aria-controls="html-structure" onClick={() => setOutlineOpen((open) => !open)}><ListTree size={17} aria-hidden="true" /><span>{t('Page structure')}</span></button>}
      {!interactive && <select className="html-add-content" aria-label={t('Add content')} value="" disabled={imageBusy || rendering} onChange={(event) => {
        const kind = event.target.value as InsertKind
        if (kind === 'chart' || kind === 'timeline' || kind === 'flowchart') setVisualEditor({ spec: defaultHtmlVisual(kind === 'chart' ? 'column' : kind, locale), target: null, anchor: selected ?? null })
        else if (kind === 'image-text') chooseImage(true)
        else insert(kind)
      }}>
        <option value="" disabled>{t('Add content')}</option>
        <optgroup label={t('Text')}>
          <option value="paragraph">{t('Paragraph')}</option>
          <option value="heading1">{t('Heading 1')}</option>
          <option value="heading2">{t('Heading 2')}</option>
          <option value="section">{t('Section')}</option>
          <option value="bullets">{t('Bulleted list')}</option>
          <option value="numbered">{t('Numbered list')}</option>
          <option value="tasks">{t('To-do list')}</option>
          <option value="quote">{t('Quote')}</option>
          <option value="callout">{t('Callout')}</option>
        </optgroup>
        <optgroup label={t('Diagrams')}>
          <option value="chart">{t('Chart')}</option>
          <option value="timeline">{t('Timeline')}</option>
          <option value="flowchart">{t('Flowchart')}</option>
        </optgroup>
        <optgroup label={t('Layout')}>
          <option value="table">{t('Table')}</option>
          <option value="columns">{t('Two columns')}</option>
          <option value="toggle">{t('Toggle')}</option>
          <option value="image-text">{t('Image and text')}</option>
          <option value="divider">{t('Divider')}</option>
        </optgroup>
      </select>}
      {scripted && <>
        <button type="button" className="toolbar-button html-mode-toggle" aria-label={t(interactive ? 'Edit page' : 'Interactive preview')} aria-pressed={interactive} onClick={async () => {
          try {
            if (interactive) await leaveRuntime()
            else setInteractive(true)
            setRendering(false)
          } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save. Try again.') }
        }}>{interactive ? <Pencil size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}<span>{t(interactive ? 'Edit page' : 'Interactive preview')}</span><span className="html-mode-label-compact" aria-hidden="true">{t(interactive ? 'Edit' : 'Interact')}</span></button>
        <button type="button" className="toolbar-button" aria-label={t('Data')} aria-expanded={dataOpen} onClick={() => setDataOpen((open) => !open)}><Database size={17} aria-hidden="true" /><span>{t('Data')}</span></button>
        <button type="button" className="toolbar-button" aria-label={t('Create static copy')} disabled={rendering} onClick={() => setConfirmStatic(true)}><FilePlus2 size={17} aria-hidden="true" /><span>{t('Create static copy')}</span></button>
      </>}
      {!interactive && visualSpec && selectedVisual && <button type="button" className="toolbar-button" aria-label={t('Edit diagram')} onClick={() => setVisualEditor({ spec: visualSpec, target: selectedVisual, anchor: null })}><Pencil size={17} aria-hidden="true" /><span>{t('Edit diagram')}</span></button>}
      {!interactive && selection && <button type="button" className="toolbar-button html-settings-toggle" aria-label={t('Block settings')} aria-expanded={settingsOpen} aria-controls="html-block-settings" onClick={() => setSettingsOpen((open) => !open)}><Settings2 size={17} aria-hidden="true" /><span>{t('Block settings')}</span></button>}
    </div>
    <VisualSearch open={searchOpen && !interactive} request={searchRequest} initialQuery={searchQuery} version={`${searchVersion}:${value}`} getRoot={searchRoot} acceptText={searchableText} onReplace={replaceMatches} onClose={() => setSearchOpen(false)} />
    {!interactive && <HtmlTextToolbar selection={textSelection} onCommand={(command, value) => richTextRef.current?.format(command, value)} />}
    {visualEditor && <HtmlVisualPanel initial={visualEditor.spec} onApply={applyVisual} onClose={() => setVisualEditor(null)} />}
    {confirmStatic && <Modal className="html-static-dialog" label={t('Create static copy')} onClose={() => setConfirmStatic(false)}>
      <div><h2>{t('Create static copy')}</h2><p>{t('Scripts and interactive controls will be removed. The original document stays unchanged.')}</p>
      <button type="button" className="toolbar-button" onClick={() => setConfirmStatic(false)}>{t('Cancel')}</button>
      <button type="button" className="toolbar-button" disabled={rendering} onClick={async () => {
        setRendering(true)
        try {
        await flushRuntime()
        const cached = snapshotRef.current
        const snapshot = cached?.source === valueRef.current ? cached.snapshot : await renderHtmlDocument(await inlineHtmlAssets(value, await listAssets(), '', { forPreview: true }))
        const html = createStaticHtml(snapshot.html)
        const title = new DOMParser().parseFromString(value, 'text/html').title || t('Page')
        setConfirmStatic(false)
        onOpenFile(new File([html], `${title} — ${t('Static copy')}.html`, { type: 'text/html' }))
        } catch { setError('Could not render this page.'); setConfirmStatic(false) }
        finally { setRendering(false) }
      }}>{t('Create static copy')}</button></div>
    </Modal>}
    {error && <div className="html-edit-error" role="alert"><span>{t(error)}</span><button type="button" aria-label={t('Dismiss')} onClick={() => setError('')}><X size={16} aria-hidden="true" /></button></div>}
    {link && <form className="html-link-form" onSubmit={(event) => {
      event.preventDefault()
      if (!isEditableLink(link.url)) { setLinkError(true); return }
      const anchor = modelRef.current?.links.get(link.id)
      if (!anchor) return
      anchor.setAttribute('href', link.url.trim())
      frameRef.current?.contentDocument?.querySelector(`[data-markword-edit-link="${link.id}"]`)?.setAttribute('href', link.url.trim())
      publish()
      setLink(null)
    }}>
      <label htmlFor="html-link-url"><Link2 size={16} aria-hidden="true" />{t('Link address')}</label>
      <div><input id="html-link-url" value={link.url} onChange={(event) => { setLink({ ...link, url: event.target.value }); setLinkError(false) }} aria-invalid={linkError} aria-describedby={linkError ? 'html-link-error' : undefined} /><button type="submit" className="toolbar-button">{t('Apply changes')}</button><button type="button" className="toolbar-button" aria-label={t('Cancel')} onClick={() => setLink(null)}><X size={17} aria-hidden="true" /></button></div>
      {onFollowLink && documentIdFromUrl(link.url) && <button type="button" className="toolbar-button" onClick={() => { setLink(null); onFollowLink(link.url) }}>{t('Open linked document')}</button>}
      {linkError && <p id="html-link-error" role="alert">{t('Enter a valid address, such as https://example.com.')}</p>}
    </form>}
    <div className={`html-workbench ${dataOpen ? 'has-data' : ''} ${interactive ? 'is-interactive' : ''} ${dataOpen || (!interactive && settingsOpen && selected) ? 'has-settings' : ''}`} aria-busy={rendering}>
      {rendering && <div className="html-rendering" role="status">{t('Rendering page…')}</div>}
      {!interactive && outlineOpen && <button type="button" className="html-structure-scrim" aria-label={t('Close page structure')} onClick={() => setOutlineOpen(false)} />}
      <aside id="html-structure" hidden={interactive} className={`html-structure ${outlineOpen ? 'is-open' : ''}`} aria-label={t('Page structure')}>
        <header><ListTree size={16} aria-hidden="true" /><strong>{t('Page structure')}</strong><button type="button" className="html-structure-close" aria-label={t('Close page structure')} onClick={() => setOutlineOpen(false)}><X size={17} aria-hidden="true" /></button></header>
        <input className="html-outline-search" aria-label={t('Find block')} placeholder={t('Find block')} value={outlineSearch} onChange={(event) => setOutlineSearch(event.target.value)} />
        <nav>
          {blocks.filter((block) => !outlineSearch || block.label.toLocaleLowerCase().includes(outlineSearch.toLocaleLowerCase())).map((block) => <button key={block.id} type="button" draggable className={`html-block-row ${dropTarget?.id === block.id ? `drop-${dropTarget.placement}` : ''}`} data-html-block-id={block.id} aria-label={t('Select {label}', { label: blockLabel(block) })} aria-pressed={selection?.id === block.id} title={block.label} style={{ paddingInlineStart: 8 + Math.min(block.depth, 5) * 12 }} onClick={() => select(block.id, true)} onDragStart={(event) => {
            draggedRef.current = block.id
            event.dataTransfer.setData(DRAG_TYPE, block.id)
            event.dataTransfer.effectAllowed = 'move'
          }} onDragOver={(event) => {
            if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
            event.preventDefault()
            const source = draggedRef.current && modelRef.current?.elements.get(draggedRef.current)
            const destination = modelRef.current?.elements.get(block.id)
            const allowed = source && destination && source !== destination && !source.contains(destination)
            event.dataTransfer.dropEffect = allowed ? 'move' : 'none'
            const bounds = event.currentTarget.getBoundingClientRect()
            setDropTarget(allowed ? { id: block.id, placement: event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after' } : null)
          }} onDrop={(event) => {
            if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
            event.preventDefault()
            event.stopPropagation()
            const source = modelRef.current?.elements.get(event.dataTransfer.getData(DRAG_TYPE))
            const destination = modelRef.current?.elements.get(block.id)
            const bounds = event.currentTarget.getBoundingClientRect()
            setDropTarget(null)
            draggedRef.current = null
            if (!source || !destination || source === destination) return
            try { checkMoveLayout(source); commit(placeHtmlBlock(source, destination, event.clientX > bounds.left + bounds.width * .7 && destination.matches('section,main,article,aside,div,blockquote,details') ? 'inside' : event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after')) }
            catch (cause) { setError((cause as Error).message) }
          }} onDragEnd={() => { setDropTarget(null); draggedRef.current = null }}>
            <GripVertical size={13} aria-hidden="true" /><span>{blockLabel(block)}</span>
          </button>)}
          {!blocks.length && <p className="html-empty-outline">{t('Add a section to start.')}</p>}
        </nav>
      </aside>
      <iframe hidden={interactive} ref={frameRef} title={t('HTML page preview')} className="html-preview-frame" sandbox="allow-same-origin" referrerPolicy="no-referrer" />
      {!interactive && !rendering && emptyPage && !blocks.length && <div className="html-empty-canvas">
        <button type="button" className="html-start-writing" onClick={() => insert('paragraph')}><Pencil size={18} aria-hidden="true" />{t('Start writing')}</button>
        <button type="button" className="toolbar-button" onClick={() => insert('section')}><Plus size={17} aria-hidden="true" />{t('Section')}</button>
        {onTemplates && <button type="button" className="toolbar-button" onClick={onTemplates}>{t('Templates')}</button>}
      </div>}
      {interactive && <HtmlRuntimePreview ref={runtimeRef} value={value} title={t('Interactive HTML preview')} shortcuts={runtimeShortcuts} onShortcut={runtimeShortcut} onSnapshot={acceptRuntimeSnapshot} onError={() => setError('Could not run a page interaction.')} />}
      {dataOpen && <HtmlDataPanel value={value} onChange={(source) => { emittedRef.current = null; changeRef.current(source) }} onClose={() => setDataOpen(false)} />}
      {!dataOpen && !interactive && settingsOpen && selected && capabilities && settings && <aside key={selection!.id} id="html-block-settings" className="html-block-settings" data-table={Boolean(simpleTable)} aria-label={t('Block settings')}>
        <header><Layers size={16} aria-hidden="true" /><strong title={getHtmlBlockLabel(selected)}>{selected.tagName === 'TABLE' ? t('Table') : getHtmlBlockLabel(selected)}</strong><button type="button" aria-label={t('Close block settings')} onClick={() => setSettingsOpen(false)}><X size={17} aria-hidden="true" /></button></header>
        <div className="html-block-actions" role="group" aria-label={t('Block actions')}>
          <button type="button" title={t('Select parent block')} aria-label={t('Select parent block')} disabled={!parent} onClick={() => select(parent!, true)}><ChevronUp size={17} aria-hidden="true" /></button>
          <button type="button" title={t('Move block up')} aria-label={t('Move block up')} disabled={!capabilities.up} onClick={() => edit((element) => { checkMoveLayout(element); return applyHtmlBlockAction(element, 'up') })}><ArrowUp size={17} aria-hidden="true" /></button>
          <button type="button" title={t('Move block down')} aria-label={t('Move block down')} disabled={!capabilities.down} onClick={() => edit((element) => { checkMoveLayout(element); return applyHtmlBlockAction(element, 'down') })}><ArrowDown size={17} aria-hidden="true" /></button>
          <button type="button" title={t('Duplicate block')} aria-label={t('Duplicate block')} disabled={!capabilities.duplicate} onClick={() => edit((element) => applyHtmlBlockAction(element, 'duplicate'))}><Copy size={17} aria-hidden="true" /></button>
          <button type="button" title={t('Delete block')} aria-label={t('Delete block')} disabled={!capabilities.delete} onClick={() => edit((element) => applyHtmlBlockAction(element, 'delete'))}><Trash2 size={17} aria-hidden="true" /></button>
        </div>
        <div className="html-block-fields">
          {visualSpec && selectedVisual && <button type="button" className="toolbar-button" onClick={() => setVisualEditor({ spec: visualSpec, target: selectedVisual, anchor: null })}><Pencil size={16} aria-hidden="true" />{t('Edit diagram')}</button>}
          {simpleTable && grid && grid.rows.length > 0 && grid.width > 0 && <HtmlTableTools table={simpleTable} range={boundedRange} selecting={selectingCells}
            onSelecting={(value) => { setSelectingCells(value); if (!value && frameRef.current?.contentDocument) paintTableSelection(frameRef.current.contentDocument, null) }}
            onRange={(range) => {
              const next = { id: getHtmlBlockId(simpleTable), range }
              setTableSelection(next); tableSelectionRef.current = next
              if (frameRef.current?.contentDocument) paintTableSelection(frameRef.current.contentDocument, next)
            }}
            onAction={(action) => {
              try {
                const point = { ...boundedRange.start }
                const slot = grid.grid[point.row]?.[point.column]
                if (action === 'add-row') point.row += slot?.height ?? 1
                if (action === 'add-column') point.column += slot?.width ?? 1
                applyTableAction(simpleTable, action, boundedRange)
                const nextGrid = tableGrid(simpleTable)
                point.row = Math.min(point.row, nextGrid.rows.length - 1)
                point.column = Math.min(point.column, nextGrid.width - 1)
                const next = { id: getHtmlBlockId(simpleTable), range: { start: point, end: point } }
                setTableSelection(next); tableSelectionRef.current = next
                setSelectingCells(false)
                commit(simpleTable)
              } catch (cause) { setError((cause as Error).message) }
            }}
            onStyle={(style) => {
              if (style.columnWidth !== undefined && grid.width > 1) {
                let group = simpleTable.querySelector('colgroup')
                if (!group) { group = simpleTable.ownerDocument.createElement('colgroup'); simpleTable.prepend(group) }
                while (group.children.length < grid.width) group.append(simpleTable.ownerDocument.createElement('col'))
                const chosen = boundedRange.start.column
                const weights = Array.from(group.children, node => parseFloat(node.getAttribute('width') || '') || 100 / grid.width)
                const other = weights.reduce((total, value, index) => total + (index === chosen ? 0 : value), 0)
                Array.from(group.children).forEach((node, index) => node.setAttribute('width', (index === chosen ? style.columnWidth! : weights[index] / other * (100 - style.columnWidth!)).toFixed(2) + '%'))
                simpleTable.style.tableLayout = 'fixed'
              }
              if (style.rowHeight !== undefined) grid.rows[boundedRange.start.row].style.height = style.rowHeight ? style.rowHeight + 'px' : ''
              const bounds = tableBounds(simpleTable, boundedRange)
              for (let row = bounds.top; row <= bounds.bottom; row++) for (let column = bounds.left; column <= bounds.right; column++) {
                const cell = grid.grid[row]?.[column]?.cell
                if (!cell) continue
                if (style.background) cell.style.backgroundColor = style.background
                if (style.verticalAlign) cell.style.verticalAlign = style.verticalAlign
              }
              commit(simpleTable)
            }} />}
          {Array.from(modelRef.current?.dynamicIds ?? []).some((id) => id === selection!.id || id.startsWith(selection!.id + '.')) && <button type="button" className="toolbar-button" onClick={() => setDataOpen(true)}><Database size={17} aria-hidden="true" />{t('Edit data')}</button>}
          <label>{t('Move to')}<select aria-label={t('Move to')} value="" onChange={event => {
            const target = event.target.value === 'page' ? modelRef.current?.original.body : modelRef.current?.elements.get(event.target.value)
            if (!target || !selected || target === selected || selected.contains(target)) return
            try { commit(moveHtmlBlock(selected, target, 'inside')) }
            catch (cause) { setError((cause as Error).message) }
          }}><option value="" disabled>{t('Choose a section')}</option><option value="page">{t('Page')}</option>{blocks.filter(block => {
            const element = modelRef.current?.elements.get(block.id)
            return element && element !== selected && !selected.contains(element) && element.matches('main,article,section,aside,div,blockquote,details')
          }).map(block => <option key={block.id} value={block.id}>{blockLabel(block)}</option>)}</select></label>
          {capabilities.layout && <label>{t('Layout')}<select aria-label={t('Layout')} value={settings.layout ?? ''} onChange={(event) => edit((element) => setHtmlBlockLayout(element, event.target.value as HtmlLayout))}>
            <option value="" disabled>{t('Current layout')}</option><option value="single">{t('Single column')}</option><option value="two-columns">{t('Two columns')}</option><option value="three-columns">{t('Three columns')}</option>
            {capabilities.imageLayout && <><option value="image-left">{t('Image left')}</option><option value="image-right">{t('Image right')}</option></>}
          </select></label>}
          {hasSpacing && <label>{t('Spacing (px)')}<input key={`${selection!.id}-${settings.gap}`} aria-label={t('Spacing (px)')} type="number" min="0" max="160" step="1" defaultValue={settings.gap ?? selection!.gap} onBlur={(event) => {
            if (event.target.value !== '' && event.target.validity.valid) edit((element) => setHtmlBlockStyle(element, { gap: Number(event.target.value) }))
            else { setError('Enter spacing between 0 and 160 pixels.'); event.target.value = String(settings.gap ?? selection!.gap) }
          }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>}
          <label>{t('Block width')}<select aria-label={t('Block width')} value={settings.width} onChange={(event) => edit((element) => setHtmlBlockStyle(element, { width: event.target.value as HtmlBlockWidth }))}>
            <option value="auto">{t('Automatic')}</option><option value="full">{t('Full width')}</option><option value="wide">{t('Wide')}</option><option value="normal">{t('Reading width')}</option><option value="narrow">{t('Narrow')}</option>
          </select></label>
          <label>{t('Alignment')}<select aria-label={t('Alignment')} value={settings.align ?? (['center', 'right'].includes(selection!.align) ? selection!.align : 'left')} onChange={(event) => edit((element) => setHtmlBlockStyle(element, { align: event.target.value as HtmlBlockAlign }))}>
            <option value="left">{t('Left')}</option><option value="center">{t('Center')}</option><option value="right">{t('Right')}</option>
          </select></label>
          <label>{t('Font size (px)')}<input key={`${selection!.id}-${selected.style.fontSize}`} aria-label={t('Font size (px)')} type="number" min="6" max="240" defaultValue={selection!.fontSize} onBlur={(event) => {
            if (event.target.value && event.target.validity.valid && Number(event.target.value) !== selection!.fontSize) edit((element) => { element.style.setProperty('font-size', `${Number(event.target.value)}px`, 'important') })
          }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
          <label>{t('Padding (px)')}<input key={`${selection!.id}-${selected.style.padding}`} aria-label={t('Padding (px)')} type="number" min="0" max="240" defaultValue={selection!.padding} onBlur={(event) => {
            if (event.target.value && event.target.validity.valid && Number(event.target.value) !== selection!.padding) edit((element) => { element.style.setProperty('padding', `${Number(event.target.value)}px`, 'important') })
          }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
          <label>{t('Text color')}<input key={`${selection!.id}-${selected.style.color}`} type="color" aria-label={t('Text color')} defaultValue={colorHex(selection!.color)} onChange={(event) => {
            if (CSS.supports('color', event.target.value)) edit((element) => { element.style.setProperty('color', event.target.value, 'important') })
          }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
          <label>{t('Background color')}<input key={`${selection!.id}-${selected.style.backgroundColor}`} type="color" aria-label={t('Background color')} defaultValue={colorHex(selection!.background)} onChange={(event) => {
            if (CSS.supports('background-color', event.target.value)) edit((element) => { element.style.setProperty('background-color', event.target.value, 'important') })
          }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
          {capabilities.image && <div className="html-image-fields">
            <button type="button" className="toolbar-button html-replace-image" disabled={imageBusy} onClick={() => chooseImage(false)}><ImagePlus size={17} aria-hidden="true" />{t(imageBusy ? 'Reading image…' : 'Replace image')}</button>
            <label>{t('Image description')}<input key={`${selection!.id}-${settings.imageAlt}`} aria-label={t('Image description')} defaultValue={settings.imageAlt ?? ''} onBlur={(event) => {
              const alt = event.target.value
              if (alt !== settings.imageAlt) edit((element) => { getHtmlBlockImage(element)!.alt = alt })
            }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
          </div>}
        </div>
      </aside>}
    </div>
    <input ref={imageInputRef} className="visually-hidden-file" type="file" aria-label={t('Replace image')} accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp,image/svg+xml" disabled={imageBusy} onChange={(event) => {
      const file = event.target.files?.[0]
      if (!imageTargetRef.current && modelRef.current) imageTargetRef.current = { model: modelRef.current, element: selected ?? null }
      if (file) void readImage(file)
      event.currentTarget.value = ''
    }} />
  </section>
}
