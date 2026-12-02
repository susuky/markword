import { BookOpen, CalendarCheck, Columns3, GraduationCap, PenLine, X } from 'lucide-react'
import { listDocumentTemplates, type DocumentTemplate } from '../documentTemplates'
import { useI18n } from '../i18n'
import { Modal } from './Modal'
import '../templatePicker.css'

const icons = { 'class-notes': GraduationCap, comparison: Columns3, 'reading-notes': BookOpen, 'study-plan': CalendarCheck, 'essay-plan': PenLine }

export function TemplatePicker({ onChoose, onClose }: { onChoose: (template: DocumentTemplate) => void; onClose: () => void }) {
  const { locale, t } = useI18n()
  return <Modal label={t('Templates')} onClose={onClose} className="template-picker-overlay">
    <section className="template-picker">
      <header><h2>{t('Templates')}</h2><button type="button" className="icon-button" aria-label={t('Close templates')} onClick={onClose}><X size={20} /></button></header>
      <div className="template-grid">{listDocumentTemplates(locale).map(template => {
        const Icon = icons[template.id as keyof typeof icons]
        return <button type="button" className="template-card" key={template.id} aria-label={template.name} onClick={() => onChoose(template)}>
          <div className={`template-thumbnail template-thumbnail--${template.id}`} aria-hidden="true">
            <div className="template-thumbnail-title" />
            <div className="template-thumbnail-rule" />
            <div className="template-thumbnail-layout">
              <div><i /><i /><i /><i /></div><div><i /><i /><i /><i /></div>
            </div>
            <div className="template-thumbnail-summary" />
          </div>
          <span className="template-card-title"><Icon size={18} aria-hidden="true" />{template.name}</span>
          <span className="template-card-description">{template.description}</span>
        </button>
      })}</div>
    </section>
  </Modal>
}
