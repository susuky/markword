export interface TablePoint { row: number; column: number }
export interface TableRange { start: TablePoint; end: TablePoint }
export type TableAction = 'add-row' | 'add-column' | 'row-before' | 'column-before' | 'delete-row' | 'delete-column' | 'merge' | 'merge-right' | 'merge-down' | 'split' | 'header'
interface CellSlot { cell: HTMLTableCellElement; row: number; column: number; height: number; width: number }

export function tableGrid(table: HTMLTableElement) {
  const rows = Array.from(table.rows)
  const grid: CellSlot[][] = rows.map(() => [])
  const cells: CellSlot[] = []
  rows.forEach((row, y) => {
    let x = 0
    Array.from(row.cells).forEach(cell => {
      while (grid[y][x]) x++
      const height = cell.rowSpan === 0 ? Array.from(row.parentElement!.children).length - Array.from(row.parentElement!.children).indexOf(row) : Math.max(1, cell.rowSpan)
      const slot = { cell, row: y, column: x, height: Math.min(height, rows.length - y), width: Math.max(1, cell.colSpan) }
      cells.push(slot)
      for (let dy = 0; dy < slot.height; dy++) for (let dx = 0; dx < slot.width; dx++) grid[y + dy][x + dx] = slot
      x += slot.width
    })
  })
  return { rows, grid, cells, width: Math.max(0, ...grid.map(row => row.length)) }
}

export function cellPoint(table: HTMLTableElement, cell: HTMLTableCellElement): TablePoint | null {
  const slot = tableGrid(table).cells.find(slot => slot.cell === cell)
  return slot ? { row: slot.row, column: slot.column } : null
}

function emptyCell(table: HTMLTableElement, template?: HTMLTableCellElement, heading = false) {
  const cell = table.ownerDocument.createElement(heading ? 'th' : 'td')
  cell.style.cssText = template?.style.cssText || 'border:1px solid #c8c8c8;padding:.5em'
  if (heading) cell.scope = 'col'
  return cell
}

export function insertTableRow(table: HTMLTableElement, index: number) {
  const { rows, grid, width } = tableGrid(table)
  index = Math.max(0, Math.min(index, rows.length))
  const reference = rows[index]
  const last = rows[rows.length - 1]
  const body = reference?.parentElement ?? (last?.parentElement?.tagName === 'TBODY' ? last.parentElement : table.tBodies[0] ?? table.createTBody())
  const row = table.ownerDocument.createElement('tr')
  if (reference?.parentElement === body) body.insertBefore(row, reference)
  else body.append(row)
  const extended = new Set<HTMLTableCellElement>()
  for (let column = 0; column < Math.max(1, width); column++) {
    const above = grid[index - 1]?.[column]
    if (above && above.row + above.height > index && above.cell.parentElement?.parentElement === body) {
      if (!extended.has(above.cell)) above.cell.rowSpan = above.height + 1
      extended.add(above.cell)
    } else row.append(emptyCell(table, grid[Math.min(index, rows.length - 1)]?.[column]?.cell, body.tagName === 'THEAD'))
  }
  return row
}

function normalizeColumnWidths(group: Element) {
  const columns = Array.from(group.children)
  const values = columns.map(col => parseFloat(col.getAttribute('width') || '') || 100 / columns.length)
  const sum = values.reduce((total, value) => total + value, 0)
  columns.forEach((col, index) => col.setAttribute('width', (values[index] / sum * 100).toFixed(2) + '%'))
}

