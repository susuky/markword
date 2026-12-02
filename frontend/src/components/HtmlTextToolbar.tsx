import { Bold, Italic, Underline, Strikethrough, Code2, Highlighter, Link2, Eraser, Unlink, TextSelect, X, MoreHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { isEditableLink } from '../htmlEditing'
import type { HtmlRichCommand, HtmlTextSelection } from '../htmlRichText'
import '../htmlRichText.css'

export function HtmlTextToolbar({ selection, onCommand }: { selection: HtmlTextSelection; onCommand: (command: HtmlRichCommand, value?: string) => void }) {
  const { t } = useI18n()
  const toolsRef = useRef<HTMLDivElement>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [linkError, setLinkError] = useState(false)
  useEffect(() => {
    if (!moreOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (!toolsRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [moreOpen])
  const command = (name: HtmlRichCommand, value?: string) => {
    onCommand(name, value)
    setMoreOpen(false)
  }
  const commands = [
    ['bold', 'Bold', Bold], ['italic', 'Italic', Italic], ['underline', 'Underline', Underline], ['highlight', 'Highlight', Highlighter],
  ] as const
  const secondaryCommands = [['strike', 'Strikethrough', Strikethrough], ['code', 'Inline code', Code2]] as const
  return <div ref={toolsRef} className="html-text-tools" data-active={selection.active || linkOpen} data-expanded={moreOpen}>
    <div className="html-text-toolbar" role="toolbar" aria-label={t('Text formatting')}>
      <select aria-label={t('Text style')} value={['p','h1','h2','h3','blockquote'].includes(selection.block) ? selection.block : 'p'} disabled={!selection.active} onChange={event => command('block', event.target.value)}>
        <option value="p">{t('Paragraph')}</option>
        <option value="h1">{t('Heading 1')}</option>
        <option value="h2">{t('Heading 2')}</option>
        <option value="h3">{t('Heading 3')}</option>
        <option value="blockquote">{t('Quote')}</option>
      </select>
      <span className="html-text-divider" aria-hidden="true" />
      {commands.map(([name, label, Icon]) => <button key={name} type="button" aria-label={t(label)} title={t(label)} disabled={!selection.active} aria-pressed={selection[name]} onMouseDown={event => event.preventDefault()} onClick={() => command(name)}><Icon size={17} aria-hidden="true" /></button>)}
      <button type="button" className="html-text-more" aria-label={t('More formatting')} title={t('More formatting')} aria-expanded={moreOpen} aria-controls="html-text-overflow" disabled={!selection.active} onMouseDown={event => event.preventDefault()} onClick={() => setMoreOpen(open => !open)}><MoreHorizontal size={20} aria-hidden="true" /></button>
      <div id="html-text-overflow" className="html-text-overflow" role="group" aria-label={t('More formatting')}>
        {secondaryCommands.map(([name, label, Icon]) => <button key={name} type="button" aria-label={t(label)} title={t(label)} disabled={!selection.active} aria-pressed={selection[name]} onMouseDown={event => event.preventDefault()} onClick={() => command(name)}><Icon size={17} aria-hidden="true" /></button>)}
        <label className="html-text-color" title={t('Text color')}><span aria-hidden="true">A</span><input type="color" aria-label={t('Text color')} disabled={!selection.active} value={selection.color} onChange={event => command('color', event.target.value)} /></label>
        <label className="html-highlight-color" title={t('Highlight color')}><Highlighter size={17} aria-hidden="true" /><input type="color" aria-label={t('Highlight color')} disabled={!selection.active} defaultValue="#fff1a8" onChange={event => command('highlight', event.target.value)} /></label>
        <span className="html-text-divider" aria-hidden="true" />
        <button type="button" aria-label={t('Insert link')} title={t('Insert link')} disabled={!selection.active} aria-pressed={Boolean(selection.link)} onMouseDown={event => event.preventDefault()} onClick={() => { setUrl(selection.link); setLinkError(false); setMoreOpen(false); setLinkOpen(open => !open) }}><Link2 size={17} aria-hidden="true" /></button>
        <button type="button" aria-label={t('Clear formatting')} title={t('Clear formatting')} disabled={!selection.active} onMouseDown={event => event.preventDefault()} onClick={() => command('clear')}><Eraser size={17} aria-hidden="true" /></button>
        <button type="button" aria-label={t('Select all text')} title={t('Select all text')} disabled={!selection.active} onMouseDown={event => event.preventDefault()} onClick={() => command('selectAll')}><TextSelect size={17} aria-hidden="true" /></button>
        <select aria-label={t('Text alignment')} value={['left','center','right','justify'].includes(selection.align) ? selection.align : 'left'} disabled={!selection.active} onChange={event => command('align', event.target.value)}>
          <option value="left">{t('Align left')}</option>
          <option value="center">{t('Align center')}</option>
          <option value="right">{t('Align right')}</option>
          <option value="justify">{t('Justify')}</option>
        </select>
      </div>
    </div>
    {linkOpen && <form className="html-text-link-form" onSubmit={event => {
      event.preventDefault()
      if (!isEditableLink(url)) { setLinkError(true); return }
      command('link', url.trim())
      setLinkOpen(false)
    }}>
      <input type="url" aria-label={t('Text link address')} placeholder="https://" autoFocus value={url} onChange={event => { setUrl(event.target.value); setLinkError(false) }} />
      <button type="submit">{t('Apply link')}</button>
      {selection.link && <button type="button" aria-label={t('Remove link')} onClick={() => { command('unlink'); setLinkOpen(false) }}><Unlink size={17} aria-hidden="true" /></button>}
      <button type="button" aria-label={t('Close link editor')} onClick={() => setLinkOpen(false)}><X size={17} aria-hidden="true" /></button>
      {linkError && <span role="alert">{t('Enter a valid address, such as https://example.com.')}</span>}
    </form>}
  </div>
}
