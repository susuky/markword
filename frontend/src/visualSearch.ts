import { textChanges } from './textChanges'

const LEAF = 'p,h1,h2,h3,h4,h5,h6,li,pre,th,td,figcaption,summary,blockquote,dt,dd,[data-markword-edit-rich]'
const EXCLUDED = 'script,style,noscript,button,textarea,select,svg,math,[hidden],[aria-hidden="true"],.copy-code,.katex,.dynamic-source-block,.local-media,.footnote-ref,.footnote-backref,[data-markword-canvas-controls]'
type TextPart = { node: Text; from: number; to: number }

export interface VisualMatch {
  element: HTMLElement
  from: number
  to: number
  range: Range
  parts: TextPart[]
}

export interface VisualBookmark {
  element: HTMLElement
  tag: string
  anchor: [string, string] | null
  index: number
  text: string
  from: number
  to: number
}

function textOffset(element: HTMLElement, node: Node, offset: number) {
  const range = element.ownerDocument.createRange()
  range.selectNodeContents(element)
  range.setEnd(node, offset)
  return range.toString().length
}

export function findVisualMatches(root: HTMLElement, query: string, matchCase = false, acceptText?: (node: Text) => boolean): VisualMatch[] {
  if (!query) return []
  const document = root.ownerDocument
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const styles = new Map<Element, CSSStyleDeclaration>()
  const styleOf = (element: Element) => {
    let style = styles.get(element)
    if (!style) { style = document.defaultView!.getComputedStyle(element); styles.set(element, style) }
    return style
  }
  const hidden = (element: HTMLElement) => {
    const visibility = styleOf(element).visibility
    if (visibility === 'hidden' || visibility === 'collapse') return true
    for (let parent: HTMLElement | null = element; parent && root.contains(parent); parent = parent.parentElement) {
      if (styleOf(parent).display === 'none') return true
    }
    return false
  }
  const runs: { element: HTMLElement; text: string; nodes: { node: Text; start: number }[] }[] = []
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const parent = node.parentElement
    if (!node.length || !parent || parent.closest(EXCLUDED) || (acceptText && !acceptText(node)) || hidden(parent)) continue
    const element = parent.closest<HTMLElement>(LEAF) ?? root
    if (!root.contains(element)) continue
    let run = runs.at(-1)
    if (!run || run.element !== element) {
      run = { element, text: '', nodes: [] }
      runs.push(run)
    }
    run.nodes.push({ node, start: run.text.length })
    run.text += node.data
  }
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(escaped, matchCase ? 'gu' : 'giu')
  const matches: VisualMatch[] = []
  for (const run of runs) {
    for (const result of run.text.matchAll(pattern)) {
      const from = result.index!
      const to = from + result[0].length
      const parts = run.nodes.filter(({ node, start }) => start < to && start + node.length > from)
        .map(({ node, start }) => ({ node, from: Math.max(0, from - start), to: Math.min(node.length, to - start) }))
      if (!parts.length) continue
      const first = parts[0]
      const last = parts[parts.length - 1]
      const range = document.createRange()
      range.setStart(first.node, first.from)
      range.setEnd(last.node, last.to)
      matches.push({ element: run.element, from: textOffset(run.element, first.node, first.from),
        to: textOffset(run.element, last.node, last.to), range, parts })
    }
  }
  return matches
}

export function replaceVisualMatches(matches: VisualMatch[], replacement: string) {
  for (const match of [...matches].reverse()) {
    for (let index = match.parts.length - 1; index >= 0; index--) {
      const part = match.parts[index]
      part.node.replaceData(part.from, part.to - part.from, index === 0 ? replacement : '')
    }
  }
}

export function visualBookmark(root: HTMLElement, element: HTMLElement, from: number, to = from): VisualBookmark {
  const attribute = ['data-markword-edit-rich', 'data-source-start', 'data-markword-edit-block'].find(name => element.hasAttribute(name))
  return { element, tag: element.tagName.toLowerCase(), anchor: attribute ? [attribute, element.getAttribute(attribute)!] : null,
    index: Array.from(root.querySelectorAll(LEAF)).indexOf(element), text: element.textContent ?? '', from, to }
}

export function readVisualBookmark(root: HTMLElement): VisualBookmark | null {
  const selection = root.ownerDocument.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const parent = range.startContainer.nodeType === 1 ? range.startContainer as HTMLElement : range.startContainer.parentElement
  const element = parent?.closest<HTMLElement>(LEAF) ?? root
  if (!element.contains(range.endContainer)) return null
  return visualBookmark(root, element, textOffset(element, range.startContainer, range.startOffset), textOffset(element, range.endContainer, range.endOffset))
}

export function restoreVisualBookmark(root: HTMLElement, bookmark: VisualBookmark) {
  const element = root.contains(bookmark.element) ? bookmark.element
    : (bookmark.anchor ? root.querySelector<HTMLElement>(`${bookmark.tag}[${bookmark.anchor[0]}="${CSS.escape(bookmark.anchor[1])}"]`) : null)
      ?? root.querySelectorAll<HTMLElement>(LEAF)[bookmark.index]
  if (!element) return
  const text = element.textContent ?? ''
  const changes = textChanges(bookmark.text, text)
  const from = changes.mapPos(bookmark.from, 1)
  const to = changes.mapPos(bookmark.to, 1)
  const document = root.ownerDocument
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  range.selectNodeContents(element)
  range.collapse(true)
  let offset = 0
  let started = false
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const end = offset + node.length
    if (!started && from <= end) { range.setStart(node, Math.max(0, from - offset)); started = true }
    if (started && to <= end) { range.setEnd(node, Math.max(0, to - offset)); break }
    offset = end
  }
  const parent = range.startContainer.nodeType === 1 ? range.startContainer as HTMLElement : range.startContainer.parentElement
  const field = parent?.closest<HTMLElement>('[contenteditable="true"],[contenteditable="plaintext-only"],[data-markdown-edit-code]') ?? element
  if (!field.hasAttribute('tabindex') && !field.isContentEditable) field.tabIndex = -1
  field.focus({ preventScroll: true })
  document.getSelection()?.removeAllRanges()
  document.getSelection()?.addRange(range)
}

export function revealVisualMatch(match: VisualMatch) {
  let details = match.element.closest<HTMLDetailsElement>('details')
  while (details) { details.open = true; details = details.parentElement?.closest<HTMLDetailsElement>('details') ?? null }
  const parent = match.range.startContainer.parentElement
  ;(parent ?? match.element).scrollIntoView({ block: 'center', inline: 'nearest' })
}

type HighlightWindow = Window & {
  CSS: { highlights?: { set: (name: string, highlight: unknown) => void; delete: (name: string) => void } }
  Highlight?: new (...ranges: Range[]) => unknown
}

export function paintVisualMatches(root: HTMLElement, matches: VisualMatch[], active: number) {
  const document = root.ownerDocument
  const view = document.defaultView as HighlightWindow | null
  if (!view?.Highlight || !view.CSS.highlights) return () => {}
  const registry = view.CSS.highlights
  const style = document.createElement('style')
  style.dataset.markwordSearchStyle = ''
  style.textContent = '::highlight(markword-search){background:#ffe89b;color:#262626}::highlight(markword-search-current){background:#f7b84b;color:#181818;text-decoration:underline}'
  document.head.append(style)
  registry.set('markword-search', new view.Highlight(...matches.map(match => match.range)))
  registry.set('markword-search-current', new view.Highlight(...(matches[active] ? [matches[active].range] : [])))
  return () => { registry.delete('markword-search'); registry.delete('markword-search-current'); style.remove() }
}