export function insertTableColumn(table: HTMLTableElement, index: number) {
  const { rows, grid, width } = tableGrid(table)
  index = Math.max(0, Math.min(index, width))
  const group = table.querySelector('colgroup')
  if (group) {
    const col = table.ownerDocument.createElement('col')
    col.setAttribute('width', (100 / Math.max(1, width)).toFixed(2) + '%')
    group.insertBefore(col, group.children[index] ?? null)
    normalizeColumnWidths(group)
  }
  const extended = new Set<HTMLTableCellElement>()
  rows.forEach((row, y) => {
    const left = grid[y][index - 1]
    if (left && left.column + left.width > index) {
      if (!extended.has(left.cell)) left.cell.colSpan = left.width + 1
      extended.add(left.cell)
      return
    }
    const right = grid[y][index]
    const template = right?.cell ?? left?.cell
    const cell = emptyCell(table, template, row.parentElement?.tagName === 'THEAD' || Array.from(row.cells).every(cell => cell.tagName === 'TH'))
    const next = Array.from(row.cells).find(cell => {
      const slot = grid[y].find(slot => slot?.cell === cell)
      return slot && slot.column >= index
    })
    row.insertBefore(cell, next ?? null)
  })
}

export function deleteTableRow(table: HTMLTableElement, index: number) {
  const { rows, cells } = tableGrid(table)
  if (rows.length <= 1 || !rows[index]) return false
  const next = rows[index + 1]
  cells.filter(slot => slot.row < index && slot.row + slot.height > index).forEach(slot => { slot.cell.rowSpan = slot.height - 1 })
  const moving = cells.filter(slot => slot.row === index && slot.height > 1)
  for (const slot of moving) {
    if (!next) continue
    slot.cell.rowSpan = slot.height - 1
    const following = cells.find(candidate => candidate.row === index + 1 && candidate.column > slot.column)
    next.insertBefore(slot.cell, following?.cell ?? null)
  }
  rows[index].remove()
  return true
}

export function deleteTableColumn(table: HTMLTableElement, index: number) {
  const { grid, width } = tableGrid(table)
  if (width <= 1) return false
  const group = table.querySelector('colgroup')
  if (group) { group.children[index]?.remove(); normalizeColumnWidths(group) }
  const affected = new Set(grid.map(row => row[index]).filter(Boolean))
  affected.forEach(slot => {
    if (slot.width > 1) slot.cell.colSpan = slot.width - 1
    else slot.cell.remove()
  })
  return true
}

export function tableBounds(table: HTMLTableElement, range: TableRange) {
  const { grid, rows, width } = tableGrid(table)
  let top = Math.max(0, Math.min(range.start.row, range.end.row))
  let bottom = Math.min(rows.length - 1, Math.max(range.start.row, range.end.row))
  let left = Math.max(0, Math.min(range.start.column, range.end.column))
  let right = Math.min(width - 1, Math.max(range.start.column, range.end.column))
  // A selected merged cell always contributes its entire rectangle.
  let changed = true
  while (changed) {
    changed = false
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const slot = grid[y]?.[x]
      if (!slot) continue
      const next = [Math.min(top, slot.row), Math.max(bottom, slot.row + slot.height - 1), Math.min(left, slot.column), Math.max(right, slot.column + slot.width - 1)]
      if (next[0] !== top || next[1] !== bottom || next[2] !== left || next[3] !== right) {
        ;[top, bottom, left, right] = next
        changed = true
      }
    }
  }
  return { top, bottom, left, right }
}

export function mergeTableCells(table: HTMLTableElement, range: TableRange) {
  const bounds = tableBounds(table, range)
  const { grid } = tableGrid(table)
  const first = grid[bounds.top]?.[bounds.left]
  if (!first) return
  const selected = new Set<CellSlot>()
  for (let y = bounds.top; y <= bounds.bottom; y++) for (let x = bounds.left; x <= bounds.right; x++) {
    if (grid[y]?.[x]) selected.add(grid[y][x])
  }
  if (selected.size < 2) return
  const groups = new Set(Array.from(selected, slot => slot.cell.parentElement?.parentElement))
  if (groups.size !== 1) throw new Error('Select cells within the same table section.')
  for (const slot of selected) {
    if (slot === first) continue
    if (slot.cell.childNodes.length) {
      if (first.cell.childNodes.length) first.cell.append(table.ownerDocument.createElement('br'))
      first.cell.append(...Array.from(slot.cell.childNodes))
    }
    slot.cell.remove()
  }
  first.cell.rowSpan = bounds.bottom - bounds.top + 1
  first.cell.colSpan = bounds.right - bounds.left + 1
}

