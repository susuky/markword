import { Archive, Check, ChevronDown, Code2, Download, FileDown, FileText, Palette, Save, Type, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { IS_STATIC_DEPLOYMENT } from '../deployment'
import { DOCUMENT_MODES } from '../documentMode'
import { useI18n } from '../i18n'
import { EXPORT_STYLES, THEME_META, THEMES } from '../themeConfig'
import { DEFAULT_PREVIEW_TYPOGRAPHY, MARKDOWN_FONT_SIZE_RANGE, MERMAID_FONT_SIZE_RANGE } from '../typography'
import type { DocumentMode, ExportStyleName, ThemeName } from '../types'
import { FontSizeMenu } from './FontSizeMenu'

export function ToolbarMenu({ label, trigger, children, disabled = false, primary = false }: {
  label: string
  trigger: ReactNode
  children: (close: () => void) => ReactNode
  disabled?: boolean
  primary?: boolean
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div className="menu-wrap" ref={rootRef} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false)
    }}>
      <button ref={triggerRef} className={`toolbar-button ${primary ? 'export-trigger' : ''} ${open ? 'is-active' : ''}`} type="button" aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen((value) => !value)}>
        {trigger}<ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? children(() => { setOpen(false); triggerRef.current?.focus() }) : null}
    </div>
  )
}

export function PreviewSettings({ theme, onThemeChange, markdownSize, mermaidSize, onMarkdownSizeChange, onMermaidSizeChange, onReset }: {
  theme: ThemeName
  onThemeChange: (theme: ThemeName) => void
  markdownSize: number
  mermaidSize: number
  onMarkdownSizeChange: (size: number) => void
  onMermaidSizeChange: (size: number) => void
  onReset: () => void
}) {
  const { t } = useI18n()
  return (
    <>
      <ToolbarMenu label={t('Preview theme: {theme}', { theme: t(THEME_META[theme].label) })} trigger={<><Palette size={16} aria-hidden="true" /><span>{t(THEME_META[theme].label)}</span></>}>
        {(close) => <div className="theme-menu" role="dialog" aria-label={t('Preview theme')}>
          <div className="menu-heading"><strong>{t('Preview theme')}</strong><span>{t('Also applied to exported documents')}</span></div>
          <div className="theme-menu__grid">{THEMES.map((name) => {
            const meta = THEME_META[name]
            return <button key={name} type="button" className={name === theme ? 'is-selected' : ''} aria-pressed={name === theme} onClick={() => { onThemeChange(name); close() }}>
              <span className="theme-palette" aria-hidden="true" style={{ '--swatch-bg': meta.background, '--swatch-code': meta.code, '--swatch-accent': meta.accent } as CSSProperties} />
              <span className="theme-option-copy"><strong>{t(meta.label)}</strong><small>{t(meta.description)}</small></span>
              {name === theme ? <Check size={16} aria-hidden="true" /> : null}
            </button>
          })}</div>
        </div>}
      </ToolbarMenu>
      <ToolbarMenu label={t('Font size settings')} trigger={<><Type size={17} aria-hidden="true" /><span className="font-size-label">{t('Font size')}</span></>}>
        {() => <FontSizeMenu markdownSize={markdownSize} mermaidSize={mermaidSize} markdownRange={MARKDOWN_FONT_SIZE_RANGE} mermaidRange={MERMAID_FONT_SIZE_RANGE} markdownDefault={DEFAULT_PREVIEW_TYPOGRAPHY.markdownFontSize} mermaidDefault={DEFAULT_PREVIEW_TYPOGRAPHY.mermaidFontSize} onMarkdownSizeChange={onMarkdownSizeChange} onMermaidSizeChange={onMermaidSizeChange} onReset={onReset} />}
      </ToolbarMenu>
    </>
  )
}

