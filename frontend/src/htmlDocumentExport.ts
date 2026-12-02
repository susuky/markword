import { createStaticHtml } from './htmlEditing'
import type { ExportSettings } from './exportSettings'

/** Freeze values captured from the running page into readable document content. */
export function prepareHtmlDocumentExport(source: string) {
  const document = new DOMParser().parseFromString(createStaticHtml(source), 'text/html')
  for (const control of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')) {
    if (control instanceof HTMLInputElement && ['hidden', 'file'].includes(control.type)) { control.remove(); continue }
    const text = control instanceof HTMLSelectElement
      ? Array.from(control.selectedOptions, option => option.textContent ?? '').join(', ')
      : control instanceof HTMLInputElement && control.type === 'password'
        ? '•'.repeat([...control.value].length)
        : control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type)
          ? (control.checked ? '☑' : '☐') + ' '
          : control.value
    const value = document.createElement('span')
    for (const name of ['id', 'class', 'style', 'aria-label']) {
      const attribute = control.getAttribute(name)
      if (attribute !== null) value.setAttribute(name, attribute)
    }
    value.style.whiteSpace = 'pre-wrap'
    value.textContent = text
    control.replaceWith(value)
  }
  document.querySelectorAll('details').forEach(element => element.setAttribute('open', ''))
  return '<!doctype html>\n' + document.documentElement.outerHTML
}

/** Keep these page rules in sync with backend.export_html.html_page_css. */
export function htmlDocumentPageCss(settings: ExportSettings) {
  const width = settings.pageSize === 'Letter' ? 215.9 : 210
  return `@page{size:${settings.pageSize};margin:${settings.marginMm}mm}html,body{font-size:${settings.fontSize}px!important}body{box-sizing:border-box;margin:0;max-width:${width - settings.marginMm * 2}mm}img,svg{max-width:100%;height:auto}`
}

export function htmlDocumentWithSettings(source: string, settings: ExportSettings) {
  const document = new DOMParser().parseFromString(source, 'text/html')
  document.querySelectorAll('style[data-markword-export-page]').forEach(element => element.remove())
  const style = document.createElement('style')
  style.setAttribute('data-markword-export-page', '')
  style.textContent = htmlDocumentPageCss(settings)
  document.head.append(style)
  return '<!doctype html>\n' + document.documentElement.outerHTML
}
