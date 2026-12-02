import type { Locale } from './i18n'

export type HtmlChartKind = 'column' | 'bar' | 'line' | 'pie'
export type HtmlVisualKind = HtmlChartKind | 'timeline' | 'flowchart'
type VisualBase = { title: string; color: string; locale: Locale }
export type HtmlChartSpec = VisualBase & { kind: HtmlChartKind; rows: { label: string; value: number }[] }
export type HtmlTimelineSpec = VisualBase & { kind: 'timeline'; events: { date: string; title: string; description: string }[] }
export type HtmlFlowchartSpec = VisualBase & { kind: 'flowchart'; nodes: { id: string; label: string }[]; edges: { from: string; to: string; label: string }[] }
export type HtmlVisualSpec = HtmlChartSpec | HtmlTimelineSpec | HtmlFlowchartSpec
export const HTML_VISUAL_SELECTOR = '[data-markword-visual]'
const SVG = 'http://www.w3.org/2000/svg'
const colors = ['#167469', '#4d83b2', '#bd7a34', '#9167a1', '#65854b', '#bc5966', '#5e8290', '#8e775d']

export function defaultHtmlVisual(kind: HtmlVisualKind, locale: Locale = 'en'): HtmlVisualSpec {
  const zh = locale === 'zh-TW'
  const base = { color: '#167469', locale }
  if (kind === 'timeline') return { ...base, kind, title: zh ? '事件時間軸' : 'Timeline', events: [
    { date: '1769', title: zh ? '瓦特改良蒸汽機' : 'Watt improves the steam engine', description: '' },
    { date: '1825', title: zh ? '第一條公共蒸汽鐵路' : 'First public steam railway', description: '' },
    { date: '1830', title: zh ? '鐵路運輸擴展' : 'Rail transport expands', description: '' },
  ] }
  if (kind === 'flowchart') return { ...base, kind, title: zh ? '因果關係' : 'Cause and effect', nodes: [
    { id: 'node-1', label: zh ? '技術進步' : 'New technology' },
    { id: 'node-2', label: zh ? '生產增加' : 'Higher production' },
    { id: 'node-3', label: zh ? '城市發展' : 'Growing cities' },
  ], edges: [{ from: 'node-1', to: 'node-2', label: '' }, { from: 'node-2', to: 'node-3', label: '' }] }
  return { ...base, kind, title: zh ? '閱讀進度' : 'Reading progress', rows: [
    { label: zh ? '歷史' : 'History', value: 30 }, { label: zh ? '文學' : 'Literature', value: 45 }, { label: zh ? '地理' : 'Geography', value: 25 },
  ] }
}

function html<K extends keyof HTMLElementTagNameMap>(document: Document, tag: K, text?: string) {
  const element = document.createElement(tag)
  if (text !== undefined) element.textContent = text
  return element
}
function svgNode(document: Document, tag: string, attributes: Record<string, string | number> = {}, text?: string) {
  const node = document.createElementNS(SVG, tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  if (text !== undefined) node.textContent = text
  return node
}
function wrappedLines(text: string, width: number) {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = '', length = 0
    for (const character of Array.from(paragraph)) {
      const weight = character.codePointAt(0)! > 127 ? 2 : 1
      if (line && length + weight > width) { lines.push(line); line = ''; length = 0 }
      line += character; length += weight
    }
    lines.push(line)
  }
  return lines
}
function textLines(document: Document, parent: Element, text: string, x: number, y: number, options: { width?: number; anchor?: string; size?: number; fill?: string; lineHeight?: number } = {}) {
  const { width = 24, anchor = 'start', size = 14, fill = '#334155', lineHeight = 19 } = options
  const lines = wrappedLines(text, width)
  const element = svgNode(document, 'text', { x, y, fill, 'font-size': size, 'text-anchor': anchor })
  lines.forEach((line, index) => element.append(svgNode(document, 'tspan', { x, dy: index ? lineHeight : 0 }, line || ' ')))
  parent.append(element)
  return lines.length
}
function formatNumber(value: number, locale: Locale) { return new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 }).format(value) }