export function ExportMenu({ mode, disabled, exporting, clientExporting, exportStyle, onStyleChange, onPreview, hasAssets, onSource, onSaveAs, onProject, onWorkspace, onHtml, onExport }: {
  mode: DocumentMode
  disabled: boolean
  exporting: 'pdf' | 'docx' | null
  clientExporting: 'html' | 'project' | null
  exportStyle: ExportStyleName
  onStyleChange: (style: ExportStyleName) => void
  onPreview: () => void
  hasAssets: boolean
  onSource: () => void
  onSaveAs?: () => void
  onProject: (scope: 'all' | 'document') => void
  onWorkspace: () => void
  onHtml: () => void
  onExport: (format: 'pdf' | 'docx') => void
}) {
  const { t } = useI18n()
  const busy = Boolean(exporting || clientExporting)
  const pdfHint = mode !== 'html' || IS_STATIC_DEPLOYMENT
    ? IS_STATIC_DEPLOYMENT ? t('Not available here. Download HTML and print to PDF.') : hasAssets ? t('Supports PNG, JPEG, GIF, WebP and BMP images') : t('Uses the {style} print layout', { style: t(EXPORT_STYLES[exportStyle].label) })
    : ''
  const wordHint = mode !== 'html' || IS_STATIC_DEPLOYMENT
    ? IS_STATIC_DEPLOYMENT ? t('Word export is not available in this edition.') : hasAssets ? t('Supports PNG, JPEG, GIF, WebP and BMP images') : t('Uses the current palette and remains editable')
    : ''
  const htmlHint = mode === 'html' ? t('Embeds local images, styles and scripts') : t('Embeds the {style} layout, editable source and local assets', { style: t(EXPORT_STYLES[exportStyle].label) })
  return (
    <ToolbarMenu primary disabled={busy} label={t(busy ? 'Preparing download…' : 'Export')} trigger={<><Download size={17} aria-hidden="true" /><span>{t(busy ? 'Preparing download…' : 'Export')}</span></>}>
      {(close) => <div className="export-menu" role="dialog" aria-label={t('Download and export')}>
        <div className="export-menu__heading">
          <strong>{t('Export')}</strong>
          <button type="button" disabled={disabled} aria-label={t('Export settings and preview')} title={t('Export settings and preview')} onClick={() => { close(); onPreview() }}><Settings2 size={18} aria-hidden="true" /><span>{t('Preview')}</span></button>
        </div>
        {mode !== 'html' ? <details className="export-style-picker">
          <summary title={t('Layouts apply to HTML and PDF')}>
            <span>{t('Document layout')}</span>
            <strong>{t(EXPORT_STYLES[exportStyle].label)}</strong>
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <div>{(Object.keys(EXPORT_STYLES) as ExportStyleName[]).map((name) => <button key={name} type="button" className={name === exportStyle ? 'is-selected' : ''} aria-pressed={name === exportStyle} onClick={() => onStyleChange(name)}>
            <strong>{t(EXPORT_STYLES[name].label)}</strong><small>{t(EXPORT_STYLES[name].description)}</small>
          </button>)}</div>
        </details> : null}
        <div className="export-menu__section">
          <span>{t('Document formats')}</span>
          {onSaveAs ? <button type="button" disabled={disabled} aria-label={t('Save as…') + ' ' + t('Choose a file name and location')} onClick={() => { close(); onSaveAs() }}><Save size={18} aria-hidden="true" /><span><strong>{t('Save as…')}</strong></span></button> : null}
          <button type="button" disabled={disabled} aria-label={(mode === 'html' ? 'HTML' : t(DOCUMENT_MODES[mode].label)) + ' ' + t('Keep the editable source')} onClick={() => { close(); onSource() }}><FileDown size={18} aria-hidden="true" /><span><strong>{mode === 'html' ? 'HTML' : t(DOCUMENT_MODES[mode].label)}</strong></span></button>
          <button type="button" disabled={disabled} aria-label={t('Portable HTML') + ' ' + htmlHint} title={htmlHint} onClick={() => { close(); onHtml() }}><Code2 size={18} aria-hidden="true" /><span><strong>{t('Portable HTML')}</strong><small>{t('Includes local assets')}</small></span></button>
          <button type="button" disabled={disabled || IS_STATIC_DEPLOYMENT} aria-label={'PDF' + (pdfHint ? ' ' + pdfHint : '')} title={pdfHint || undefined} onClick={() => { close(); onExport('pdf') }}><Download size={18} aria-hidden="true" /><span><strong>PDF</strong>{IS_STATIC_DEPLOYMENT ? <small>{pdfHint}</small> : null}</span></button>
          <button type="button" disabled={disabled || IS_STATIC_DEPLOYMENT} aria-label={'Word' + (wordHint ? ' ' + wordHint : '')} title={wordHint || undefined} onClick={() => { close(); onExport('docx') }}><FileText size={18} aria-hidden="true" /><span><strong>Word</strong>{IS_STATIC_DEPLOYMENT ? <small>{wordHint}</small> : null}</span></button>
          {hasAssets && !IS_STATIC_DEPLOYMENT ? <span>{t('For video, audio and other attachments, use a ZIP.')}</span> : null}
        </div>
        <div className="export-menu__section">
          <span>{t('ZIP archives')}</span>
          <button type="button" disabled={disabled} aria-label={t('Project ZIP') + ' ' + t('Document and referenced local assets')} onClick={() => { close(); onProject('document') }}><Archive size={18} aria-hidden="true" /><span><strong>{t('Project ZIP')}</strong><small>{t('Document + used assets')}</small></span></button>
          <button type="button" disabled={disabled} onClick={() => { close(); onProject('all') }}><Archive size={18} aria-hidden="true" /><span><strong>{t('Document + asset library ZIP')}</strong><small>{t('Current document and all local assets; revisions not included')}</small></span></button>
          <button type="button" onClick={() => { close(); onWorkspace() }}><Archive size={18} aria-hidden="true" /><span><strong>{t('All documents ZIP')}</strong><small>{t('Documents, folders, tags and local assets')}</small></span></button>
        </div>
      </div>}
    </ToolbarMenu>
  )
}
