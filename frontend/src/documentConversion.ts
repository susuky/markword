import DOMPurify from 'dompurify'
import { assetMarkdownUrl } from './assets'
import { htmlToMarkdown } from './htmlToMarkdown'
import { countMergedCells, type ImportWarning } from './importSummary'
import type { DocumentMode, ThemeName } from './types'

export async function convertDocumentFormat(source: string, from: DocumentMode, to: DocumentMode, theme: ThemeName, mermaidFontSize: number) {
  if (from === 'markdown' && to === 'html') {
    const { renderHtmlSnapshot } = await import('./htmlExport')
    const snapshot = await renderHtmlSnapshot(source, 'markdown', theme, mermaidFontSize)
    const document = new DOMParser().parseFromString(snapshot.html, 'text/html')
    document.querySelectorAll<HTMLElement>('[data-markword-asset-path]').forEach(element => {
      const path = element.dataset.markwordAssetPath!
      element.setAttribute(element.tagName === 'A' ? 'href' : 'src', assetMarkdownUrl(path))
      element.removeAttribute('data-markword-asset-path')
    })
    document.querySelectorAll('input[type="checkbox"]').forEach(input => input.removeAttribute('disabled'))
    document.querySelectorAll('*').forEach(element => {
      for (const attribute of Array.from(element.attributes)) {
        if (attribute.name.startsWith('data-source-') || attribute.name === 'data-markdown-virtual') element.removeAttribute(attribute.name)
      }
      element.classList.remove('is-loading')
      if (!element.className) element.removeAttribute('class')
    })
    const styles = '<style data-markword-conversion-style>' +
      'body{box-sizing:border-box;max-width:880px;margin:32px auto;padding:0 24px;font:16px/1.75 system-ui,sans-serif;color:#262626}' +
      'h1,h2,h3{line-height:1.3}h1{font-size:2rem}h2{font-size:1.5rem}p,ul,ol,blockquote,table,pre{margin:1em 0}' +
      'table{width:100%;border-collapse:collapse}th,td{border:1px solid #cbd5d1;padding:8px 12px;text-align:left}' +
      'pre{white-space:pre-wrap;padding:16px;background:#f4f6f5;border-radius:6px}blockquote{margin-left:0;padding-left:16px;border-left:3px solid #91aaa1}' +
      'img,svg,video{max-width:100%;height:auto}a{color:#176f60}' + snapshot.css + '</style>'
    return {
      content: '<!doctype html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + styles + '</head><body>\n' + document.body.innerHTML + '\n</body></html>',
      warnings: [] as ImportWarning[],
    }
  }
  if (from !== 'html' || to !== 'markdown') return { content: source, warnings: [] as ImportWarning[] }

  const document = new DOMParser().parseFromString(source, 'text/html')
  // Their rendered SVG/MathML can be discarded here because Turndown restores
  // the source-bearing wrapper as editable Markdown.
  document.querySelectorAll('[data-mermaid-source], [data-math-source]').forEach(element => { element.textContent = element.getAttribute('data-mermaid-source') || element.getAttribute('data-math-source') || ' ' })
  const warnings: ImportWarning[] = []
  if (document.querySelector('style:not([data-markword-conversion-style]), [style], link[rel="stylesheet"]')) warnings.push({
    message: 'HTML styles stay in the original document. The Markdown copy keeps headings, lists, tables, and emphasis.', count: 1,
  })
  const interactive = document.querySelectorAll('script, form, button, input:not([type="checkbox"]), select, textarea, iframe, object, embed').length
    + Array.from(document.querySelectorAll('*')).filter(element => Array.from(element.attributes).some(attribute => /^on/i.test(attribute.name))).length
  if (interactive) warnings.push({
    message: 'Interactive HTML stays in the original document. The Markdown copy contains its readable text.', count: interactive,
  })
  const complex = countMergedCells(document) + document.querySelectorAll('svg, math, canvas, video, audio, iframe, object, embed').length
  if (complex) warnings.push({
    message: 'Merged cells, diagrams, or embedded content stay in the original HTML document.', count: complex,
  })
  const body = DOMPurify.sanitize(document.body, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['style', 'srcset'],
    ADD_TAGS: ['input'],
    ADD_ATTR: ['type', 'checked'],
  })
  return { content: htmlToMarkdown(body, false, true), warnings }
}
