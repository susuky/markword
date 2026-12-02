import DOMPurify from 'dompurify'
import { textChanges } from './textChanges'
import { createHtmlEditingDocument, getHtmlBlockId, isEditableLink, ORIGIN_ATTRIBUTE, RICH_ATTRIBUTE } from './htmlEditing'

type Model = ReturnType<typeof createHtmlEditingDocument>
type Point = { id: string; offset: number }
export type HtmlRichBookmark = { from: Point; to: Point }
export type HtmlRichCommand = 'bold' | 'italic' | 'underline' | 'strike' | 'code' | 'highlight' | 'color' | 'link' | 'unlink' | 'clear' | 'block' | 'align' | 'selectAll'
export type HtmlTextSelection = { active: boolean; selected: boolean; bold: boolean; italic: boolean; underline: boolean; strike: boolean; code: boolean; highlight: boolean; color: string; link: string; block: string; align: string }
export const EMPTY_TEXT_SELECTION: HtmlTextSelection = { active: false, selected: false, bold: false, italic: false, underline: false, strike: false, code: false, highlight: false, color: '#262626', link: '', block: 'p', align: 'left' }

const HOST = `[${RICH_ATTRIBUTE}]`
const TEXT = '[data-markword-edit-text]'
const FILLER = '[data-markword-edit-break-placeholder]'
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,div,dt,dd'
const tags: Record<string, string> = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code', highlight: 'mark', link: 'a' }
const selectors: Record<string, string> = { bold: 'strong,b,[style*="font-weight"]', italic: 'em,i,[style*="font-style"]', underline: 'u,[style*="text-decoration"]', strike: 's,del,strike,[style*="text-decoration"]', code: 'code', highlight: 'mark,[style*="background"]', color: '[style*="color"],font[color]', link: 'a[href]' }
const styleProperties: Record<string, string[]> = { bold: ['font-weight'], italic: ['font-style'], underline: ['text-decoration', 'text-decoration-line'], strike: ['text-decoration', 'text-decoration-line'], highlight: ['background', 'background-color'], color: ['color'] }

// A logical character for each BR makes caret restoration work at soft breaks.
function textOf(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? ''
  if (node.nodeType === 1) {
    const element = node as Element
    if (element.matches(FILLER)) return ''
    if (element.tagName === 'BR') return '\n'
  }
  return Array.from(node.childNodes, textOf).join('')
}

function offsetAt(root: Node, node: Node, offset: number) {
  const range = root.ownerDocument!.createRange()
  range.selectNodeContents(root)
  try { range.setEnd(node, offset) } catch { return 0 }
  return textOf(range.cloneContents()).length
}

function pointAt(root: Node, offset: number, right = false): [Node, number] {
  let remaining = Math.max(0, offset)
  const visit = (node: Node): [Node, number] | null => {
    if (node.nodeType === 3) {
      const length = node.textContent?.length ?? 0
      if (remaining < length || remaining === length && !right) return [node, remaining]
      remaining -= length
      return null
    }
    if (node.nodeType === 1) {
      const element = node as Element
      if (element.matches(FILLER)) return null
      if (element.tagName === 'BR') {
        const parent = element.parentNode!
        const index = Array.from(parent.childNodes).indexOf(element)
        if (remaining === 0) return [parent, index]
        remaining -= 1
        if (remaining === 0) return [parent, index + 1]
        return null
      }
    }
    for (const child of node.childNodes) {
      const point = visit(child)
      if (point) return point
    }
    return null
  }
  return visit(root) ?? [root, root.childNodes.length]
}

function rangeFor(root: HTMLElement, start: number, end = start) {
  const range = root.ownerDocument.createRange()
  const a = pointAt(root, start)
  const b = pointAt(root, end)
  range.setStart(...a)
  range.setEnd(...b)
  return range
}

function hostOf(node: Node | null): HTMLElement | null {
  const element = node?.nodeType === 1 ? node as Element : node?.parentElement
  return element?.closest<HTMLElement>(HOST) ?? null
}

export function readHtmlRichSelection(document: Document): HtmlRichBookmark | null {
  const selection = document.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  const from = hostOf(range.startContainer)
  const to = hostOf(range.endContainer)
  if (!from || !to) return null
  return { from: { id: from.getAttribute(RICH_ATTRIBUTE)!, offset: offsetAt(from, range.startContainer, range.startOffset) }, to: { id: to.getAttribute(RICH_ATTRIBUTE)!, offset: offsetAt(to, range.endContainer, range.endOffset) } }
}