function chartSvg(document: Document, spec: HtmlChartSpec) {
  const rows = spec.rows
  const wideChart = (spec.kind === 'column' || spec.kind === 'line') && rows.length > 8
  const width = wideChart ? rows.length * 54 + 60 : 360
  const band = (width - 60) / Math.max(1, rows.length)
  const labelWidth = Math.max(4, Math.floor(band / 7))
  const labelLines = Math.max(1, ...rows.map(row => wrappedLines(row.label, labelWidth).length))
  const barHeights = rows.map(row => Math.max(48, wrappedLines(row.label, 14).length * 17 + 18))
  const legendHeights = rows.map(row => Math.max(30, wrappedLines(row.label, 28).length * 18 + 10))
  const height = spec.kind === 'bar' ? Math.max(220, barHeights.reduce((sum, value) => sum + value, 0) + 60)
    : spec.kind === 'pie' ? 240 + legendHeights.reduce((sum, value) => sum + value, 0)
      : 290 + labelLines * 19
  const svg = svgNode(document, 'svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': spec.title, style: 'display:block;width:100%;' + (wideChart ? 'min-width:' + width + 'px;' : 'max-width:560px;') + 'height:auto;margin:auto;font-family:system-ui,sans-serif' })
  svg.append(svgNode(document, 'title', {}, spec.title))
  if (!rows.length) return svg
  if (spec.kind === 'pie') {
    const total = rows.reduce((sum, row) => sum + Math.max(0, row.value), 0)
    const cx = 180, cy = 112, radius = 100
    let angle = -Math.PI / 2, legendY = 246
    rows.forEach((row, index) => {
      const portion = total ? Math.max(0, row.value) / total : 0
      const next = angle + portion * Math.PI * 2
      const fill = index === 0 ? spec.color : colors[index % colors.length]
      if (portion >= 0.999999) svg.append(svgNode(document, 'circle', { cx, cy, r: radius, fill }))
      else if (portion > 0) {
        const path = `M ${cx} ${cy} L ${cx + Math.cos(angle) * radius} ${cy + Math.sin(angle) * radius} A ${radius} ${radius} 0 ${portion > 0.5 ? 1 : 0} 1 ${cx + Math.cos(next) * radius} ${cy + Math.sin(next) * radius} Z`
        const slice = svgNode(document, 'path', { d: path, fill, stroke: '#fff', 'stroke-width': 2 })
        slice.append(svgNode(document, 'title', {}, `${row.label}: ${formatNumber(row.value, spec.locale)} (${formatNumber(portion * 100, spec.locale)}%)`))
        svg.append(slice)
      }
      svg.append(svgNode(document, 'rect', { x: 10, y: legendY - 11, width: 12, height: 12, rx: 2, fill }))
      textLines(document, svg, row.label, 32, legendY, { width: 28, size: 13, lineHeight: 18 })
      textLines(document, svg, `${formatNumber(row.value, spec.locale)} · ${formatNumber(portion * 100, spec.locale)}%`, 350, legendY, { anchor: 'end', size: 12, fill: '#64748b', width: 16 })
      legendY += legendHeights[index]; angle = next
    })
    if (!total) svg.append(svgNode(document, 'circle', { cx, cy, r: radius, fill: '#e5e7eb' }))
    return svg
  }
  const min = Math.min(0, ...rows.map(row => row.value)), max = Math.max(0, ...rows.map(row => row.value))
  const rawSpan = max - min || 1
  const magnitude = 10 ** Math.floor(Math.log10(rawSpan / 5))
  const normalized = rawSpan / 5 / magnitude
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude
  const low = Math.floor(min / step) * step, high = Math.ceil((max || (min ? 0 : 1)) / step) * step
  const span = high - low || 1
  if (spec.kind === 'bar') {
    const left = 110, right = 288, top = 24, bottom = height - 36
    const x = (value: number) => left + (value - low) / span * (right - left)
    for (let value = low; value <= high + step / 2; value += step) {
      const at = x(value)
      svg.append(svgNode(document, 'line', { x1: at, y1: top - 8, x2: at, y2: bottom, stroke: value === 0 ? '#94a3b8' : '#e2e8f0' }))
      svg.append(svgNode(document, 'text', { x: at, y: height - 14, fill: '#64748b', 'font-size': 11, 'text-anchor': 'middle' }, formatNumber(value, spec.locale)))
    }
    let offset = top
    rows.forEach((row, index) => {
      const y = offset
      textLines(document, svg, row.label, left - 10, y + 17, { width: 14, anchor: 'end', size: 13, lineHeight: 17 })
      const bar = svgNode(document, 'rect', { x: Math.min(x(0), x(row.value)), y, width: Math.max(1, Math.abs(x(row.value) - x(0))), height: 27, rx: 3, fill: spec.color })
      bar.append(svgNode(document, 'title', {}, `${row.label}: ${formatNumber(row.value, spec.locale)}`))
      svg.append(bar)
      svg.append(svgNode(document, 'text', { x: 350, y: y + 18, 'text-anchor': 'end', fill: '#334155', 'font-size': 12 }, formatNumber(row.value, spec.locale)))
      offset += barHeights[index]
    })
    return svg
  }
  const left = 45, right = width - 15, top = 30, bottom = 250
  const y = (value: number) => bottom - (value - low) / span * (bottom - top)
  for (let value = low; value <= high + step / 2; value += step) {
    const at = y(value)
    svg.append(svgNode(document, 'line', { x1: left, y1: at, x2: right, y2: at, stroke: value === 0 ? '#94a3b8' : '#e2e8f0' }))
    svg.append(svgNode(document, 'text', { x: left - 8, y: at + 4, 'text-anchor': 'end', fill: '#64748b', 'font-size': 12 }, formatNumber(value, spec.locale)))
  }
  const positions = rows.map((row, index) => ({ x: left + band * (index + 0.5), y: y(row.value), row }))
  if (spec.kind === 'line') svg.append(svgNode(document, 'polyline', { points: positions.map(point => `${point.x},${point.y}`).join(' '), fill: 'none', stroke: spec.color, 'stroke-width': 3, 'stroke-linejoin': 'round' }))
  positions.forEach(({ x, y: at, row }) => {
    if (spec.kind === 'column') {
      const bar = svgNode(document, 'rect', { x: x - Math.min(52, band * 0.6) / 2, y: Math.min(y(0), at), width: Math.min(52, band * 0.6), height: Math.max(1, Math.abs(y(0) - at)), rx: 3, fill: spec.color })
      bar.append(svgNode(document, 'title', {}, `${row.label}: ${formatNumber(row.value, spec.locale)}`))
      svg.append(bar)
    } else svg.append(svgNode(document, 'circle', { cx: x, cy: at, r: 5, fill: spec.color, stroke: '#fff', 'stroke-width': 2 }))
    textLines(document, svg, formatNumber(row.value, spec.locale), x, row.value >= 0 ? at - 10 : at + 18, { anchor: 'middle', size: 13, width: 16 })
    textLines(document, svg, row.label, x, bottom + 28, { anchor: 'middle', size: 13, width: labelWidth })
  })
  return svg
}

