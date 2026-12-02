import { markdownBlockInsertion } from '../markdownInsertion'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { html } from '@codemirror/lang-html'
import { indentWithTab, insertNewline, insertNewlineKeepIndent, isolateHistory, undo, redo } from '@codemirror/commands'
import { foldAll, foldEffect, foldedRanges, indentUnit, syntaxTree, unfoldAll } from '@codemirror/language'
import { findNext, openSearchPanel, SearchQuery, setSearchQuery } from '@codemirror/search'
import { Compartment, EditorSelection, EditorState, Prec, Transaction, type ChangeSet } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { forwardRef, useCallback, useEffect, useLayoutEffect, useImperativeHandle, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { continueMarkdownLine, enterToggleSummary, removeMarkdownMarker, renumberAfterDeletion } from '../editorCommands'
import { loadEditorFolding, saveEditorFolding } from '../editorFolding'
import type { DocumentMode } from '../types'
import { tableAtPosition, tableMarkdown, type TableEdit } from '../tableEditing'
import type { TableLayout } from '../tableLayout'
import { TableEditor } from './TableEditor'
import { textChanges } from '../textChanges'

function modeExtensions(mode: DocumentMode) {
  if (mode === 'html') return [html(), Prec.high(keymap.of([indentWithTab]))]
  return mode === 'markdown' ? [
    markdown({ base: markdownLanguage, addKeymap: false }),
    renumberAfterDeletion,
    EditorView.inputHandler.of((view, from, to, text) => {
      if (text !== ' ' || from !== to || view.composing) return false
      const line = view.state.doc.lineAt(from)
      const prefix = view.state.doc.sliceString(line.from, from)
      const task = prefix.match(/^((?:[ \t]*>[ \t]?)*[ \t]*)\[([ xX]?)\]$/)
      const quote = prefix.match(/^([ \t]*)"$/)
      const toggle = prefix.match(/^([ \t]*)>$/)
      if (!task && !quote && !toggle) return false
      const syntax = syntaxTree(view.state).resolveInner(Math.max(line.from, from - 1), -1)
      let node: typeof syntax | null = syntax
      while (node) {
        if (node.name === 'FencedCode' || node.name === 'CodeBlock') return false
        node = node.parent
      }
      let insert: string
      let cursor: number
      let end = from
      if (task) {
        insert = task[1] + '- [' + (task[2] || ' ') + '] '
        cursor = insert.length
      } else if (quote) {
        insert = quote[1] + '> '
        cursor = insert.length
        // CodeMirror auto-closes double quotes; consume the paired closing
        // quote when the opening quote becomes a block shortcut.
        if (view.state.doc.sliceString(from, from + 1) === '"') end = from + 1
      } else {
        // Notion's > shortcut creates a collapsible block. Imported "> text"
        // still parses as a standard Markdown blockquote.
        const indent = toggle![1]
        const title = view.state.doc.sliceString(from, line.to)
        const opening = indent + '<details open>\n' + indent + '<summary>'
        insert = opening + title + '</summary>\n\n' + indent + '</details>'
        cursor = opening.length
        end = line.to
      }
      view.dispatch({
        changes: { from: line.from, to: end, insert },
        selection: EditorSelection.cursor(line.from + cursor),
        scrollIntoView: true,
        annotations: [Transaction.userEvent.of('input'), isolateHistory.of('full')],
      })
      return true
    }),
    indentUnit.of('    '),
    Prec.high(keymap.of([
      { key: 'Enter', run: enterToggleSummary },
      { key: 'Enter', run: continueMarkdownLine },
      { key: 'Enter', run: insertNewlineKeepIndent },
      { key: 'Shift-Enter', run: insertNewline },
      { key: 'Backspace', run: removeMarkdownMarker },
      indentWithTab,
    ])),
  ] : Prec.high(keymap.of([
    { key: 'Enter', run: mode === 'text' ? insertNewline : insertNewlineKeepIndent },
    { key: 'Shift-Enter', run: insertNewline },
    ...(mode === 'mermaid' ? [indentWithTab] : []),
  ]))
}

export interface EditorHandle {
  replaceFromPreview: (value: string, target: Element | null) => void
  replaceFromRemote: (value: string, changes: ChangeSet) => void
  undo: () => void
  redo: () => void
  scrollToLine: (line: number) => void
  jumpToLine: (line: number) => void
  focus: () => void
  cursorPosition: () => number | undefined
  search: (query?: string) => void
  insert: (text: string, cursorOffset?: number) => void
  insertBlock: (text: string) => void
  foldAll: () => void
  unfoldAll: () => void
  editTable: (line?: number) => void
  resizeTable: (line: number, layout: TableLayout, source: string) => boolean
}

interface EditorPaneProps {
  documentId: string
  mode: DocumentMode
  value: string
  onChange: (value: string, remote?: boolean, changes?: ChangeSet, previous?: string) => void
  onScrollLine: (line: number, atEnd: boolean) => void
  typewriter?: boolean
  onSlashCommand?: () => void
  onPasteFiles?: (files: File[]) => void
}

export const EditorPane = forwardRef<EditorHandle, EditorPaneProps>(function EditorPane(
  {
    documentId, value, mode, onChange, onScrollLine, typewriter = false,
    onSlashCommand, onPasteFiles,
  },
  ref,
) {
  const { t } = useI18n()
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const languageRef = useRef(new Compartment())
  const modeRef = useRef(mode)
  modeRef.current = mode
  const externalValueRef = useRef(value)
  const suppressScrollRef = useRef(false)
  const onChangeRef = useRef(onChange)
  const onScrollRef = useRef(onScrollLine)
  const typewriterRef = useRef(typewriter)
  const onSlashCommandRef = useRef(onSlashCommand)
  const onPasteFilesRef = useRef(onPasteFiles)
  const [tableEdit, setTableEdit] = useState<TableEdit | null>(null)
  const [tableError, setTableError] = useState('')
  const visualEditTargetRef = useRef<Element | null>(null)
  onChangeRef.current = onChange
  onScrollRef.current = onScrollLine
  typewriterRef.current = typewriter
  onSlashCommandRef.current = onSlashCommand
  onPasteFilesRef.current = onPasteFiles

  const editTable = useCallback((line?: number) => {
    const view = viewRef.current
    if (!view || modeRef.current !== 'markdown') return
    try {
      const position = line === undefined ? view.state.selection.main.head : view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines))).from
      const table = tableAtPosition(view.state, position)
      // A deferred preview may refer to a table that has just been removed.
      if (line !== undefined && !table) return
      setTableError('')
      setTableEdit(table ?? {
        from: view.state.selection.main.from,
        to: view.state.selection.main.to,
        source: view.state.doc.toString(),
        prefix: '', continuation: '', existing: false,
        data: { rows: [Array.from({ length: 3 }, (_, index) => t('Column {number}', { number: index + 1 })), ['', '', '']], alignments: ['', '', ''] },
      })
    } catch (error) {
      setTableError(t(error instanceof Error ? error.message : 'Could not open the table editor.'))
    }
  }, [t])

  useImperativeHandle(ref, () => ({
    replaceFromPreview(value, target) {
      const view = viewRef.current
      if (!view) return
      value = view.state.toText(value).toString()
      const previous = view.state.doc.toString()
      if (value === previous) return
      const isolation = target === null ? 'full' : visualEditTargetRef.current !== target ? 'before' : null
      visualEditTargetRef.current = target
      view.dispatch({
        changes: textChanges(previous, value),
        annotations: [Transaction.userEvent.of('input.preview'), ...(isolation ? [isolateHistory.of(isolation)] : [])],
      })
    },
    replaceFromRemote(value, changes) {
      const view = viewRef.current
      if (!view) return
      const next = view.state.toText(value).toString()
      const previous = view.state.doc.toString()
      if (previous === next) return
      view.dispatch({
        changes: changes.length === previous.length && next === value ? changes : textChanges(previous, next),
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      })
    },
    undo() { if (viewRef.current) undo(viewRef.current) },
    redo() { if (viewRef.current) redo(viewRef.current) },
    editTable,
    resizeTable(line, layout, source) {
      const view = viewRef.current
      if (!view || modeRef.current !== 'markdown' || view.state.doc.toString() !== source || line < 1 || line > view.state.doc.lines) return false
      const table = tableAtPosition(view.state, view.state.doc.line(line).from)
      if (!table) return false
      const insert = tableMarkdown({ ...table.data, ...layout }, table.prefix, table.continuation)
      if (insert === source.slice(table.from, table.to)) return false
      view.dispatch({
        changes: { from: table.from, to: table.to, insert },
        annotations: [Transaction.userEvent.of('input.table.resize'), isolateHistory.of('full')],
      })
      return true
    },
    scrollToLine(line) {
      const view = viewRef.current
      if (!view) return
      const safeLine = Math.max(1, Math.min(view.state.doc.lines, Math.round(line)))
      const block = view.lineBlockAt(view.state.doc.line(safeLine).from)
      suppressScrollRef.current = true
      view.scrollDOM.scrollTop = block.top
      window.setTimeout(() => { suppressScrollRef.current = false }, 90)
    },
    jumpToLine(line) {
      const view = viewRef.current
      if (!view) return
      const safeLine = Math.max(1, Math.min(view.state.doc.lines, Math.round(line)))
      const position = view.state.doc.line(safeLine).from
      view.dispatch({
        selection: EditorSelection.cursor(position),
        effects: EditorView.scrollIntoView(position, { y: 'center' }),
      })
      view.focus()
    },
    focus() {
      viewRef.current?.focus()
    },
    cursorPosition() { return viewRef.current?.state.selection.main.head },
    search(query) {
      const view = viewRef.current
      if (!view) return
      view.focus()
      openSearchPanel(view)
      if (query !== undefined) {
        view.dispatch({ selection: EditorSelection.cursor(0), effects: setSearchQuery.of(new SearchQuery({ search: query, literal: true })) })
        findNext(view)
      }
    },
    insertBlock(text) {
      const view = viewRef.current
      if (!view) return
      const selection = view.state.selection.main
      const change = markdownBlockInsertion(view.state.doc.toString(), selection.from, selection.to, text)
      view.dispatch({
        changes: { from: change.from, to: change.to, insert: change.insert },
        selection: EditorSelection.cursor(change.cursor),
        scrollIntoView: true,
        annotations: [Transaction.userEvent.of('input.asset'), isolateHistory.of('full')],
      })
      view.focus()
    },
    insert(text, cursorOffset = text.length) {
      const view = viewRef.current
      if (!view) return
      const selection = view.state.selection.main
      const cursor = selection.from + Math.max(0, Math.min(text.length, cursorOffset))
      view.dispatch({
        changes: { from: selection.from, to: selection.to, insert: text },
        selection: EditorSelection.cursor(cursor),
        scrollIntoView: true,
      })
      view.focus()
    },
    foldAll() {
      const view = viewRef.current
      if (view) foldAll(view)
    },
    unfoldAll() {
      const view = viewRef.current
      if (view) unfoldAll(view)
    },
  }), [editTable])

  useEffect(() => {
    if (!hostRef.current) return
    const state = EditorState.create({
      doc: externalValueRef.current,
      extensions: [
        basicSetup,
        languageRef.current.of(modeExtensions(modeRef.current)),
        EditorView.lineWrapping,
        EditorView.theme({
          '&': { height: '100%', fontSize: '15px' },
          '.cm-scroller': {
            fontFamily: '"JetBrains Mono", "Noto Sans Mono CJK TC", ui-monospace, monospace',
            lineHeight: '1.72',
          },
          '.cm-content': { padding: '28px 0 60px' },
          '.cm-line': { padding: '0 18px 0 12px' },
          '.cm-activeLine': { backgroundColor: 'rgb(22 116 105 / 5%)' },
          '.cm-activeLineGutter': { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' },
          '.cm-gutters': { backgroundColor: 'var(--surface)', color: '#76877e', borderRight: 'none' },
          '&.cm-focused': { outline: 'none' },
          '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
            backgroundColor: 'var(--editor-selection-color, #c2e3d7) !important',
          },
        }),
        EditorView.updateListener.of((update) => {
          const folds = foldedRanges(update.state)
          const previousFolds = foldedRanges(update.startState)
          if ((folds.size || previousFolds.size) && (update.docChanged || folds !== previousFolds)) {
            saveEditorFolding(documentId, update.state)
          }
          if (update.docChanged) {
            if (update.transactions.some((transaction) => !transaction.isUserEvent('input.preview'))) visualEditTargetRef.current = null
            const nextValue = update.state.doc.toString()
            externalValueRef.current = nextValue
            onChangeRef.current(nextValue, update.transactions.every((transaction) => transaction.annotation(Transaction.remote)), update.changes, update.startState.doc.toString())
          }
          if (typewriterRef.current && update.view.hasFocus
            && update.state.selection.main.empty
            && (update.docChanged || (update.selectionSet && update.startState.selection.main.empty))
            && !update.transactions.some((transaction) => transaction.isUserEvent('select.pointer'))) {
            const position = update.state.selection.main.head
            update.view.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'center' }) })
          }
        }),
        EditorView.domEventHandlers({
          drop: (event) => {
            if (!event.dataTransfer?.files.length) return false
            // The workspace opens files; CodeMirror must not insert their text first.
            event.preventDefault()
            return true
          },
          paste: (event) => {
            const files = Array.from(event.clipboardData?.files ?? [])
            if (!files.length) return false
            event.preventDefault()
            onPasteFilesRef.current?.(files)
            return true
          },
          keydown: (event, view) => {
            if (modeRef.current !== 'markdown' || event.isComposing || event.keyCode === 229) return false
            if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return false
            const selection = view.state.selection.main
            const line = view.state.doc.lineAt(selection.head)
            if (!selection.empty || line.text.trim()) return false
            event.preventDefault()
            onSlashCommandRef.current?.()
            return true
          },
          scroll: (_event, view) => {
            if (suppressScrollRef.current) return
            const maxScroll = view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight
            const atEnd = maxScroll > 0 && view.scrollDOM.scrollTop >= maxScroll - 2
            const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop)
            const line = atEnd ? view.state.doc.lines : view.state.doc.lineAt(block.from).number
            onScrollRef.current(line, atEnd)
          },
        }),
      ],
    })
    const view = new EditorView({ state, parent: hostRef.current })
    viewRef.current = view
    externalValueRef.current = view.state.doc.toString()
    const folding = loadEditorFolding(documentId, state)
    if (folding.length) view.dispatch({ effects: folding.map((range) => foldEffect.of(range)) })
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [documentId])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: languageRef.current.reconfigure(modeExtensions(mode)) })
  }, [mode])

  useEffect(() => {
    viewRef.current?.contentDOM.setAttribute('aria-label', t('Source editor'))
  }, [t])

  // Apply committed props before another preview input can update CodeMirror.
  // A passive effect can otherwise write an older render over that newer edit.
  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    const next = view.state.toText(value).toString()
    if (next === externalValueRef.current) return
    externalValueRef.current = next
    view.dispatch({ changes: textChanges(view.state.doc.toString(), next) })
  }, [value])

  return <>
    {tableError ? <p className="table-editor__error" role="alert">{tableError}</p> : null}
    <div className="editor-host" ref={hostRef} aria-label={t('Source editor')} />
    {tableEdit ? createPortal(<TableEditor initial={tableEdit.data} existing={tableEdit.existing} onClose={() => setTableEdit(null)} onApply={(data) => {
      const view = viewRef.current
      if (!view || view.state.doc.toString() !== tableEdit.source) return false
      let insert = tableMarkdown(data, tableEdit.prefix, tableEdit.continuation)
      if (!tableEdit.existing) {
        const before = tableEdit.source.slice(0, tableEdit.from)
        const after = tableEdit.source.slice(tableEdit.to)
        insert = (before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '') + insert
          + (after ? (after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n') : '\n')
      }
      view.dispatch({
        changes: { from: tableEdit.from, to: tableEdit.to, insert },
        selection: EditorSelection.cursor(tableEdit.from + insert.length),
        scrollIntoView: true,
        annotations: [Transaction.userEvent.of('input.table'), isolateHistory.of('full')],
      })
      setTableEdit(null)
      requestAnimationFrame(() => view.focus())
      return true
    }} />, document.body) : null}
  </>
})