// Block IDs are assigned while parsing. Remote insertions can change those
// IDs, so follow each endpoint's paragraph and character position through the
// text change instead of restoring the old numeric ID.
export function remapHtmlRichSelection(document: Document, model: Model, bookmark: HtmlRichBookmark | null): HtmlRichBookmark | null {
  if (!bookmark) return null
  const previous = Array.from(document.querySelectorAll<HTMLElement>(HOST))
  const next = Array.from(model.richElements.entries())
  if (!next.length) return null
  const changes = textChanges(previous.map(textOf).join('\n'), next.map(([, root]) => textOf(root)).join('\n'))
  const mapPoint = (point: Point): Point | null => {
    const index = previous.findIndex(root => root.getAttribute(RICH_ATTRIBUTE) === point.id)
    if (index < 0) return null
    const start = previous.slice(0, index).reduce((position, root) => position + textOf(root).length + 1, 0)
    const anchor = changes.mapPos(start, 1)
    const cursor = changes.mapPos(start + point.offset, 1)
    let position = 0
    for (const [id, root] of next) {
      const length = textOf(root).length
      if (anchor <= position + length) return { id, offset: Math.max(0, Math.min(length, cursor - position)) }
      position += length + 1
    }
    const [id, root] = next[next.length - 1]
    return { id, offset: textOf(root).length }
  }
  const from = mapPoint(bookmark.from), to = mapPoint(bookmark.to)
  return from && to ? { from, to } : null
}

export function restoreHtmlRichSelection(document: Document, bookmark: HtmlRichBookmark) {
  const from = document.querySelector<HTMLElement>(`[${RICH_ATTRIBUTE}="${bookmark.from.id}"]`)
  const to = document.querySelector<HTMLElement>(`[${RICH_ATTRIBUTE}="${bookmark.to.id}"]`)
  if (!from || !to) return
  const start = pointAt(from, bookmark.from.offset)
  const end = pointAt(to, bookmark.to.offset)
  const field = (start[0].nodeType === 1 ? start[0] as Element : start[0].parentElement)?.closest<HTMLElement>(TEXT)
  if (from !== to) document.body.setAttribute('contenteditable', 'true')
  else document.body.removeAttribute('contenteditable')
  ;(field ?? from).focus({ preventScroll: true })
  const range = document.createRange()
  range.setStart(...start)
  range.setEnd(...end)
  document.getSelection()?.removeAllRanges()
  document.getSelection()?.addRange(range)
  if (bookmark.from.id === bookmark.to.id && bookmark.from.offset === bookmark.to.offset) {
    const element = start[0].nodeType === 1 ? start[0] as Element : start[0].parentElement
    element?.scrollIntoView({ block: 'nearest' })
  }
}

function collapsed(element: HTMLElement, offset: number): HtmlRichBookmark {
  const point = { id: getHtmlBlockId(element), offset }
  return { from: point, to: { ...point } }
}

function selectedRoots(model: Model, bookmark: HtmlRichBookmark) {
  const from = model.richElements.get(bookmark.from.id)
  const to = model.richElements.get(bookmark.to.id)
  if (!from || !to) return []
  return Array.from(model.richElements.values()).filter(element => element === from || element === to || !!(from.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) && !!(element.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING))
}

function unmark(fragment: DocumentFragment, command: string) {
  const selector = command === 'clear' ? 'strong,b,em,i,u,s,del,strike,code,mark,font,span' : selectors[command]
  if (!selector) return
  for (const element of fragment.querySelectorAll<HTMLElement>(selector)) {
    if (command === 'clear') {
      if (element.matches('strong,b,em,i,u,s,del,strike,code,mark,font')) element.replaceWith(...element.childNodes)
      else {
        for (const property of ['font-weight', 'font-style', 'text-decoration', 'text-decoration-line', 'background', 'background-color', 'color', 'font-size', 'font-family']) element.style.removeProperty(property)
        if (!element.style.length) element.removeAttribute('style')
        if (!element.attributes.length) element.replaceWith(...element.childNodes)
      }
    } else if (element.tagName.toLowerCase() === tags[command] || ({ bold: ['B'], italic: ['I'], strike: ['DEL', 'STRIKE'], color: ['FONT'], link: ['A'] }[command] ?? []).includes(element.tagName)) {
      element.replaceWith(...element.childNodes)
    } else {
      for (const property of styleProperties[command] ?? []) element.style.removeProperty(property)
      if (!element.style.length) element.removeAttribute('style')
      if (element.tagName === 'SPAN' && !element.attributes.length) element.replaceWith(...element.childNodes)
    }
  }
}

function cleanEmpty(element: HTMLElement) {
  element.querySelectorAll('strong,b,em,i,u,s,del,code,mark,span,a').forEach(child => {
    const styleOnly = Array.from(child.attributes).every(attribute => attribute.name === 'style') && Array.from((child as HTMLElement).style).every(property => ['color', 'background-color', 'font-weight', 'font-style', 'font-size', 'font-family', 'text-decoration', 'text-decoration-line'].includes(property))
    if (!child.textContent && !child.querySelector('br,img,input') && (!child.attributes.length || styleOnly)) child.remove()
  })
  element.normalize()
}

function partsAt(element: HTMLElement, from: number, to = from) {
  const before = element.ownerDocument.createRange()
  before.selectNodeContents(element)
  before.setEnd(...pointAt(element, from))
  const after = element.ownerDocument.createRange()
  after.selectNodeContents(element)
  after.setStart(...pointAt(element, to))
  return { before: before.cloneContents(), middle: rangeFor(element, from, to).cloneContents(), after: after.cloneContents() }
}