function flowchartSvg(document: Document, spec: HtmlFlowchartSpec) {
  const nodes = spec.nodes
  const ids = new Set(nodes.map(node => node.id))
  const edges = spec.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to))
  const incoming = new Map(nodes.map(node => [node.id, edges.filter(edge => edge.to === node.id).length]))
  const ranks = new Map<string, number>()
  const queue = nodes.filter(node => incoming.get(node.id) === 0).map(node => node.id)
  queue.forEach(id => ranks.set(id, 0))
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    for (const edge of edges.filter(edge => edge.from === id)) {
      ranks.set(edge.to, Math.max(ranks.get(edge.to) || 0, (ranks.get(id) || 0) + 1))
      incoming.set(edge.to, (incoming.get(edge.to) || 0) - 1)
      if (incoming.get(edge.to) === 0) queue.push(edge.to)
    }
  }
  let nextRank = ranks.size ? Math.max(...ranks.values()) + 1 : 0
  nodes.filter(node => !queue.includes(node.id)).forEach(node => ranks.set(node.id, nextRank++))
  const layers = new Map<number, typeof nodes>()
  nodes.forEach(node => { const rank = ranks.get(node.id) || 0; layers.set(rank, [...(layers.get(rank) || []), node]) })
  const rows = Array.from(layers.entries()).sort((a, b) => a[0] - b[0]).flatMap(([, group]) => {
    const result: typeof nodes[] = []
    for (let index = 0; index < group.length; index += 2) result.push(group.slice(index, index + 2))
    return result
  })
  const positions = new Map<string, { x: number; y: number; height: number }>()
  let rowY = 30
  const rowGap = Math.max(70, ...edges.map(edge => wrappedLines(edge.label, 14).length * 19 + 26))
  rows.forEach(row => {
    const heights = row.map(node => Math.max(60, wrappedLines(node.label, 16).length * 18 + 24))
    row.forEach((node, index) => positions.set(node.id, { x: 180 + (index - (row.length - 1) / 2) * 160, y: rowY, height: heights[index] }))
    rowY += Math.max(...heights) + rowGap
  })
  const height = Math.max(160, rowY - 40)
  const svg = svgNode(document, 'svg', { viewBox: `0 0 360 ${height}`, role: 'img', 'aria-label': spec.title, style: 'display:block;width:100%;max-width:560px;height:auto;margin:auto;font-family:system-ui,sans-serif' })
  svg.append(svgNode(document, 'title', {}, spec.title))
  const gutter = Math.max(0, ...Array.from(positions.values(), point => point.x + 70)) + 18
  edges.forEach(edge => {
    const from = positions.get(edge.from)!, to = positions.get(edge.to)!
    const downward = to.y > from.y
    const skippedRow = nodes.some(node => node.id !== edge.from && node.id !== edge.to && positions.get(node.id)!.y > from.y && positions.get(node.id)!.y < to.y)
    const routed = !downward || skippedRow
    let path: string, arrow: string, labelX: number, labelY: number
    if (edge.from === edge.to) {
      const left = from.x < 180
      const side = left ? -1 : 1
      const edgeX = from.x + side * 70
      const outside = edgeX + side * 18
      const startY = from.y + from.height * .7, endY = from.y + from.height * .3
      path = `M ${edgeX} ${startY} H ${outside - side * 6} Q ${outside} ${startY} ${outside} ${startY - 6} V ${endY + 6} Q ${outside} ${endY} ${outside - side * 6} ${endY} H ${edgeX + side * 6}`
      arrow = left ? `M ${edgeX - 1} ${endY} l -9 -5 v 10 Z` : `M ${edgeX + 1} ${endY} l 9 -5 v 10 Z`
      labelX = from.x; labelY = Math.max(16, from.y - 16)
    } else if (routed) {
      const startX = from.x + 70, startY = from.y + from.height / 2
      const endX = to.x + 76, endY = to.y + to.height / 2
      const direction = downward ? 1 : -1
      path = `M ${startX} ${startY} H ${gutter - 6} Q ${gutter} ${startY} ${gutter} ${startY + direction * 6} V ${endY - direction * 6} Q ${gutter} ${endY} ${gutter - 6} ${endY} H ${endX}`
      arrow = `M ${endX - 5} ${endY} l 9 -5 v 10 Z`
      labelX = Math.min(310, gutter - 24)
      labelY = downward ? from.y + from.height + 26 : Math.max(16, from.y - rowGap + 30)
    } else {
      const start = { x: from.x, y: from.y + from.height }
      const end = { x: to.x, y: to.y - 5 }
      const bend = (start.y + end.y) / 2
      path = `M ${start.x} ${start.y} C ${start.x} ${bend}, ${end.x} ${bend}, ${end.x} ${end.y}`
      arrow = `M ${end.x} ${end.y + 5} l -5 -9 h 10 Z`
      labelX = (start.x + end.x) / 2; labelY = bend - 7
    }
    svg.append(svgNode(document, 'path', { d: path, fill: 'none', stroke: '#94a3b8', 'stroke-width': 2 }))
    svg.append(svgNode(document, 'path', { d: arrow, fill: '#94a3b8' }))
    if (edge.label) {
      svg.append(svgNode(document, 'rect', { x: labelX - 45, y: labelY - 13, width: 90, height: wrappedLines(edge.label, 14).length * 19 + 3, rx: 4, fill: '#fff' }))
      textLines(document, svg, edge.label, labelX, labelY + 1, { anchor: 'middle', size: 12, width: 14 })
    }
  })
  nodes.forEach(node => {
    const { x, y, height: nodeHeight } = positions.get(node.id)!
    svg.append(svgNode(document, 'rect', { x: x - 70, y, width: 140, height: nodeHeight, rx: 10, fill: '#fff', stroke: spec.color, 'stroke-width': 2 }))
    textLines(document, svg, node.label, x, y + 27, { anchor: 'middle', width: 16, size: 14, lineHeight: 18 })
  })
  return svg
}

