import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { findVisualMatches, paintVisualMatches, readVisualBookmark, restoreVisualBookmark, revealVisualMatch, visualBookmark, type VisualBookmark, type VisualMatch } from '../visualSearch'
import '../visualSearch.css'

interface VisualSearchProps {
  open: boolean
  request: number
  initialQuery?: string
  version: unknown
  getRoot: () => HTMLElement | null
  acceptText?: (node: Text) => boolean
  onReplace: (matches: VisualMatch[], replacement: string) => boolean
  onClose: () => void
}

export function VisualSearch({ open, request, initialQuery, version, getRoot, acceptText, onReplace, onClose }: VisualSearchProps) {
  const { t } = useI18n()
  const inputRef = useRef<HTMLInputElement>(null)
  const returnFocusRef = useRef<VisualBookmark | null>(null)
  const replacedFocusRef = useRef(false)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [matchCase, setMatchCase] = useState(false)
  const [matches, setMatches] = useState<VisualMatch[]>([])
  const [active, setActive] = useState(0)
  const activeRef = useRef(0)
  const [revision, setRevision] = useState(0)

  useLayoutEffect(() => {
    if (!open) return
    const root = getRoot()
    const bookmark = root && readVisualBookmark(root)
    if (initialQuery !== undefined) {
      setQuery(initialQuery)
      setMatchCase(false)
      setReplaceOpen(false)
      activeRef.current = 0
      returnFocusRef.current = null
      replacedFocusRef.current = false
    } else if (bookmark) {
      returnFocusRef.current = bookmark
      const selected = bookmark.text.slice(bookmark.from, bookmark.to)
      if (selected && !selected.includes('\n') && selected.length < 256) { setQuery(selected); activeRef.current = 0 }
    }
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [open, request, initialQuery, getRoot])

  useEffect(() => {
    if (!open) return
    const root = getRoot()
    if (!root) return
    let frame = 0
    const scan = () => {
      const found = findVisualMatches(root, query, matchCase, acceptText)
      const index = Math.min(activeRef.current, Math.max(0, found.length - 1))
      activeRef.current = index
      setActive(index)
      setMatches(found)
      if (found[index]) {
        const match = found[index]
        if (!replacedFocusRef.current) returnFocusRef.current = visualBookmark(root, match.element, match.from, match.to)
        revealVisualMatch(match)
      }
    }
    scan()
    const observer = new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(scan) })
    observer.observe(root, { childList: true, characterData: true, subtree: true })
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [open, query, matchCase, version, revision, getRoot, acceptText])

  useEffect(() => {
    const root = open && getRoot()
    if (root) return paintVisualMatches(root, matches, active)
  }, [open, getRoot, matches, active, version])

  const close = () => {
    const bookmark = returnFocusRef.current
    onClose()
    const root = getRoot()
    if (root && bookmark) restoreVisualBookmark(root, bookmark)
  }
  const navigate = (direction: number) => {
    if (!matches.length) return
    replacedFocusRef.current = false
    const index = (activeRef.current + direction + matches.length) % matches.length
    activeRef.current = index
    setActive(index)
    const match = matches[index]
    const root = getRoot()
    if (root) returnFocusRef.current = visualBookmark(root, match.element, match.from, match.to)
    revealVisualMatch(match)
  }
  const replace = (all: boolean) => {
    const root = getRoot()
    if (!root) return
    const found = findVisualMatches(root, query, matchCase, acceptText)
    const match = found[Math.min(activeRef.current, found.length - 1)]
    if (!match) return
    returnFocusRef.current = visualBookmark(root, match.element, match.to)
    replacedFocusRef.current = true
    if (onReplace(all ? found : [match], replacement)) setRevision(value => value + 1)
  }

  if (!open) return null
  return <div className="visual-search" role="search" aria-label={t('Find and replace')} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    else if (event.key === 'Enter' && event.target === inputRef.current) { event.preventDefault(); navigate(event.shiftKey ? -1 : 1) }
  }}>
    <div className="visual-search__row">
      <button type="button" className="visual-search__icon" aria-label={t('Show replace')} aria-expanded={replaceOpen} onClick={() => setReplaceOpen(value => !value)}>{replaceOpen ? <ChevronDown size={17} /> : <ChevronRight size={17} />}</button>
      <input ref={inputRef} type="text" aria-label={t('Find in document')} placeholder={t('Find in document')} value={query} onChange={event => { setQuery(event.target.value); activeRef.current = 0; replacedFocusRef.current = false }} />
      <button type="button" className="visual-search__case" aria-label={t('Match case')} title={t('Match case')} aria-pressed={matchCase} onClick={() => { setMatchCase(value => !value); activeRef.current = 0; replacedFocusRef.current = false }}>Aa</button>
      <output aria-live="polite" aria-label={t('Search results')}>{query && !matches.length ? t('No results') : t('{current} of {total}', { current: matches.length ? active + 1 : 0, total: matches.length })}</output>
      <button type="button" className="visual-search__icon" aria-label={t('Previous match')} title={t('Previous match')} disabled={!matches.length} onClick={() => navigate(-1)}><ArrowUp size={17} /></button>
      <button type="button" className="visual-search__icon" aria-label={t('Next match')} title={t('Next match')} disabled={!matches.length} onClick={() => navigate(1)}><ArrowDown size={17} /></button>
      <button type="button" className="visual-search__icon" aria-label={t('Close search')} title={t('Close search')} onClick={close}><X size={17} /></button>
    </div>
    {replaceOpen && <div className="visual-search__row visual-search__replacement">
      <input type="text" aria-label={t('Replace with')} placeholder={t('Replace with')} value={replacement} onChange={event => setReplacement(event.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); replace(false) }
      }} />
      <button type="button" disabled={!matches.length} onClick={() => replace(false)}>{t('Replace')}</button>
      <button type="button" disabled={!matches.length} onClick={() => replace(true)}>{t('Replace all')}</button>
    </div>}
  </div>
}
