const htmlElement = /^(?:<!--[\s\S]*?-->\s*)*<(?:html|head|body|main|article|section|div|h[1-6]|p|ul|ol|li|table|form|style|header|footer|nav|aside|details|svg|figure|blockquote|pre|dl|img|hr|br)\b[^>]*>/i

/** Recognize pasted HTML without rewriting the source the user will edit. */
export function extractPastedHtml(text: string, allowFragment = false): string | null {
  let source = text
  let fenced = false
  const trimmed = text.trim()
  const opening = /^(`{3,}|~{3,})[ \t]*(?:html|htm)[ \t]*\r?\n/i.exec(trimmed)
  if (opening) {
    const body = trimmed.slice(opening[0].length)
    const marker = opening[1][0]
    const closing = new RegExp('^ {0,3}' + marker + '{' + opening[1].length + ',}[ \\t]*\\r?$', 'm').exec(body)
    if (!closing || body.slice(closing.index + closing[0].length).trim()) return null
    source = body.slice(0, closing.index)
    fenced = true
  }
  const content = source.trim()
  if (!content) return null
  const page = /^(?:<!--[\s\S]*?-->\s*)*(?:<!doctype\s+html\b[^>]*>\s*)?<html\b[^>]*>[\s\S]*<\/html\s*>$/i.test(content)
  if (page || ((fenced || allowFragment) && htmlElement.test(content))) return source
  return null
}