function appendTable(document: Document, figure: HTMLElement, headers: string[], rows: (string | number)[][], locale: Locale) {
  const details = html(document, 'details')
  details.style.cssText = 'margin-top:16px;font-size:14px;overflow:auto'
  const summary = html(document, 'summary', locale === 'zh-TW' ? '資料表' : 'Data table')
  summary.style.cssText = 'cursor:pointer;color:#64748b;padding:4px 0'
  const table = html(document, 'table')
  table.style.cssText = 'width:100%;border-collapse:collapse;text-align:left;margin-top:8px'
  const head = table.createTHead().insertRow()
  headers.forEach(header => { const cell = html(document, 'th', header); cell.scope = 'col'; cell.style.cssText = 'padding:8px;border-bottom:1px solid #cbd5e1;font-weight:600'; head.append(cell) })
  const body = table.createTBody()
  rows.forEach(values => { const row = body.insertRow(); values.forEach(value => { const cell = row.insertCell(); cell.textContent = String(value); cell.style.cssText = 'padding:8px;border-bottom:1px solid #e2e8f0;vertical-align:top' }) })
  details.append(summary, table); figure.append(details)
}

/** Ordinary HTML and SVG remain readable without Markword or a network connection. */
export function createHtmlVisual(document: Document, spec: HtmlVisualSpec): HTMLElement {
  const figure = html(document, 'figure')
  figure.setAttribute('data-markword-visual', spec.kind)
  figure.setAttribute('data-markword-visual-data', JSON.stringify(spec))
  figure.setAttribute('aria-label', spec.title)
  figure.style.cssText = 'margin:24px 0;padding:20px;box-sizing:border-box;border:1px solid #dbe3e7;border-radius:12px;background:#fff;color:#1e293b;max-width:100%;min-width:0;overflow-wrap:anywhere;break-inside:avoid'
  const caption = html(document, 'figcaption', spec.title)
  caption.style.cssText = 'font:600 18px/1.5 system-ui,sans-serif;margin:0 0 18px'
  figure.append(caption)
  if (spec.kind === 'timeline') {
    const list = html(document, 'ol')
    list.style.cssText = `list-style:none;padding:0 0 0 22px;margin:0 0 0 8px;border-left:3px solid ${spec.color}`
    spec.events.forEach(event => {
      const item = html(document, 'li')
      item.style.cssText = 'position:relative;padding:0 0 26px;margin:0'
      const dot = html(document, 'span')
      dot.setAttribute('aria-hidden', 'true')
      dot.style.cssText = `position:absolute;width:11px;height:11px;border-radius:50%;background:${spec.color};left:-29px;top:7px;border:2px solid white`
      const date = html(document, 'p', event.date)
      date.style.cssText = `margin:0 0 3px;color:${spec.color};font-size:13px;font-weight:600`
      const title = html(document, 'p', event.title)
      title.style.cssText = 'margin:0;font-weight:600;font-size:16px'
      item.append(dot, date, title)
      if (event.description) { const description = html(document, 'p', event.description); description.style.cssText = 'margin:5px 0 0;white-space:pre-wrap;color:#64748b'; item.append(description) }
      list.append(item)
    })
    figure.append(list)
  } else if (spec.kind === 'flowchart') {
    figure.append(flowchartSvg(document, spec))
    appendTable(document, figure, spec.locale === 'zh-TW' ? ['起點', '關係', '終點'] : ['From', 'Relationship', 'To'], spec.edges.map(edge => [
      spec.nodes.find(node => node.id === edge.from)?.label || '', edge.label, spec.nodes.find(node => node.id === edge.to)?.label || '',
    ]), spec.locale)
  } else {
    const viewport = html(document, 'div')
    viewport.setAttribute('data-markword-chart-viewport', '')
    viewport.style.cssText = 'max-width:100%;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:thin'
    viewport.tabIndex = 0
    viewport.append(chartSvg(document, spec))
    figure.append(viewport)
    appendTable(document, figure, spec.locale === 'zh-TW' ? ['項目', '數值'] : ['Item', 'Value'], spec.rows.map(row => [row.label, row.value]), spec.locale)
  }
  return figure
}

export function readHtmlVisual(element: Element | null): HtmlVisualSpec | null {
  const figure = element?.closest(HTML_VISUAL_SELECTOR)
  if (!figure) return null
  try {
    const spec = JSON.parse(figure.getAttribute('data-markword-visual-data') || '') as HtmlVisualSpec
    if (!spec || typeof spec.title !== 'string' || typeof spec.color !== 'string') return null
    if (spec.kind === 'timeline' && Array.isArray(spec.events)) return spec
    if (spec.kind === 'flowchart' && Array.isArray(spec.nodes) && Array.isArray(spec.edges)) return spec
    if (['column', 'bar', 'line', 'pie'].includes(spec.kind) && 'rows' in spec && Array.isArray(spec.rows)) return spec
  } catch { /* A regular imported figure has no diagram editor data. */ }
  return null
}
