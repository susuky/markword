import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { createHtmlVisual, defaultHtmlVisual, type HtmlVisualKind, type HtmlVisualSpec } from '../htmlVisuals'
import { useI18n } from '../i18n'
import { Modal } from './Modal'
import '../htmlVisuals.css'

const kinds: { value: HtmlVisualKind; label: string }[] = [
  { value: 'column', label: 'Column chart' }, { value: 'bar', label: 'Bar chart' }, { value: 'line', label: 'Line chart' },
  { value: 'pie', label: 'Pie chart' }, { value: 'timeline', label: 'Timeline' }, { value: 'flowchart', label: 'Flowchart' },
]
function move<T>(items: T[], index: number, offset: number) {
  const next = [...items]
  const [item] = next.splice(index, 1)
  next.splice(index + offset, 0, item)
  return next
}

export function HtmlVisualPanel({ initial, onApply, onClose }: { initial: HtmlVisualSpec; onApply: (spec: HtmlVisualSpec) => void; onClose: () => void }) {
  const { locale, t } = useI18n()
  const [spec, setSpec] = useState<HtmlVisualSpec>(() => structuredClone(initial))
  const [numbers, setNumbers] = useState<string[]>(() => 'rows' in initial ? initial.rows.map(row => String(row.value)) : [])
  const [tab, setTab] = useState<'edit' | 'preview'>('edit')
  const [pasteOpen, setPasteOpen] = useState(false)
  const [paste, setPaste] = useState('')
  const [pasteError, setPasteError] = useState('')
  const normalized = useMemo<HtmlVisualSpec>(() => 'rows' in spec
    ? { ...spec, rows: spec.rows.map((row, index) => ({ ...row, value: Number(numbers[index]) || 0 })) }
    : spec, [spec, numbers])
  const invalidNumber = numbers.some(value => !value.trim() || !Number.isFinite(Number(value)))
  const negativePie = spec.kind === 'pie' && numbers.some(value => Number(value) < 0)
  const error = negativePie ? t('Pie values must be zero or greater.') : ''
  const preview = useMemo(() => createHtmlVisual(document, normalized).outerHTML, [normalized])
  const actionButtons = (index: number, count: number, onMove: (offset: number) => void, onDelete: () => void, label: string) => <div className="visual-row-actions">
    <button type="button" disabled={index === 0} title={t('Move up')} aria-label={t('Move {item} up', { item: label })} onClick={() => onMove(-1)}><ArrowUp size={15} /></button>
    <button type="button" disabled={index === count - 1} title={t('Move down')} aria-label={t('Move {item} down', { item: label })} onClick={() => onMove(1)}><ArrowDown size={15} /></button>
    <button type="button" disabled={count === 1} title={t('Delete')} aria-label={t('Delete {item}', { item: label })} onClick={onDelete}><Trash2 size={15} /></button>
  </div>
  return <Modal label={t('Edit diagram')} onClose={onClose} className="visual-editor-overlay" closeOnBackdrop={false}>
    <form className="visual-editor" onSubmit={event => {
      event.preventDefault()
      if (error || ('rows' in spec && invalidNumber)) return
      onApply(normalized)
    }}>
      <header className="visual-editor-header"><h2>{t('Edit diagram')}</h2><button className="icon-button" type="button" aria-label={t('Close diagram editor')} onClick={onClose}><X size={20} /></button></header>
      <div className="visual-editor-options">
        <label><span>{t('Diagram type')}</span><select aria-label={t('Diagram type')} value={spec.kind} onChange={event => {
          const kind = event.target.value as HtmlVisualKind
          if ('rows' in spec && !['timeline', 'flowchart'].includes(kind)) setSpec({ ...spec, kind: kind as 'column' | 'bar' | 'line' | 'pie' })
          else { const next = defaultHtmlVisual(kind, locale); setSpec(next); setNumbers('rows' in next ? next.rows.map(row => String(row.value)) : []) }
          setPasteOpen(false); setPasteError('')
        }}>{kinds.map(kind => <option key={kind.value} value={kind.value}>{t(kind.label)}</option>)}</select></label>
        <label className="visual-title-input"><span>{t('Title')}</span><input required aria-label={t('Diagram title')} value={spec.title} onChange={event => setSpec({ ...spec, title: event.target.value })} /></label>
        <label className="visual-color-input"><span>{t('Color')}</span><input type="color" aria-label={t('Diagram color')} value={spec.color} onChange={event => setSpec({ ...spec, color: event.target.value })} /></label>
      </div>
      <div className="visual-mobile-tabs" role="tablist" aria-label={t('Diagram view')}>
        <button type="button" role="tab" aria-selected={tab === 'edit'} onClick={() => setTab('edit')}>{t('Data')}</button>
        <button type="button" role="tab" aria-selected={tab === 'preview'} onClick={() => setTab('preview')}>{t('Preview')}</button>
      </div>
      <div className="visual-editor-body" data-view={tab}>
        <div className="visual-editor-data">
          {'rows' in spec && <>
            <div className="visual-column-headings"><span>{t('Item')}</span><span>{t('Value')}</span><span /></div>
            {spec.rows.map((row, index) => <div className="visual-data-row" key={index}>
              <input required aria-label={t('Item {number}', { number: index + 1 })} value={row.label} onChange={event => setSpec({ ...spec, rows: spec.rows.map((item, at) => at === index ? { ...item, label: event.target.value } : item) })} />
              <input required type="number" step="any" min={spec.kind === 'pie' ? 0 : undefined} aria-label={t('Value {number}', { number: index + 1 })} value={numbers[index] ?? ''} onChange={event => setNumbers(numbers.map((item, at) => at === index ? event.target.value : item))} />
              {actionButtons(index, spec.rows.length, offset => { setSpec({ ...spec, rows: move(spec.rows, index, offset) }); setNumbers(move(numbers, index, offset)) }, () => { setSpec({ ...spec, rows: spec.rows.filter((_, at) => at !== index) }); setNumbers(numbers.filter((_, at) => at !== index)) }, t('item {number}', { number: index + 1 }))}
            </div>)}
            <div className="visual-add-actions">
              <button type="button" className="toolbar-button" onClick={() => { setSpec({ ...spec, rows: [...spec.rows, { label: t('Item {number}', { number: spec.rows.length + 1 }), value: 0 }] }); setNumbers([...numbers, '0']) }}><Plus size={16} />{t('Add item')}</button>
              <button type="button" className="toolbar-button" aria-expanded={pasteOpen} onClick={() => setPasteOpen(!pasteOpen)}>{t('Paste data')}</button>
            </div>
            {pasteOpen && <div className="visual-paste">
              <label htmlFor="visual-paste-data">{t('Paste two columns from a spreadsheet')}</label>
              <textarea id="visual-paste-data" rows={4} value={paste} onChange={event => { setPaste(event.target.value); setPasteError('') }} placeholder={t('Item\tValue')} />
              <button type="button" className="toolbar-button" onClick={() => {
                const lines = paste.trim().split(/\r?\n/).map(line => line.split('\t'))
                if (!lines.length || lines.some(row => row.length < 2 || !row[0].trim() || !row[1].trim() || !Number.isFinite(Number(row[1])))) { setPasteError(t('Use two columns: an item name and a number.')); return }
                setSpec({ ...spec, rows: lines.map(row => ({ label: row[0].trim(), value: Number(row[1]) })) })
                setNumbers(lines.map(row => row[1].trim())); setPasteOpen(false); setPaste('')
              }}>{t('Replace data')}</button>
              {pasteError && <p className="visual-error" role="alert">{pasteError}</p>}
            </div>}
          </>}
          {spec.kind === 'timeline' && <>
            {spec.events.map((item, index) => <fieldset className="visual-event" key={index}>
              <legend>{t('Event {number}', { number: index + 1 })}</legend>
              <div className="visual-event-top"><input aria-label={t('Date {number}', { number: index + 1 })} placeholder={t('Date')} value={item.date} onChange={event => setSpec({ ...spec, events: spec.events.map((value, at) => at === index ? { ...value, date: event.target.value } : value) })} />
              {actionButtons(index, spec.events.length, offset => setSpec({ ...spec, events: move(spec.events, index, offset) }), () => setSpec({ ...spec, events: spec.events.filter((_, at) => at !== index) }), t('event {number}', { number: index + 1 }))}</div>
              <input required aria-label={t('Event title {number}', { number: index + 1 })} placeholder={t('Event')} value={item.title} onChange={event => setSpec({ ...spec, events: spec.events.map((value, at) => at === index ? { ...value, title: event.target.value } : value) })} />
              <textarea aria-label={t('Event details {number}', { number: index + 1 })} placeholder={t('Details')} rows={2} value={item.description} onChange={event => setSpec({ ...spec, events: spec.events.map((value, at) => at === index ? { ...value, description: event.target.value } : value) })} />
            </fieldset>)}
            <button type="button" className="toolbar-button" onClick={() => setSpec({ ...spec, events: [...spec.events, { date: '', title: t('New event'), description: '' }] })}><Plus size={16} />{t('Add event')}</button>
          </>}
          {spec.kind === 'flowchart' && <>
            <h3>{t('Steps')}</h3>
            {spec.nodes.map((node, index) => <div className="visual-node" key={node.id}>
              <span className="visual-node-number">{index + 1}</span>
              <input required aria-label={t('Step {number}', { number: index + 1 })} value={node.label} onChange={event => setSpec({ ...spec, nodes: spec.nodes.map(value => value.id === node.id ? { ...value, label: event.target.value } : value) })} />
              {actionButtons(index, spec.nodes.length, offset => setSpec({ ...spec, nodes: move(spec.nodes, index, offset) }), () => setSpec({ ...spec, nodes: spec.nodes.filter(value => value.id !== node.id), edges: spec.edges.filter(edge => edge.from !== node.id && edge.to !== node.id) }), t('step {number}', { number: index + 1 }))}
            </div>)}
            <button type="button" className="toolbar-button" onClick={() => {
              let number = spec.nodes.length + 1
              while (spec.nodes.some(node => node.id === 'node-' + number)) number++
              const id = 'node-' + number
              setSpec({ ...spec, nodes: [...spec.nodes, { id, label: t('New step') }], edges: spec.nodes.length ? [...spec.edges, { from: spec.nodes[spec.nodes.length - 1].id, to: id, label: '' }] : spec.edges })
            }}><Plus size={16} />{t('Add step')}</button>
            <h3>{t('Connections')}</h3>
            {spec.edges.map((edge, index) => <fieldset className="visual-connection" key={index}>
              <legend>{t('Connection {number}', { number: index + 1 })}</legend>
              <div className="visual-connection-path">
                <label><span>{t('From')}</span><select aria-label={t('Connection {number} from', { number: index + 1 })} value={edge.from} onChange={event => setSpec({ ...spec, edges: spec.edges.map((value, at) => at === index ? { ...value, from: event.target.value } : value) })}>{spec.nodes.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}</select></label>
                <span aria-hidden="true">→</span>
                <label><span>{t('To')}</span><select aria-label={t('Connection {number} to', { number: index + 1 })} value={edge.to} onChange={event => setSpec({ ...spec, edges: spec.edges.map((value, at) => at === index ? { ...value, to: event.target.value } : value) })}>{spec.nodes.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}</select></label>
                <button type="button" className="visual-delete-connection" aria-label={t('Delete connection {number}', { number: index + 1 })} onClick={() => setSpec({ ...spec, edges: spec.edges.filter((_, at) => at !== index) })}><Trash2 size={16} /></button>
              </div>
              <input aria-label={t('Connection {number} label', { number: index + 1 })} placeholder={t('Relationship')} value={edge.label} onChange={event => setSpec({ ...spec, edges: spec.edges.map((value, at) => at === index ? { ...value, label: event.target.value } : value) })} />
            </fieldset>)}
            <button type="button" className="toolbar-button" disabled={spec.nodes.length < 2} onClick={() => setSpec({ ...spec, edges: [...spec.edges, { from: spec.nodes[0].id, to: spec.nodes[1].id, label: '' }] })}><Plus size={16} />{t('Add connection')}</button>
          </>}
          {error && <p className="visual-error" role="alert">{error}</p>}
        </div>
        <div className="visual-editor-preview" aria-label={t('Diagram preview')} dangerouslySetInnerHTML={{ __html: preview }} />
      </div>
      <footer className="visual-editor-footer"><button type="button" className="toolbar-button" onClick={onClose}>{t('Cancel')}</button><button type="submit" className="visual-apply" disabled={!!error || ('rows' in spec && invalidNumber)}>{t('Apply')}</button></footer>
    </form>
  </Modal>
}
