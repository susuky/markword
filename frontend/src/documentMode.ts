import MarkdownIt from 'markdown-it'
import type { DocumentMode } from './types'
import { materializeHtmlRuntimeStructure } from './htmlRuntimeState'

export const DOCUMENT_MODES = {
  markdown: { label: 'Markdown', extension: 'md', mime: 'text/markdown' },
  text: { label: 'Plain text', extension: 'txt', mime: 'text/plain' },
  mermaid: { label: 'Mermaid', extension: 'mmd', mime: 'text/plain' },
  html: { label: 'HTML editor', extension: 'html', mime: 'text/html' },
} as const

export function normalizeDocumentMode(value: unknown): DocumentMode {
  return value === 'text' || value === 'mermaid' || value === 'html' ? value : 'markdown'
}

const plainMarkdown = new MarkdownIt({ html: true, linkify: false, typographer: false })
const textBlocks = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TR', 'UL'])

function readableHtml(source: string) {
  const document = new DOMParser().parseFromString(materializeHtmlRuntimeStructure(source), 'text/html')
  document.querySelectorAll('script, style, template, noscript, [hidden], [aria-hidden="true"]').forEach((node) => node.remove())
  document.querySelectorAll<HTMLElement>('[style]').forEach((node) => {
    if (node.style.display === 'none' || node.style.visibility === 'hidden') node.remove()
  })
  return document
}

function htmlText(source: string) {
  const document = readableHtml(source)
  const visit = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (!(node instanceof Element)) return Array.from(node.childNodes, visit).join('')
    if (node.tagName === 'BR') return '\n'
    if (node.tagName === 'IMG') return node.getAttribute('alt') ?? ''
    const content = Array.from(node.childNodes, visit).join('')
    if (node.tagName === 'TD' || node.tagName === 'TH') return content + '\t'
    return textBlocks.has(node.tagName) ? '\n' + content + '\n' : content
  }
  return visit(document.body).replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Readable document content for search, word counts and previews. */
export function documentPlainText(source: string, mode: DocumentMode) {
  if (mode === 'html') return htmlText(source)
  if (mode === 'markdown') return htmlText(plainMarkdown.render(source))
  return source
}

export function documentHeadingTitle(source: string, mode?: DocumentMode) {
  const html = mode === 'html' || (!mode && /^\s*(?:<!doctype\s+html|<(?:html|head|body|main|article|section|div|h[1-6])(?:\s|>))/i.test(source))
  if (html) {
    const document = readableHtml(source)
    document.querySelectorAll('br').forEach(node => node.replaceWith(' '))
    return (document.body.querySelector('h1')?.textContent || document.querySelector('title')?.textContent
      || document.body.querySelector('h2, h3, h4, h5, h6')?.textContent)?.replace(/\s+/g, ' ').trim()
  }
  if (mode && mode !== 'markdown') return undefined
  let fence = ''
  for (const line of source.split('\n')) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (marker) { fence = fence === marker[1][0] ? '' : fence || marker[1][0]; continue }
    if (fence) continue
    const heading = line.match(/^(?:#\s+(.+)|[ \t]*<summary><h1>(.*)<\/h1><\/summary>[ \t]*)$/i)
    if (heading) return htmlText(plainMarkdown.render(heading[1] ?? heading[2])).replace(/\s+#+$/, '').trim()
  }
  return undefined
}

export function documentAsMarkdown(source: string, mode: DocumentMode) {
  if (mode === 'markdown') return source
  let fenceLength = 3
  for (const match of source.matchAll(/`+/g)) fenceLength = Math.max(fenceLength, match[0].length + 1)
  const fence = '`'.repeat(fenceLength)
  return `${fence}${mode === 'mermaid' || mode === 'html' ? mode : 'text'}\n${source}\n${fence}`
}
