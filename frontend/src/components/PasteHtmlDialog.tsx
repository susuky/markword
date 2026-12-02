import { useState } from 'react'
import { extractPastedHtml } from '../aiHtmlImport'
import { useI18n } from '../i18n'
import { Modal } from './Modal'
import '../pasteHtml.css'

export function PasteHtmlDialog({ initialValue = '', onOpen, onClose }: {
  initialValue?: string
  onOpen: (html: string) => Promise<void>
  onClose: () => void
}) {
  const { t } = useI18n()
  const [value, setValue] = useState(initialValue)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const close = () => { if (!opening) onClose() }
  const open = async () => {
    if (opening) return
    const html = extractPastedHtml(value, true)
    if (html === null) {
      setError(t('Paste an HTML page or an HTML code block.'))
      return
    }
    setOpening(true)
    setError('')
    try {
      await onOpen(html)
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('Could not open HTML. Try again.'))
    } finally {
      setOpening(false)
    }
  }

  return <Modal label={t('Paste HTML')} onClose={close} className="paste-html-overlay" closeOnBackdrop={false}>
    <form className="paste-html" onSubmit={(event) => { event.preventDefault(); void open() }} onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
        if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation() }
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void open()
      }
    }}>
      <h2>{t('Paste HTML')}</h2>
      <textarea aria-label={t('HTML source')} autoFocus spellCheck={false} autoCapitalize="off" autoCorrect="off"
        disabled={opening} value={value} placeholder="<!doctype html>…" aria-invalid={Boolean(error)}
        aria-describedby={error ? 'paste-html-error' : undefined}
        onPaste={(event) => {
          const field = event.currentTarget
          if (field.selectionStart !== 0 || field.selectionEnd !== field.value.length) return
          const pasted = event.clipboardData.getData('text/plain')
          if (!pasted) return
          event.preventDefault()
          setValue(pasted)
          setError('')
        }}
        onChange={(event) => { setValue(event.target.value); setError('') }} />
      {error ? <p id="paste-html-error" role="alert">{error}</p> : null}
      <footer>
        <button type="button" disabled={opening} onClick={close}>{t('Cancel')}</button>
        <button type="submit" disabled={opening || !value.trim()}>{t(opening ? 'Opening…' : 'Open HTML')}</button>
      </footer>
    </form>
  </Modal>
}
