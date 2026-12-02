import { htmlToMarkdown, summaryToMarkdown } from './htmlToMarkdown'
import { renderMarkdown } from './markdown'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { tableAtPosition, tableMarkdown } from './tableEditing'

const TEXT_SELECTOR = '[data-markdown-edit-text]'
// Keep generated content and its source intact. Tables have their own editor.
const PROTECTED = 'table, img, video, audio, .dynamic-source-block, .footnote-ref, .local-asset-link'

export function protectedMarkdownBlocks(root: HTMLElement) {
  return Array.from(root.querySelectorAll(':scope > *, .markdown-toggle-content > *')).filter((element): element is HTMLElement => element instanceof HTMLElement
    && element.hasAttribute('data-source-start') && !element.matches('table')
    && !element.matches('details')
    && (element.matches(PROTECTED) || Boolean(element.querySelector(PROTECTED))))
}

export function editableCodeText(code: HTMLElement) {
  return code.parentElement?.querySelector<HTMLTextAreaElement>('[data-markdown-code-input]')?.value ?? code.textContent ?? ''
}

function fencedCode(previous: string, value: string) {
  const opening = previous.match(/^([ ]{0,3})(`{3,}|~{3,})([^\r\n]*)\r?\n/)
  if (!opening) return null
  const [, indent, marker, info] = opening
  let length = marker.length
  // A pasted fence must remain code, never close the block early.
  for (const match of value.matchAll(new RegExp(`${marker[0]}{3,}`, 'g'))) length = Math.max(length, match[0].length + 1)
  const fence = marker[0].repeat(length)
  const content = value && !value.endsWith('\n') ? value + '\n' : value
  const result = `${indent}${fence}${info}\n${content.replace(/^(?=.)/gm, indent)}${indent}${fence}`
  return previous.includes('\r\n') ? result.replaceAll('\n', '\r\n') : result
}

function anchorGroups(anchors: HTMLElement[]) {
  const keys = new Map<HTMLElement, string>()
  const groups = new Map<string, HTMLElement[]>()
  for (const anchor of anchors) {
    const parent = anchor.parentElement?.closest<HTMLElement>('[data-source-start]')
    const key = `${parent ? keys.get(parent) ?? '' : ''}/${anchor.tagName}`
    const group = groups.get(key) ?? []
    keys.set(anchor, `${key}:${group.length}`)
    group.push(anchor)
    groups.set(key, group)
  }
  return groups
}

export function prepareMarkdownEditing(root: HTMLElement, initialSource: string, codeLabel: string) {
  let source = initialSource
  const starts = [0]
  for (let index = 0; index < source.length; index++) if (source[index] === '\n') starts.push(index + 1)
  // Reference definitions are invisible in the DOM and can serve links in other blocks.
  const elements = Array.from(root.querySelectorAll(':scope > *, .markdown-toggle-content > *, details > summary')).filter((element): element is HTMLElement =>
    element instanceof HTMLElement && element.matches('p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote, pre, summary')
    && element.hasAttribute('data-source-start') && !element.querySelector(PROTECTED),
  )
  const blocks = elements.filter((element) => !elements.some((parent) => parent !== element && parent.contains(element))).map((element) => ({
    element,
    from: starts[Number(element.dataset.sourceStart) - 1] ?? source.length,
    to: element.hasAttribute('data-markdown-virtual') ? starts[Number(element.dataset.sourceStart) - 1] ?? source.length : starts[Number(element.dataset.sourceEnd)] ?? source.length,
  })).filter((block) => !/^[ \t]*(?:>[ \t]*)*(?:[-+*]\s+|\d+[.)]\s+)?\[[^\]\n]+\]:/m.test(source.slice(block.from, block.to))).sort((a, b) => a.from - b.from)

  for (const { element } of blocks) {
    element.querySelectorAll<HTMLElement>('pre > code').forEach((code) => {
      code.dataset.markdownEditCode = ''
      code.tabIndex = 0
      code.setAttribute('role', 'button')
      code.setAttribute('aria-label', codeLabel)
    })
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const texts: Text[] = []
    while (walker.nextNode()) {
      const text = walker.currentNode as Text
      if (text.textContent?.trim() && !text.parentElement?.closest('pre, button')) texts.push(text)
    }
    const leaves = [element, ...element.querySelectorAll<HTMLElement>('p, li, h1, h2, h3, h4, h5, h6, summary')]
    for (const leaf of leaves) {
      if (!leaf.matches('p, li, h1, h2, h3, h4, h5, h6, summary') || leaf.querySelector(':scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6')) continue
      // A new list item can have children but still needs its own blank writing line.
      if (Array.from(leaf.childNodes).some((node) => !(node instanceof HTMLElement && node.matches('ul, ol')) && node.textContent?.trim())) continue
      const text = document.createTextNode(''); leaf.insertBefore(text, leaf.querySelector(':scope > ul, :scope > ol')); texts.push(text)
    }
    for (const text of texts) {
      const editable = document.createElement('markword-md-text')
      editable.dataset.markdownEditText = ''
      editable.contentEditable = 'plaintext-only'
      editable.textContent = text.textContent
      text.replaceWith(editable)
    }
    element.querySelectorAll<HTMLInputElement>('.task-list-checkbox').forEach((checkbox) => { checkbox.disabled = false })
  }

  const model = {
    contains(element: Element) { return blocks.some((block) => block.element.contains(element)) },
    update(target: Element, onChange: (next: string, previous: string) => boolean) {
      const index = blocks.findIndex((block) => block.element.contains(target))
      if (index < 0) return false
      const block = blocks[index]
      const clone = block.element.cloneNode(true) as HTMLElement
      clone.querySelectorAll('.copy-code').forEach((button) => button.remove())
      const codes = block.element.querySelectorAll<HTMLElement>('[data-markdown-edit-code]')
      clone.querySelectorAll<HTMLElement>('[data-markdown-edit-code]').forEach((code, codeIndex) => {
        code.textContent = editableCodeText(codes[codeIndex])
        code.hidden = false
      })
      clone.querySelectorAll('[data-markdown-code-input]').forEach((input) => input.remove())
      const container = document.createElement('div')
      container.append(clone)
      const previous = source.slice(block.from, block.to)
      const converted = block.element.matches('summary') ? summaryToMarkdown(clone, true)
        : (block.element.matches('pre') && codes[0] ? fencedCode(previous, editableCodeText(codes[0])) : null) ?? htmlToMarkdown(container, true)
      const replacement = converted + (previous.match(/(?:\r?\n[ \t]*)+$/)?.[0] ?? '')
      const next = source.slice(0, block.from) + replacement + source.slice(block.to)
      if (!onChange(next, source)) return false
      block.element.removeAttribute('data-markdown-virtual')
      const delta = replacement.length - previous.length
      const lineDelta = replacement.split('\n').length - previous.split('\n').length
      const endLine = Number(block.element.dataset.sourceEnd)
      // The live DOM stays mounted for the caret. Keep later tables and scroll anchors current.
      root.querySelectorAll<HTMLElement>('[data-source-start]').forEach((anchor) => {
        const start = Number(anchor.dataset.sourceStart)
        const end = Number(anchor.dataset.sourceEnd)
        if (start > endLine) anchor.dataset.sourceStart = String(start + lineDelta)
        if (end >= endLine) anchor.dataset.sourceEnd = String(end + lineDelta)
      })
      if (!block.element.matches('summary')) {
        const parsed = document.createElement('div')
        parsed.innerHTML = renderMarkdown(replacement)
        const originalAnchors = [block.element, ...block.element.querySelectorAll<HTMLElement>('[data-source-start]')]
        const updatedAnchors = Array.from(parsed.querySelectorAll<HTMLElement>('[data-source-start]'))
        // Typing into an empty loose item can add a paragraph wrapper. Match
        // ranges within each parent so that other items still move their own source.
        const originalGroups = anchorGroups(originalAnchors)
        const updatedGroups = anchorGroups(updatedAnchors)
        const originalSet = new Set(originalAnchors)
        const matched = new Set<HTMLElement>()
        const startLine = source.slice(0, block.from).split('\n').length
        for (const [key, anchors] of originalGroups) {
          const parent = anchors[0].parentElement?.closest<HTMLElement>('[data-source-start]')
          if (parent && originalSet.has(parent) && !matched.has(parent)) continue
          const updated = updatedGroups.get(key)
          if (anchors.length !== updated?.length) continue
          anchors.forEach((anchor, anchorIndex) => {
            anchor.dataset.sourceStart = String(startLine + Number(updated[anchorIndex].dataset.sourceStart) - 1)
            anchor.dataset.sourceEnd = String(startLine + Number(updated[anchorIndex].dataset.sourceEnd) - 1)
            matched.add(anchor)
          })
        }
      }
      root.querySelectorAll<HTMLElement>('.preview-table').forEach((wrapper) => {
        const button = wrapper.querySelector<HTMLElement>('[data-table-line]')
        if (button) button.dataset.tableLine = wrapper.querySelector<HTMLElement>('table')?.dataset.sourceStart
      })
      block.to += delta
      blocks.slice(index + 1).forEach((later) => { later.from += delta; later.to += delta })
      source = next
      return true
    },
    updateMany(targets: Element[], onChange: (next: string, previous: string) => boolean): boolean {
      const previous = source
      const changed = blocks.filter(block => targets.some(target => block.element.contains(target)))
      for (const block of changed) model.update(block.element, () => true)
      const extras = new Set<HTMLElement>()
      for (const target of targets) {
        if (changed.some(block => block.element.contains(target))) continue
        const table = target.closest<HTMLElement>('table[data-source-start]')
        if (table) { extras.add(table); continue }
        let element = target.closest<HTMLElement>('[data-source-start]')
        if (!element) continue
        let parent = element.parentElement?.closest<HTMLElement>('[data-source-start]')
        while (parent && root.contains(parent) && parent.matches('p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,pre,table')) {
          element = parent
          parent = element.parentElement?.closest<HTMLElement>('[data-source-start]')
        }
        extras.add(element)
      }
      const offsets = [0]
      for (let index = 0; index < source.length; index++) if (source[index] === '\n') offsets.push(index + 1)
      const replacements: { from: number; to: number; insert: string }[] = []
      for (const element of extras) {
        if ([...extras].some(parent => parent !== element && parent.contains(element))) continue
        const from = offsets[Number(element.dataset.sourceStart) - 1] ?? source.length
        if (element.matches('table')) {
          const table = element as HTMLTableElement
          const edit = tableAtPosition(EditorState.create({ doc: source, extensions: [markdown({ base: markdownLanguage })] }), from)
          if (!edit) continue
          const cells = new Set(targets.filter(target => table.contains(target)).map(target => target.closest('th,td')).filter((cell): cell is HTMLTableCellElement => Boolean(cell)))
          for (const cell of cells) {
            const row = Array.from(table.rows).indexOf(cell.parentElement as HTMLTableRowElement)
            if (row < 0 || !edit.data.rows[row]) continue
            const content = document.createElement('div')
            content.innerHTML = cell.innerHTML
            edit.data.rows[row][cell.cellIndex] = htmlToMarkdown(content, true)
          }
          const insert = tableMarkdown(edit.data, edit.prefix, edit.continuation)
          replacements.push({ from: edit.from, to: edit.to, insert: source.includes('\r\n') ? insert.replaceAll('\n', '\r\n') : insert })
          continue
        }
        const to = offsets[Number(element.dataset.sourceEnd)] ?? source.length
        const clone = element.cloneNode(true) as HTMLElement
        clone.querySelectorAll('button,[data-markdown-code-input],.footnote-backref').forEach(control => control.remove())
        clone.querySelectorAll<HTMLElement>('[data-asset-path]').forEach(asset => {
          asset.setAttribute(asset.matches('a') ? 'href' : 'src', asset.dataset.assetPath!)
        })
        const container = document.createElement('div')
        container.append(clone)
        const original = source.slice(from, to)
        const footnote = original.match(/^([ \t]*\[\^[^\]\n]+\]:[ \t]*)/)
        if (footnote) container.replaceChildren(...clone.childNodes)
        const converted = footnote ? footnote[1] + htmlToMarkdown(container, true).replace(/\n/g, '\n    ') : element.matches('summary') ? summaryToMarkdown(clone, true)
          : element.matches('pre') ? fencedCode(original, clone.querySelector('code')?.textContent ?? '') ?? htmlToMarkdown(container, true)
            : htmlToMarkdown(container, true)
        const definitions = footnote ? '' : original.match(/^[ \t]*(?:>[ \t]*)*\[[^\]\n]+\]:[^\n]*(?:\r?\n|$)/gm)?.join('') ?? ''
        replacements.push({ from, to, insert: converted + (definitions ? '\n\n' + definitions : '') + (original.match(/(?:\r?\n[ \t]*)+$/)?.[0] ?? '') })
      }
      for (const edit of replacements.sort((a, b) => b.from - a.from)) source = source.slice(0, edit.from) + edit.insert + source.slice(edit.to)
      return onChange(source, previous)
    },
    dispose() {
      root.querySelectorAll(TEXT_SELECTOR).forEach((element) => element.replaceWith(...element.childNodes))
      root.querySelectorAll('[data-markdown-edit-code]').forEach((code) => {
        for (const attribute of ['data-markdown-edit-code', 'tabindex', 'role', 'aria-label', 'hidden']) code.removeAttribute(attribute)
      })
      root.querySelectorAll('[data-markdown-code-input]').forEach((input) => input.remove())
      root.querySelectorAll<HTMLInputElement>('.task-list-checkbox').forEach((checkbox) => { checkbox.disabled = true })
    },
  }
  return model
}
