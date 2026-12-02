import { cellPoint, insertTableRow, pasteTableCells, tableBounds, tableGrid, type TablePoint, type TableRange } from './htmlTables'
const BLOCK = 'data-markword-edit-block'
export interface TableSelection { id: string; range: TableRange }
export interface TableBookmark { id: string; point: TablePoint }
export function focusTableCell(document: Document, bookmark: TableBookmark) {
  const table = document.querySelector<HTMLTableElement>('table[' + BLOCK + '="' + bookmark.id + '"]')
  if (!table) return
  const cell = tableGrid(table).grid[bookmark.point.row]?.[bookmark.point.column]?.cell
  const host = cell?.matches('[data-markword-edit-rich]') ? cell : cell?.querySelector<HTMLElement>('[data-markword-edit-rich], [data-markword-edit-text]')
  if (!host) return
  host.focus()
  const range = document.createRange()
  range.selectNodeContents(host)
  range.collapse(true)
  const selection = document.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  host.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
export function paintTableSelection(document: Document, selection: TableSelection | null) {
  document.querySelectorAll('[data-markword-cell-selected]').forEach(cell => cell.removeAttribute('data-markword-cell-selected'))
  if (!selection) return
  const table = document.querySelector<HTMLTableElement>('table[' + BLOCK + '="' + selection.id + '"]')
  if (!table) return
  const bounds = tableBounds(table, selection.range)
  const { grid } = tableGrid(table)
  for (let y = bounds.top; y <= bounds.bottom; y++) for (let x = bounds.left; x <= bounds.right; x++) grid[y]?.[x]?.cell.setAttribute('data-markword-cell-selected', '')
}
export function installHtmlTableInteraction(document: Document, elements: Map<string, HTMLElement>, callbacks: {
  selection: () => TableSelection | null
  selecting: () => boolean
  onSelection: (value: TableSelection) => void
  commit: (table: HTMLTableElement, focus?: TablePoint) => void
}) {
  const style = document.createElement('style')
  style.textContent = '[data-markword-cell-selected]{outline:2px solid #167469;outline-offset:-2px}'
  document.head.append(style)
  const locate = (target: EventTarget | null) => {
    const cell = (target as HTMLElement | null)?.closest<HTMLTableCellElement>('td,th')
    const table = cell?.closest<HTMLTableElement>('table')
    if (!cell || !table || table.closest('[data-markword-visual]')) return null
    const id = table.getAttribute(BLOCK)
    const source = id ? elements.get(id) as HTMLTableElement | undefined : undefined
    const point = cellPoint(table, cell)
    return source && id && point ? { source, table, cell, point, id } : null
  }
  const click = (event: MouseEvent) => {
    const found = locate(event.target)
    if (!found) return
    const current = callbacks.selection()
    const extend = (event.shiftKey || callbacks.selecting()) && current?.id === found.id
    const next = { id: found.id, range: { start: extend ? current.range.start : found.point, end: found.point } }
    callbacks.onSelection(next)
    if (extend) { event.preventDefault(); document.getSelection()?.removeAllRanges() }
    paintTableSelection(document, extend ? next : null)
  }
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || event.isComposing) return
    const found = locate(event.target)
    if (!found) return
    const { cells } = tableGrid(found.table)
    const index = cells.findIndex(slot => slot.cell === found.cell)
    const next = cells[index + (event.shiftKey ? -1 : 1)]
    if (!next && event.shiftKey) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (next) {
      const point = { row: next.row, column: next.column }
      callbacks.onSelection({ id: found.id, range: { start: point, end: point } })
      focusTableCell(document, { id: found.id, point })
    } else {
      const point = { row: found.source.rows.length, column: 0 }
      insertTableRow(found.source, point.row)
      callbacks.commit(found.source, point)
    }
  }
  const paste = (event: ClipboardEvent) => {
    const found = locate(event.target)
    const text = event.clipboardData?.getData('text/plain')
    if (!found || !text || !/[\t\n\r]/.test(text)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    pasteTableCells(found.source, found.point, text)
    callbacks.commit(found.source, found.point)
  }
  const copy = (event: ClipboardEvent) => {
    const current = callbacks.selection()
    if (!current || !event.clipboardData) return
    const { start, end } = current.range
    if (start.row === end.row && start.column === end.column) return
    const table = elements.get(current.id) as HTMLTableElement | undefined
    if (!table) return
    const bounds = tableBounds(table, current.range)
    const { grid } = tableGrid(table)
    const lines: string[] = []
    for (let y = bounds.top; y <= bounds.bottom; y++) {
      const cells: string[] = []
      for (let x = bounds.left; x <= bounds.right; x++) {
        const slot = grid[y]?.[x]
        let value = slot && slot.row === y && slot.column === x ? slot.cell.textContent ?? '' : ''
        if (/[\t\n"]/.test(value)) value = '"' + value.replace(/"/g, '""') + '"'
        cells.push(value)
      }
      lines.push(cells.join('\t'))
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    event.clipboardData.setData('text/plain', lines.join('\n'))
  }
  document.addEventListener('click', click, true)
  document.addEventListener('keydown', keydown, true)
  document.addEventListener('paste', paste, true)
  document.addEventListener('copy', copy, true)
  return () => {
    document.removeEventListener('click', click, true)
    document.removeEventListener('keydown', keydown, true)
    document.removeEventListener('paste', paste, true)
    document.removeEventListener('copy', copy, true)
    style.remove()
  }
}