export function splitTableCell(table: HTMLTableElement, point: TablePoint) {
  const { grid, rows, cells } = tableGrid(table)
  const slot = grid[point.row]?.[point.column]
  if (!slot || (slot.width === 1 && slot.height === 1)) return
  slot.cell.rowSpan = 1
  slot.cell.colSpan = 1
  for (let y = slot.row; y < slot.row + slot.height; y++) {
    let previous: HTMLTableCellElement | null = y === slot.row ? slot.cell : null
    const following = cells.find(candidate => candidate.row === y && candidate.column > slot.column)
    for (let x = slot.column; x < slot.column + slot.width; x++) {
      if (y === slot.row && x === slot.column) continue
      const cell = emptyCell(table, slot.cell, slot.cell.tagName === 'TH')
      if (previous) previous.after(cell)
      else rows[y].insertBefore(cell, following?.cell ?? null)
      previous = cell
    }
  }
}

export function applyTableAction(table: HTMLTableElement, action: TableAction, range: TableRange) {
  const { grid, rows, width } = tableGrid(table)
  const point = range.start
  const slot = grid[point.row]?.[point.column]
  if (action === 'add-row') insertTableRow(table, (slot?.row ?? rows.length - 1) + (slot?.height ?? 1))
  if (action === 'row-before') insertTableRow(table, point.row)
  if (action === 'add-column') insertTableColumn(table, (slot?.column ?? width - 1) + (slot?.width ?? 1))
  if (action === 'column-before') insertTableColumn(table, point.column)
  if (action === 'delete-row') deleteTableRow(table, point.row)
  if (action === 'delete-column') deleteTableColumn(table, point.column)
  if (action === 'merge') mergeTableCells(table, range)
  if (action === 'merge-right') mergeTableCells(table, { start: point, end: { row: point.row, column: Math.min(width - 1, point.column + (slot?.width ?? 1)) } })
  if (action === 'merge-down') mergeTableCells(table, { start: point, end: { row: Math.min(rows.length - 1, point.row + (slot?.height ?? 1)), column: point.column } })
  if (action === 'split') splitTableCell(table, point)
  if (action === 'header') {
    const row = rows[point.row]
    if (!row) return
    const heading = !Array.from(row.cells).every(cell => cell.tagName === 'TH')
    Array.from(row.cells).forEach(cell => {
      const next = table.ownerDocument.createElement(heading ? 'th' : 'td')
      Array.from(cell.attributes).forEach(attr => next.setAttribute(attr.name, attr.value))
      if (heading) next.scope = 'col'
      else next.removeAttribute('scope')
      next.append(...Array.from(cell.childNodes))
      cell.replaceWith(next)
    })
  }
}

export function parseTableClipboard(text: string) {
  const rows: string[][] = [[]]
  let field = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"' && (quoted || !field)) {
      if (quoted && text[i + 1] === '"') { field += '"'; i++ }
      else quoted = !quoted
    } else if (!quoted && (ch === '\t' || ch === '\n' || ch === '\r')) {
      rows[rows.length - 1].push(field); field = ''
      if (ch !== '\t') { if (ch === '\r' && text[i + 1] === '\n') i++; rows.push([]) }
    } else field += ch
  }
  rows[rows.length - 1].push(field)
  if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop()
  return rows
}

export function pasteTableCells(table: HTMLTableElement, point: TablePoint, text: string) {
  const values = parseTableClipboard(text)
  const columns = Math.max(...values.map(row => row.length))
  while (table.rows.length < point.row + values.length) insertTableRow(table, table.rows.length)
  while (tableGrid(table).width < point.column + columns) insertTableColumn(table, tableGrid(table).width)
  for (let y = 0; y < values.length; y++) for (let x = 0; x < columns; x++) splitTableCell(table, { row: point.row + y, column: point.column + x })
  const { grid } = tableGrid(table)
  values.forEach((row, y) => row.forEach((value, x) => { grid[point.row + y][point.column + x].cell.textContent = value }))
}
