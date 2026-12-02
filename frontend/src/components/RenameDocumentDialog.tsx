import { useState } from 'react'
import { useI18n } from '../i18n'
import { Modal } from './Modal'

export function RenameDocumentDialog({ initialName, onRename, onClose }: {
  initialName: string
  onRename: (name: string) => Promise<void>
  onClose: () => void
}) {
  const { t } = useI18n()
  const [name, setName] = useState(initialName)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const close = () => { if (!saving) onClose() }
  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed || saving) return
    setSaving(true)
    setError('')
    try {
      await onRename(trimmed)
      onClose()
    } catch (error) {
      setError(error instanceof Error ? error.message : t('Could not update the document. Please try again.'))
    } finally {
      setSaving(false)
    }
  }

  return <Modal label={t('Rename document')} onClose={close} className="rename-overlay">
    <form className="document-rename" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <h2>{t('Rename document')}</h2>
      <input aria-label={t('Document name')} autoFocus maxLength={120} disabled={saving} value={name}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => { setName(event.target.value); setError('') }}
        onKeyDown={(event) => {
          if ((event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) && (event.key === 'Enter' || event.key === 'Escape')) { event.preventDefault(); event.stopPropagation() }
        }} />
      {error && <p className="document-rename__error" role="alert">{error}</p>}
      <div className="document-rename__actions">
        <button type="button" disabled={saving} onClick={close}>{t('Cancel')}</button>
        <button type="submit" disabled={saving || !name.trim()}>{t(saving ? 'Saving…' : 'Save name')}</button>
      </div>
    </form>
  </Modal>
}