function syncHost(model: Model, host: HTMLElement) {
  const source = model.richElements.get(host.getAttribute(RICH_ATTRIBUTE)!)
  if (!source) return
  const copy = host.cloneNode(true) as HTMLElement
  // Restoring source attributes keeps imported inline handlers and CSS intact;
  // the editable preview itself remains sanitized and script-free.
  for (const child of copy.querySelectorAll<HTMLElement>(`[${ORIGIN_ATTRIBUTE}]`)) {
    const original = model.sourceElements.get(child.getAttribute(ORIGIN_ATTRIBUTE)!)
    // Preview URLs may be embedded or sanitized. Keep the current source URLs
    // when syncing nearby text, including explicit link/image replacements.
    // New links and pasted markup have no origin and use their own validation.
    if (original && child.tagName === original.tagName) {
      const urls = original.tagName === 'A' ? ['href'] : original.tagName === 'IMG' ? ['src', 'srcset'] : []
      for (const name of urls) {
        const value = original.getAttribute(name)
        if (value === null) child.removeAttribute(name)
        else child.setAttribute(name, value)
      }
    }
    for (const attribute of Array.from(original?.attributes ?? [])) {
      if (attribute.name.startsWith('on')) child.setAttribute(attribute.name, attribute.value)
    }
  }
  const liveControls = Array.from(host.querySelectorAll<HTMLInputElement>('input'))
  copy.querySelectorAll<HTMLInputElement>('input').forEach((control, index) => {
    if (['checkbox', 'radio'].includes(control.type)) control.toggleAttribute('checked', liveControls[index]?.checked ?? false)
  })
  copy.querySelectorAll(FILLER).forEach(element => element.remove())
  copy.querySelectorAll('markword-edit-text').forEach(element => element.replaceWith(...element.childNodes))
  for (const child of copy.querySelectorAll<HTMLElement>('*')) {
    const linkId = child.getAttribute('data-markword-edit-link')
    const controlId = child.getAttribute('data-markword-edit-control')
    const originId = child.getAttribute(ORIGIN_ATTRIBUTE)
    if (linkId !== null) model.links.set(linkId, child as HTMLAnchorElement)
    if (controlId !== null) model.controls.set(controlId, child as HTMLInputElement)
    if (originId !== null) {
      model.sourceElements.set(originId, child)
      if (model.elements.has(originId)) model.elements.set(originId, child)
    }
    for (const attribute of Array.from(child.attributes)) {
      if (attribute.name.startsWith('data-markword-edit-') || attribute.name === 'contenteditable') child.removeAttribute(attribute.name)
    }
  }
  source.replaceChildren(...Array.from(copy.childNodes))
}

function selectionState(document: Document, bookmark: HtmlRichBookmark | null): HtmlTextSelection {
  if (!bookmark) return EMPTY_TEXT_SELECTION
  const host = document.querySelector<HTMLElement>(`[${RICH_ATTRIBUTE}="${bookmark.from.id}"]`)
  if (!host) return EMPTY_TEXT_SELECTION
  const point = pointAt(host, bookmark.from.offset, bookmark.from.id !== bookmark.to.id || bookmark.from.offset !== bookmark.to.offset)
  let element = point[0].nodeType === 1 ? point[0] as HTMLElement : point[0].parentElement!
  if (element === host && host.querySelector(TEXT)) element = host.querySelector<HTMLElement>(TEXT)!
  const style = document.defaultView!.getComputedStyle(element)
  const selected = bookmark.from.id !== bookmark.to.id || bookmark.from.offset !== bookmark.to.offset
  const color = style.color.match(/\d+/g)?.slice(0, 3).map(value => Number(value).toString(16).padStart(2, '0')).join('')
  return {
    active: true, selected,
    bold: !!element.closest('strong,b') || Number.parseInt(style.fontWeight) >= 600,
    italic: !!element.closest('em,i') || style.fontStyle === 'italic',
    underline: !!element.closest('u') || style.textDecorationLine.includes('underline'),
    strike: !!element.closest('s,del,strike') || style.textDecorationLine.includes('line-through'),
    code: !!element.closest('code'),
    highlight: !!element.closest('mark') || Array.from(element.closest<HTMLElement>('[style*="background"]')?.style ?? []).some(property => property.startsWith('background')),
    color: color ? '#' + color : '#262626',
    link: element.closest('a')?.getAttribute('href') ?? '',
    block: host.tagName.toLowerCase(),
    align: document.defaultView!.getComputedStyle(host).textAlign === 'start' ? 'left' : document.defaultView!.getComputedStyle(host).textAlign,
  }
}

