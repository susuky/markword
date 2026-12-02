import TurndownService from 'turndown'

function elementAnchors(element: HTMLElement) {
  const values = [element.getAttribute('id'), element.tagName === 'A' ? element.getAttribute('name') : null]
  return [...new Set(values.filter((value): value is string => Boolean(value)))]
    .map(value => '<a id="' + value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '"></a>')
    .join('')
}

export function summaryToMarkdown(summary: HTMLElement | null, literalText = false, preserveAnchors = false) {
  const heading = summary?.querySelector<HTMLElement>(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6')
  const content = document.createElement('div')
  content.innerHTML = heading?.innerHTML ?? summary?.innerHTML ?? ''
  const anchors = preserveAnchors ? [summary, heading].filter((element): element is HTMLElement => Boolean(element)).map(elementAnchors).join('') : ''
  const title = anchors + htmlToMarkdown(content, literalText, preserveAnchors).replace(/\r?\n/g, ' ').replaceAll('</summary>', '&lt;/summary&gt;')
  const tag = heading?.tagName.toLowerCase()
  return `<summary>${tag ? `<${tag}>${title}</${tag}>` : title}</summary>`
}

export function htmlToMarkdown(body: HTMLElement | DocumentFragment, literalText = false, preserveAnchors = false): string {
  const converter = new TurndownService({
    headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced',
    blankReplacement: (_content, node) => {
      const block = (node as HTMLElement & { isBlock?: boolean }).isBlock
      const anchors = preserveAnchors ? elementAnchors(node) : ''
      return block ? '\n\n' + anchors + '\n\n' : anchors
    },
  })
  if (literalText) {
    const escape = converter.escape.bind(converter)
    converter.escape = (text) => escape(text).replace(/[$~]/g, '\\$&').replace(/^(#{1,6})$/gm, '\\$1')
  }
  converter.addRule('mathSource', {
    filter: (node) => node.hasAttribute('data-math-source'),
    replacement: (_content, node) => {
      let source = node.getAttribute('data-math-source') ?? ''
      try { source = decodeURIComponent(source) } catch { /* Keep plain source. */ }
      return node.getAttribute('data-math-display') === 'true' ? '\n\n$$\n' + source + '\n$$\n\n' : '$' + source + '$'
    },
  })
  converter.addRule('mermaidSource', {
    filter: (node) => node.hasAttribute('data-mermaid-source'),
    replacement: (_content, node) => {
      let source = node.getAttribute('data-mermaid-source') ?? ''
      try { source = decodeURIComponent(source) } catch { /* Keep plain source. */ }
      return '\n\n```mermaid\n' + source.replace(/\n$/, '') + '\n```\n\n'
    },
  })
  converter.addRule('strikethrough', {
    filter: (node) => ['DEL', 'S', 'STRIKE'].includes(node.nodeName),
    replacement: (content) => `~~${content}~~`,
  })
  converter.addRule('toggleSummary', {
    filter: 'summary',
    replacement: (_content, node) => summaryToMarkdown(node, literalText, preserveAnchors),
  })
  converter.addRule('toggle', {
    filter: 'details',
    replacement: (_content, node) => {
      const element = node as HTMLElement
      const summary = element.querySelector<HTMLElement>(':scope > summary')
      const content = element.querySelector(':scope > .markdown-toggle-content')
      const copy = element.cloneNode(true) as HTMLElement
      copy.querySelector(':scope > summary')?.remove()
      const body = converter.turndown(content?.innerHTML ?? copy.innerHTML)
      return `\n\n<details${element.hasAttribute('open') ? ' open' : ''}>\n${summaryToMarkdown(summary, literalText, preserveAnchors)}\n\n${body}\n\n</details>\n\n`
    },
  })
  converter.addRule('taskCheckbox', {
    filter: (node) => node.nodeName === 'INPUT' && (node as HTMLInputElement).type === 'checkbox',
    replacement: (_content, node) => (node as HTMLInputElement).checked ? '[x] ' : '[ ] ',
  })
  converter.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = Array.from((node as HTMLTableElement).rows, (row) =>
        Array.from(row.cells, (cell, index) => {
          const anchors = preserveAnchors ? elementAnchors(cell) + (index === 0 ? elementAnchors(row) + (row.parentElement?.firstElementChild === row ? elementAnchors(row.parentElement) : '') : '') : ''
          return (anchors + converter.turndown(cell.innerHTML)).replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|')
        }),
      )
      if (!rows.length) return ''
      const columns = Math.max(...rows.map((row) => row.length))
      const lines = rows.map((row) => `| ${Array.from({ length: columns }, (_, index) => row[index] || '').join(' | ')} |`)
      // Markdown tables use the first row as column headings.
      lines.splice(1, 0, `| ${Array(columns).fill('---').join(' | ')} |`)
      return `\n\n${lines.join('\n')}\n\n`
    },
  })
  if (preserveAnchors) converter.addRule('preservedAnchors', {
    filter: node => node.tagName !== 'SUMMARY' && Boolean(node.id || (node.tagName === 'A' && node.getAttribute('name'))),
    replacement: (content, node, options) => {
      const anchors = elementAnchors(node)
      const id = node.getAttribute('id')
      const name = node.tagName === 'A' ? node.getAttribute('name') : null
      node.removeAttribute('id')
      if (node.tagName === 'A') node.removeAttribute('name')
      // Run the usual rule after removing only the anchor attributes.
      const rule = converter.rules.forNode(node)
      const converted = rule.replacement?.(content, node, options) ?? content
      if (id !== null) node.setAttribute('id', id)
      if (name !== null) node.setAttribute('name', name)
      return (node as HTMLElement & { isBlock?: boolean }).isBlock
        ? '\n\n' + anchors + '\n\n' + converted
        : anchors + converted
    },
  })
  return converter.turndown(body)
}
