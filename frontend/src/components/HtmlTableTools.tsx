import { Plus, Minus, Merge, Split, Table2, MoreHorizontal, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { useI18n } from '../i18n'
import { tableGrid, type TableAction, type TableRange } from '../htmlTables'

export function HtmlTableTools({ table, range, selecting, onSelecting, onRange, onAction, onStyle }: {
  table: HTMLTableElement
  range: TableRange
  selecting: boolean
  onSelecting: (value: boolean) => void
  onRange: (range: TableRange) => void
  onAction: (action: TableAction) => void
  onStyle: (style: { columnWidth?: number; rowHeight?: number; background?: string; verticalAlign?: string }) => void
}) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const { rows, grid, width } = tableGrid(table)
  const row = Math.min(range.start.row, rows.length - 1)
  const column = Math.min(range.start.column, width - 1)
  const slot = grid[row]?.[column]
  const rowOptions = rows.map((_, index) => <option key={index} value={index}>{index + 1}</option>)
  return <section className="html-table-tools" data-expanded={expanded} aria-label={t('Table tools')} onPointerDown={event => { if ((event.target as Element).closest('button')) event.preventDefault() }}>
    <div className="html-table-buttons html-table-quick-actions">
      <button type="button" onClick={() => onAction('add-row')}><Plus size={15} />{t('Add row')}</button>
      <button type="button" onClick={() => onAction('add-column')}><Plus size={15} />{t('Add column')}</button>
      <button type="button" className="html-table-more" aria-label={t(expanded ? 'Less table tools' : 'More table tools')} title={t(expanded ? 'Less table tools' : 'More table tools')} aria-expanded={expanded} aria-controls="html-table-details" onClick={() => setExpanded(value => !value)}>{expanded ? <ChevronDown size={19} aria-hidden="true" /> : <MoreHorizontal size={19} aria-hidden="true" />}</button>
    </div>
    <div className="html-table-details" id="html-table-details">
      <div className="html-table-buttons">
        <button type="button" onClick={() => onAction('row-before')}>{t('Row above')}</button>
        <button type="button" onClick={() => onAction('column-before')}>{t('Column before')}</button>
        <button type="button" disabled={rows.length <= 1} onClick={() => onAction('delete-row')}><Minus size={15} />{t('Delete row')}</button>
        <button type="button" disabled={width <= 1} onClick={() => onAction('delete-column')}><Minus size={15} />{t('Delete column')}</button>
      </div>
      <div className="html-table-position">
        <label>{t('Row')}<select aria-label={t('Table row')} value={row} onChange={event => { const point = { row: Number(event.target.value), column }; onRange({ start: point, end: point }) }}>{rowOptions}</select></label>
        <label>{t('Column')}<select aria-label={t('Table column')} value={column} onChange={event => { const point = { row, column: Number(event.target.value) }; onRange({ start: point, end: point }) }}>{Array.from({ length: width }, (_, index) => <option key={index} value={index}>{index + 1}</option>)}</select></label>
      </div>
      <button type="button" className="toolbar-button" aria-pressed={selecting} onClick={() => onSelecting(!selecting)}>{t('Select cells')}</button>
      <div className="html-table-buttons">
        <button type="button" disabled={range.start.row === range.end.row && range.start.column === range.end.column} onClick={() => onAction('merge')}><Merge size={15} />{t('Merge cells')}</button>
        <button type="button" disabled={!slot || (slot.width === 1 && slot.height === 1)} onClick={() => onAction('split')}><Split size={15} />{t('Split cell')}</button>
        <button type="button" disabled={column + (slot?.width ?? 1) >= width} onClick={() => onAction('merge-right')}>{t('Merge right')}</button>
        <button type="button" disabled={row + (slot?.height ?? 1) >= rows.length || rows[row]?.parentElement !== rows[row + (slot?.height ?? 1)]?.parentElement} onClick={() => onAction('merge-down')}>{t('Merge down')}</button>
      </div>
      <button type="button" className="toolbar-button" aria-pressed={Boolean(rows[row] && Array.from(rows[row].cells).every(cell => cell.tagName === 'TH'))} onClick={() => onAction('header')}><Table2 size={15} />{t('Header row')}</button>
      <div className="html-table-position">
        <label>{t('Column width (%)')}<input aria-label={t('Column width (%)')} key={column + '-' + table.outerHTML} type="number" min="5" max="95" defaultValue={Math.round(Number(table.querySelectorAll('col')[column]?.getAttribute('width')?.replace('%', '')) || 100 / Math.max(width, 1))} onBlur={event => { if (event.target.validity.valid && event.target.value) onStyle({ columnWidth: Number(event.target.value) }) }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
        <label>{t('Row height (px)')}<input aria-label={t('Row height (px)')} key={row + '-' + rows[row]?.style.height} type="number" min="0" max="1000" defaultValue={parseFloat(rows[row]?.style.height || '0')} onBlur={event => { if (event.target.validity.valid && event.target.value) onStyle({ rowHeight: Number(event.target.value) }) }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
      </div>
      <label>{t('Cell alignment')}<select aria-label={t('Cell alignment')} value={slot?.cell.style.verticalAlign || 'top'} onChange={event => onStyle({ verticalAlign: event.target.value })}><option value="top">{t('Top')}</option><option value="middle">{t('Middle')}</option><option value="bottom">{t('Bottom')}</option></select></label>
      <label>{t('Cell background')}<input type="color" aria-label={t('Cell background')} defaultValue="#ffffff" onChange={event => onStyle({ background: event.target.value })} /></label>
    </div>
  </section>
}