export function installHtmlRichText(document: Document, model: Model, options: {
  onInput: (target: HTMLElement) => void
  onCommit: (element: HTMLElement, bookmark: HtmlRichBookmark) => void
  onSelection: (selection: HtmlTextSelection) => void
  isComposing: () => boolean
}) {
  let bookmark: HtmlRichBookmark | null = null
  let state = EMPTY_TEXT_SELECTION
  let disposed = false
  let selecting = false
  let pointerHeld = false
  let selectionFrame: number | null = null
  let composingSelection: HtmlRichBookmark | null = null
  let compositionChangedStructure = false
  const update = () => {
    if (disposed) return
    const current = readHtmlRichSelection(document)
    if (current) bookmark = current
    if (!selecting && !options.isComposing() && document.body.hasAttribute('contenteditable') && (!current || current.from.id === current.to.id)) {
      const range = document.getSelection()?.rangeCount ? document.getSelection()!.getRangeAt(0).cloneRange() : null
      document.body.removeAttribute('contenteditable')
      if (range && current) {
        const host = document.querySelector<HTMLElement>(`[${RICH_ATTRIBUTE}="${current.from.id}"]`)
        host?.focus({ preventScroll: true })
        document.getSelection()?.removeAllRanges()
        document.getSelection()?.addRange(range)
      }
    }
    state = selectionState(document, bookmark)
    if (!pointerHeld && selectionFrame === null) options.onSelection(state)
  }
  const current = () => readHtmlRichSelection(document) ?? bookmark
  const commit = (element: HTMLElement, focus: HtmlRichBookmark) => {
    bookmark = focus
    options.onCommit(element, focus)
  }
  const stop = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
  const deleteSelection = (selection: HtmlRichBookmark): { element: HTMLElement; offset: number } | null => {
    const roots = selectedRoots(model, selection)
    if (!roots.length) return null
    const first = roots[0], last = roots[roots.length - 1]
    if (first === last) {
      rangeFor(first, selection.from.offset, selection.to.offset).deleteContents()
      cleanEmpty(first)
    } else {
      const prefix = partsAt(first, selection.from.offset).before
      const suffix = partsAt(last, selection.to.offset).after
      if (first.parentElement === last.parentElement && first.matches(BLOCKS) && last.matches(BLOCKS)) {
        let next = first.nextElementSibling
        while (next && next !== last) { const following = next.nextElementSibling; next.remove(); next = following }
        first.replaceChildren(prefix, suffix)
        last.remove()
      } else {
        first.replaceChildren(prefix)
        for (const middle of roots.slice(1, -1)) middle.replaceChildren()
        last.replaceChildren(suffix)
      }
      cleanEmpty(first)
    }
    return { element: first, offset: selection.from.offset }
  }

  const insertInline = (selection: HtmlRichBookmark, fragment: DocumentFragment) => {
    const length = textOf(fragment).length
    if (selection.from.id === selection.to.id) {
      const element = model.richElements.get(selection.from.id)
      if (!element) return
      const range = model.original.createRange()
      const selected = selection.from.offset !== selection.to.offset
      range.setStart(...pointAt(element, selection.from.offset, selected))
      range.setEnd(...pointAt(element, selection.to.offset))
      range.deleteContents()
      range.insertNode(fragment)
      cleanEmpty(element)
      commit(element, collapsed(element, selection.from.offset + length))
      return
    }
    const target = deleteSelection(selection)
    if (!target) return
    rangeFor(target.element, target.offset).insertNode(fragment)
    cleanEmpty(target.element)
    commit(target.element, collapsed(target.element, target.offset + length))
  }

  const insertBreak = (selection: HtmlRichBookmark) => {
    const fragment = model.original.createDocumentFragment()
    fragment.append(model.original.createElement('br'))
    insertInline(selection, fragment)
  }

  const paragraph = (selection: HtmlRichBookmark, lineBreak = false) => {
    const root = model.richElements.get(selection.from.id)
    if (!root) return
    if (lineBreak || root.matches('th,td,summary,figcaption')) { insertBreak(selection); return }
    const target = deleteSelection(selection)
    if (!target) return
    const { element, offset } = target
    if (element.tagName === 'LI' && !textOf(element).trim()) {
      const list = element.parentElement!
      const following = Array.from(list.children).slice(Array.from(list.children).indexOf(element) + 1)
      const nextList = list.cloneNode(false) as HTMLElement
      nextList.removeAttribute('id')
      nextList.append(...following)
      const next = model.original.createElement('p')
      list.after(next)
      if (nextList.children.length) next.after(nextList)
      element.remove()
      if (!list.children.length) list.remove()
      commit(next, collapsed(next, 0))
      return
    }
    const pieces = partsAt(element, offset)
    const next = model.original.createElement(element.tagName === 'LI' ? 'li' : 'p')
    if (element.matches('p,li,div,blockquote')) {
      for (const attribute of Array.from(element.attributes)) if (!['id'].includes(attribute.name)) next.setAttribute(attribute.name, attribute.value)
    } else if (element.style.textAlign) next.style.textAlign = element.style.textAlign
    if (element.matches('li') && element.querySelector(':scope > input[type=checkbox]')) {
      const checkbox = model.original.createElement('input')
      checkbox.type = 'checkbox'
      next.append(checkbox)
    }
    element.replaceChildren(pieces.before)
    next.append(pieces.after)
    element.after(next)
    cleanEmpty(element)
    cleanEmpty(next)
    commit(next, collapsed(next, 0))
  }

  const erase = (selection: HtmlRichBookmark, backward: boolean) => {
    if (selection.from.id !== selection.to.id || selection.from.offset !== selection.to.offset) {
      const target = deleteSelection(selection)
      if (target) commit(target.element, collapsed(target.element, target.offset))
      return true
    }
    const element = model.richElements.get(selection.from.id)
    if (!element || !element.matches(BLOCKS)) return false
    const length = textOf(element).length
    if (backward ? selection.from.offset !== 0 : selection.from.offset !== length) return false
    const neighbor = (backward ? element.previousElementSibling : element.nextElementSibling) as HTMLElement | null
    if (!neighbor?.matches(BLOCKS)) {
      if (backward && element.tagName === 'LI' && element.parentElement?.matches('ul,ol') && !element.previousElementSibling) {
        const list = element.parentElement
        const next = model.original.createElement('p')
        element.querySelector(':scope > input[type=checkbox]')?.remove()
        next.append(...element.childNodes)
        list.before(next)
        element.remove()
        if (!list.children.length) list.remove()
        commit(next, collapsed(next, 0))
        return true
      }
      return false
    }
    if ((element.tagName === 'LI') !== (neighbor.tagName === 'LI') || neighbor.querySelector('p,ul,ol,table,section,div')) return false
    const first = backward ? neighbor : element
    const second = backward ? element : neighbor
    const caret = textOf(first).length
    second.querySelector(':scope > input[type=checkbox]')?.remove()
    first.append(...second.childNodes)
    second.remove()
    cleanEmpty(first)
    commit(first, collapsed(first, caret))
    return true
  }

  const format = (command: HtmlRichCommand, value?: string) => {
    if (command === 'selectAll') {
      const roots = Array.from(model.richElements.values())
      if (!roots.length) return
      const all = { from: { id: getHtmlBlockId(roots[0]), offset: 0 }, to: { id: getHtmlBlockId(roots[roots.length - 1]), offset: textOf(roots[roots.length - 1]).length } }
      restoreHtmlRichSelection(document, all)
      bookmark = all
      update()
      return
    }
    const selection = current()
    if (!selection) return
    const roots = selectedRoots(model, selection)
    if (!roots.length) return
    if (command === 'block') {
      const allowed = ['p', 'h1', 'h2', 'h3', 'blockquote']
      if (!value || !allowed.includes(value)) return
      const replacements = new Map<HTMLElement, HTMLElement>()
      for (const root of roots) {
        if (!root.matches('p,h1,h2,h3,h4,h5,h6,blockquote,div')) continue
        const next = model.original.createElement(value)
        for (const attribute of Array.from(root.attributes)) next.setAttribute(attribute.name, attribute.value)
        next.append(...root.childNodes)
        root.replaceWith(next)
        replacements.set(root, next)
      }
      const first = replacements.get(roots[0]) ?? roots[0]
      const last = replacements.get(roots[roots.length - 1]) ?? roots[roots.length - 1]
      commit(first, { from: { id: getHtmlBlockId(first), offset: selection.from.offset }, to: { id: getHtmlBlockId(last), offset: selection.to.offset } })
      return
    }
    if (command === 'align') {
      if (!value || !['left', 'center', 'right', 'justify'].includes(value)) return
      roots.forEach(root => { root.style.textAlign = value })
      commit(roots[0], selection)
      return
    }
    if (command === 'link' && (!value || !isEditableLink(value))) return
    const isCollapsed = selection.from.id === selection.to.id && selection.from.offset === selection.to.offset
    if (isCollapsed) {
      restoreHtmlRichSelection(document, selection)
      const nativeCommands: Partial<Record<HtmlRichCommand, string>> = { bold: 'bold', italic: 'italic', underline: 'underline', strike: 'strikeThrough', highlight: 'hiliteColor', color: 'foreColor', clear: 'removeFormat', unlink: 'unlink' }
      const native = nativeCommands[command]
      if (native) {
        document.execCommand(native, false, command === 'highlight' ? value || '#fff1a8' : value)
        update()
        return
      }
      if (command === 'link' && value) {
        const fragment = model.original.createDocumentFragment()
        const anchor = model.original.createElement('a')
        anchor.href = value
        anchor.textContent = value
        fragment.append(anchor)
        insertInline(selection, fragment)
      }
      return
    }
    const remove = command === 'unlink' || command === 'clear' || (!!state[command as keyof HtmlTextSelection] && ['bold', 'italic', 'underline', 'strike', 'code', 'highlight'].includes(command) && !value)
    for (const root of roots) {
      const from = root === roots[0] ? selection.from.offset : 0
      const to = root === roots[roots.length - 1] ? selection.to.offset : textOf(root).length
      if (from === to) continue
      const pieces = partsAt(root, from, to)
      unmark(pieces.middle, command === 'unlink' ? 'link' : command)
      if (!remove) {
        const wrapper = model.original.createElement(tags[command] ?? 'span')
        if (command === 'highlight') wrapper.style.backgroundColor = value || '#fff1a8'
        if (command === 'color') wrapper.style.color = value || '#262626'
        if (command === 'link') wrapper.setAttribute('href', value!)
        wrapper.append(pieces.middle)
        pieces.middle.append(wrapper)
      }
      root.replaceChildren(pieces.before, pieces.middle, pieces.after)
      cleanEmpty(root)
    }
    commit(roots[0], selection)
  }

  const compositionStart = () => {
    const selection = current()
    composingSelection = selection && selection.from.id !== selection.to.id ? selection : null
  }
  const input = (event: Event) => {
    const target = event.target as HTMLElement
    const host = target.closest<HTMLElement>(HOST) ?? (target === document.body ? hostOf(document.getSelection()?.focusNode ?? null) : null)
    if (!host || target.matches('input,textarea,select')) return
    if (composingSelection) {
      deleteSelection(composingSelection)
      composingSelection = null
      compositionChangedStructure = true
    }
    syncHost(model, host)
    options.onInput(host)
    update()
    event.stopImmediatePropagation()
  }
  const navigate = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return false
    const selection = document.getSelection()
    const host = hostOf(selection?.focusNode ?? null)
    if (!host || !selection?.focusNode || host.closest('td,th') || (!selection.isCollapsed && !event.shiftKey)) return false
    const position = offsetAt(host, selection.focusNode, selection.focusOffset)
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown'
    const vertical = event.key === 'ArrowDown' || event.key === 'ArrowUp'
    const caret = document.createRange()
    caret.setStart(selection.focusNode, selection.focusOffset)
    caret.collapse(true)
    const box = caret.getBoundingClientRect()
    const bounds = host.getBoundingClientRect()
    const style = document.defaultView!.getComputedStyle(host)
    const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5
    if (vertical ? (forward ? box.bottom < bounds.bottom - line / 2 : box.top > bounds.top + line / 2) : (forward ? position < textOf(host).length : position > 0)) return false
    const hosts = Array.from(document.querySelectorAll<HTMLElement>(HOST))
    const next = hosts[hosts.indexOf(host) + (forward ? 1 : -1)]
    if (!next) return false
    let point = pointAt(next, forward ? 0 : textOf(next).length)
    if (vertical) {
      const rect = next.getBoundingClientRect()
      const hit = document.caretRangeFromPoint(Math.min(rect.right - 1, Math.max(rect.left + 1, box.x)), forward ? rect.top + Math.min(line / 2, rect.height / 2) : rect.bottom - Math.min(line / 2, rect.height / 2))
      if (hit && next.contains(hit.startContainer)) point = [hit.startContainer, hit.startOffset]
    }
    const anchorNode = selection.anchorNode!, anchorOffset = selection.anchorOffset
    if (event.shiftKey) {
      document.body.setAttribute('contenteditable', 'true')
      next.focus({ preventScroll: true })
      selection.setBaseAndExtent(anchorNode, anchorOffset, point[0], point[1])
    } else {
      const target = { id: next.getAttribute(RICH_ATTRIBUTE)!, offset: offsetAt(next, point[0], point[1]) }
      restoreHtmlRichSelection(document, { from: target, to: { ...target } })
    }
    next.scrollIntoView({ block: 'nearest' })
    update()
    return true
  }

  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229 || options.isComposing()) return
    const selection = current()
    if (!selection || (!(event.target as Element).closest(HOST) && event.target !== document.body)) return
    if (navigate(event)) { stop(event); return }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && selection.from.id === selection.to.id && selection.from.offset === 0 && selection.to.offset === textOf(model.richElements.get(selection.to.id)!).length) {
      stop(event)
      format('selectAll')
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && ['b', 'i', 'u'].includes(event.key.toLowerCase())) {
      stop(event)
      format(({ b: 'bold', i: 'italic', u: 'underline' } as const)[event.key.toLowerCase() as 'b' | 'i' | 'u'])
    } else if (event.key === 'Enter') {
      stop(event)
      paragraph(selection, event.shiftKey)
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey && ['Backspace', 'Delete'].includes(event.key) && erase(selection, event.key === 'Backspace')) stop(event)
  }
  const beforeInput = (event: InputEvent) => {
    if (event.isComposing || options.isComposing() || (!(event.target as Element).closest(HOST) && event.target !== document.body)) return
    const selection = current()
    if (!selection) return
    if (['insertParagraph', 'insertLineBreak'].includes(event.inputType)) {
      stop(event)
      paragraph(selection, event.inputType === 'insertLineBreak')
    } else if (['deleteContentBackward', 'deleteContentForward', 'deleteByCut'].includes(event.inputType)) {
      if (erase(selection, event.inputType !== 'deleteContentForward')) stop(event)
    } else if (event.inputType === 'insertText' && event.data !== null && (selection.from.id !== selection.to.id || selection.from.offset !== selection.to.offset)) {
      stop(event)
      const fragment = model.original.createDocumentFragment()
      fragment.append(model.original.createTextNode(event.data))
      insertInline(selection, fragment)
    } else if (['formatBold', 'formatItalic', 'formatUnderline', 'formatStrikeThrough'].includes(event.inputType)) {
      stop(event)
      format(({ formatBold: 'bold', formatItalic: 'italic', formatUnderline: 'underline', formatStrikeThrough: 'strike' } as const)[event.inputType as 'formatBold'])
    }
  }

  const paste = (event: ClipboardEvent) => {
    const target = event.target as HTMLElement
    if ((!target.closest(HOST) && target !== document.body) || !event.clipboardData) return
    const plain = event.clipboardData.getData('text/plain')
    if (target.closest('td,th') && /[\t\r\n]/.test(plain)) return
    const selection = current()
    if (!selection) return
    const html = event.clipboardData.getData('text/html')
    if (!plain && !html) return
    stop(event)
    const fragment = model.original.createDocumentFragment()
    if (html) {
      const safe = DOMPurify.sanitize(html, { ALLOWED_TAGS: ['p','div','h1','h2','h3','h4','h5','h6','strong','b','em','i','u','s','del','code','mark','span','a','br','ul','ol','li','blockquote','img','table','thead','tbody','tfoot','tr','th','td','caption','colgroup','col'], ALLOWED_ATTR: ['href','src','alt','style','title','rowspan','colspan','scope','width','height'], ALLOW_DATA_ATTR: false })
      const parsed = new DOMParser().parseFromString(safe, 'text/html')
      parsed.body.querySelectorAll<HTMLElement>('[style]').forEach(element => {
        const allowed = new Set(['color','background-color','font-weight','font-style','font-size','font-family','line-height','letter-spacing','word-spacing','text-decoration','text-decoration-line','text-align','width','min-width','max-width','height','border','border-top','border-right','border-bottom','border-left','border-collapse','border-spacing','padding','vertical-align'])
        for (const property of Array.from(element.style)) if (!allowed.has(property)) element.style.removeProperty(property)
        if (!element.style.length) element.removeAttribute('style')
      })
      parsed.body.querySelectorAll('a').forEach(anchor => { if (!isEditableLink(anchor.getAttribute('href') ?? '')) anchor.removeAttribute('href') })
      parsed.body.querySelectorAll('div').forEach(div => {
        const paragraph = parsed.createElement('p')
        if (div.getAttribute('style')) paragraph.setAttribute('style', div.getAttribute('style')!)
        paragraph.append(...div.childNodes)
        div.replaceWith(paragraph)
      })
      parsed.body.querySelectorAll<HTMLTableElement>('table').forEach(table => {
        if (!table.style.width) table.style.width = '100%'
        if (!table.style.borderCollapse) table.style.borderCollapse = 'collapse'
        table.querySelectorAll<HTMLElement>('td,th').forEach(cell => {
          if (!cell.style.border) cell.style.border = '1px solid #c8c8c8'
          if (!cell.style.padding) cell.style.padding = '.5em'
        })
      })
      fragment.append(...Array.from(parsed.body.childNodes).map(node => model.original.importNode(node, true)))
    } else {
      const lines = plain.replace(/\r\n?/g, '\n').split('\n')
      if (lines.length === 1) fragment.append(model.original.createTextNode(lines[0]))
      else for (const line of lines) { const paragraph = model.original.createElement('p'); paragraph.textContent = line; fragment.append(paragraph) }
    }
    const blocks = Array.from(fragment.children).some(element => element.matches('p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,table'))
    if (!blocks) { insertInline(selection, fragment); return }
    const result = deleteSelection(selection)
    if (!result) return
    const root = result.element
    if (root.matches('th,td,summary,figcaption')) {
      const text = model.original.createDocumentFragment()
      const lines = plain.split(/\r?\n/)
      lines.forEach((line, index) => { if (index) text.append(model.original.createElement('br')); text.append(model.original.createTextNode(line)) })
      rangeFor(root, result.offset).insertNode(text)
      commit(root, collapsed(root, result.offset + plain.length))
      return
    }
    const pieces = partsAt(root, result.offset)
    const incoming: HTMLElement[] = []
    let inline = model.original.createElement('p')
    for (const node of Array.from(fragment.childNodes)) {
      if (node.nodeType === 1 && (node as Element).matches('p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,table')) {
        if (inline.childNodes.length) { incoming.push(inline); inline = model.original.createElement('p') }
        incoming.push(node as HTMLElement)
      } else if (node.nodeType !== 3 || node.textContent?.trim()) inline.append(node)
    }
    if (inline.childNodes.length) incoming.push(inline)
    if (!incoming.length) return
    root.replaceChildren(pieces.before)
    const first = incoming[0]
    if (first.matches('p,h1,h2,h3,h4,h5,h6')) {
      if (first.style.length) {
        if (!textOf(root) && !pieces.after.textContent) {
          for (const property of Array.from(first.style)) root.style.setProperty(property, first.style.getPropertyValue(property))
        } else {
          const styled = model.original.createElement('span')
          for (const property of ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'color', 'background-color', 'letter-spacing', 'word-spacing', 'text-decoration', 'text-decoration-line']) {
            const value = first.style.getPropertyValue(property)
            if (value) styled.style.setProperty(property, value)
          }
          if (styled.style.length) { styled.append(...first.childNodes); first.append(styled) }
        }
      }
      root.append(...first.childNodes)
      incoming.shift()
    }
    let last = root
    for (const block of incoming) {
      if (root.tagName === 'LI' && !block.matches('ul,ol')) {
        const item = model.original.createElement('li')
        item.append(...block.childNodes)
        last.after(item)
        last = item
      } else { last.after(block); last = block }
    }
    let caret = textOf(last).length
    if (last.matches('ul,ol,blockquote,table')) {
      const tail = model.original.createElement('p')
      tail.append(pieces.after)
      last.after(tail)
      last = tail
      caret = 0
    } else last.append(pieces.after)
    cleanEmpty(root)
    commit(last, collapsed(last, caret))
  }

  const clipboard = (event: ClipboardEvent) => {
    const selection = current()
    if (!selection || !event.clipboardData || selection.from.id === selection.to.id && selection.from.offset === selection.to.offset) return
    const roots = selectedRoots(model, selection)
    if (!roots.length) return
    const container = model.original.createElement('div')
    roots.forEach((root, index) => {
      const from = index === 0 ? selection.from.offset : 0
      const to = index === roots.length - 1 ? selection.to.offset : textOf(root).length
      const fragment = rangeFor(root, from, to).cloneContents()
      if (roots.length === 1) container.append(fragment)
      else { const paragraph = model.original.createElement('p'); paragraph.append(fragment); container.append(paragraph) }
    })
    event.clipboardData.setData('text/html', container.innerHTML)
    event.clipboardData.setData('text/plain', roots.map((root, index) => textOf(root).slice(index === 0 ? selection.from.offset : 0, index === roots.length - 1 ? selection.to.offset : undefined)).join('\n'))
    stop(event)
    if (event.type === 'cut') {
      const result = deleteSelection(selection)
      if (result) commit(result.element, collapsed(result.element, result.offset))
    }
  }

  // One temporary editing root lets the browser select across paragraphs.
  // Keep it while a cross-paragraph range is selected; a collapsed caret
  // returns to its leaf host before the next ordinary typing operation.
  const pointerHold = (event: PointerEvent) => { if (event.button === 0) pointerHeld = true }
  const pointerDown = (event: MouseEvent) => {
    if (event.button !== 0) return
    pointerHeld = true
    if (event.defaultPrevented) return
    const host = (event.target as Element).closest<HTMLElement>(HOST)
    if (!host || host.closest('td,th') || (event.target as Element).closest('a,button,input,textarea,select')) return
    selecting = true
    document.body.setAttribute('contenteditable', 'true')
  }
  const pointerUp = () => {
    if (!pointerHeld && !selecting) return
    pointerHeld = false
    selecting = false
    if (selectionFrame !== null) document.defaultView!.cancelAnimationFrame(selectionFrame)
    // Revealing mobile formatting tools must wait until the click reaches its
    // original target; moving the iframe between press and release changes it.
    selectionFrame = document.defaultView!.requestAnimationFrame(() => {
      selectionFrame = null
      update()
    })
    update()
  }
  const outerDocument = document.defaultView?.frameElement?.ownerDocument
  document.addEventListener('pointerdown', pointerHold, true)
  document.addEventListener('pointerup', pointerUp, true)
  document.addEventListener('mousedown', pointerDown, true)
  document.addEventListener('mouseup', pointerUp, true)
  document.addEventListener('pointercancel', pointerUp, true)
  outerDocument?.addEventListener('mouseup', pointerUp, true)
  document.addEventListener('compositionstart', compositionStart, true)
  document.addEventListener('input', input, true)
  document.addEventListener('keydown', keydown, true)
  document.addEventListener('beforeinput', beforeInput, true)
  document.addEventListener('paste', paste, true)
  document.addEventListener('copy', clipboard, true)
  document.addEventListener('cut', clipboard, true)
  document.addEventListener('selectionchange', update)
  document.addEventListener('focusin', update)
  update()
  return {
    format,
    sync(hosts: HTMLElement[]) {
      for (const host of new Set(hosts)) syncHost(model, host)
    },
    finishComposition() {
      composingSelection = null
      if (compositionChangedStructure) return true
      update()
      return false
    },
    dispose() {
      disposed = true
      if (selectionFrame !== null) document.defaultView!.cancelAnimationFrame(selectionFrame)
      document.body.removeAttribute('contenteditable')
      document.removeEventListener('pointerdown', pointerHold, true)
      document.removeEventListener('pointerup', pointerUp, true)
      document.removeEventListener('mousedown', pointerDown, true)
      document.removeEventListener('mouseup', pointerUp, true)
      document.removeEventListener('pointercancel', pointerUp, true)
      outerDocument?.removeEventListener('mouseup', pointerUp, true)
      document.removeEventListener('compositionstart', compositionStart, true)
      document.removeEventListener('input', input, true)
      document.removeEventListener('keydown', keydown, true)
      document.removeEventListener('beforeinput', beforeInput, true)
      document.removeEventListener('paste', paste, true)
      document.removeEventListener('copy', clipboard, true)
      document.removeEventListener('cut', clipboard, true)
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('focusin', update)
    },
  }
}
