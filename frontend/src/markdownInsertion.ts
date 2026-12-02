import { htmlToMarkdown } from './htmlToMarkdown'
import { lineOffsets, rootBlock, type BlockChange } from './markdownBlocks'

/** Insert a standalone Markdown block at a source selection. */
export function markdownBlockInsertion(source: string, from: number, to: number, content: string, cursorOffset?: number) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const before = source.slice(0, from), after = source.slice(to)
  const text = content.replace(/\r?\n/g, newline)
  const trailing = (value: string) => (value.match(/(?:\r?\n)*$/)?.[0].match(/\n/g) ?? []).length
  const leading = (value: string) => (value.match(/^(?:\r?\n)*/)?.[0].match(/\n/g) ?? []).length
  const prefix = before ? newline.repeat(Math.max(0, 2 - trailing(before) - leading(text))) : ''
  const suffix = newline.repeat(Math.max(0, 2 - trailing(text) - leading(after)))
  const insert = prefix + text + suffix
  const cursor = cursorOffset === undefined
    ? from + insert.length + newline.length * Math.min(leading(after), Math.max(0, 2 - trailing(text) - trailing(suffix)))
    : from + prefix.length + content.slice(0, cursorOffset).replace(/\r?\n/g, newline).length
  return { source: before + insert + after, from, to, insert, cursor }
}

export function readMarkdownInsertionRange(root: HTMLElement) {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  return root.contains(range.startContainer) && root.contains(range.endContainer) ? range.cloneRange() : null
}

function rangeBlock(root: HTMLElement, container: Node, offset: number, end: boolean) {
  const node = container instanceof Element ? container.childNodes[offset - (end ? 1 : 0)] ?? container : container
  return rootBlock(root, node instanceof Element ? node : node.parentElement)
}

function blockBounds(root: HTMLElement, source: string, block: HTMLElement | null) {
  const anchor = block?.matches('[data-source-start]') ? block : block?.querySelector<HTMLElement>('[data-source-start]')
  if (!block || !anchor || !root.contains(block)) return null
  const starts = lineOffsets(source)
  const from = starts[Number(anchor.dataset.sourceStart) - 1] ?? source.length
  const to = block.hasAttribute('data-markdown-virtual') ? from : starts[Number(anchor.dataset.sourceEnd)] ?? source.length
  return { from, to }
}

function partialBlock(block: HTMLElement, range: Range, before: boolean) {
  const part = document.createRange()
  part.selectNodeContents(block)
  if (before) part.setEnd(range.startContainer, range.startOffset)
  else part.setStart(range.endContainer, range.endOffset)
  const copy = block.cloneNode(false) as HTMLElement
  copy.append(part.cloneContents())
  copy.querySelectorAll('button, [data-markdown-code-input], .footnote-backref').forEach(element => element.remove())
  copy.querySelectorAll<HTMLElement>('[data-asset-path]').forEach(element => {
    element.setAttribute(element.matches('a') ? 'href' : 'src', element.dataset.assetPath!)
  })
  const container = document.createElement('div')
  container.append(copy)
  return htmlToMarkdown(container, true)
}

/** Split only the selected blocks, keeping the image separate from editable prose. */
export function insertMarkdownAtRange(root: HTMLElement, source: string, content: string, range: Range | null, target?: HTMLElement | null): BlockChange {
  const start = range?.startContainer
  const summary = (start instanceof Element ? start : start?.parentElement)?.closest<HTMLElement>('summary') ?? target?.closest<HTMLElement>('summary')
  const details = summary?.parentElement
  const titleBounds = summary && details?.matches('details') ? blockBounds(root, source, summary) : null
  if (titleBounds && details) {
    // A toggle title is one structural line. Insert into its content instead of
    // splitting <summary> or separating it from the opening <details> line.
    const change = markdownBlockInsertion(source, titleBounds.to, titleBounds.to, content)
    const line = change.source.slice(0, change.cursor).split('\n').length
    let next = change.source
    if (!details.hasAttribute('open')) {
      const from = lineOffsets(next)[Number(details.dataset.sourceStart) - 1]
      if (from !== undefined) {
        const end = next.indexOf('\n', from)
        const to = end < 0 ? next.length : end
        next = next.slice(0, from) + next.slice(from, to).replace('<details>', '<details open>') + next.slice(to)
      }
    }
    return { source: next, line }
  }
  if (range && root.contains(range.startContainer) && root.contains(range.endContainer)) {
    const first = rangeBlock(root, range.startContainer, range.startOffset, false)
    const last = rangeBlock(root, range.endContainer, range.endOffset, true)
    const start = blockBounds(root, source, first), end = blockBounds(root, source, last)
    if (first && last && start && end) {
      const before = partialBlock(first, range, true), after = partialBlock(last, range, false)
      const prefix = before ? before + '\n\n' : ''
      const body = prefix + content + '\n\n' + after
      const change = markdownBlockInsertion(source, start.from, end.to, body, prefix.length + content.length + 2)
      return { source: change.source, line: change.source.slice(0, change.cursor).split('\n').length }
    }
  }
  const position = blockBounds(root, source, target ?? null)?.to ?? source.length
  const change = markdownBlockInsertion(source, position, position, content)
  return { source: change.source, line: change.source.slice(0, change.cursor).split('\n').length }
}
