import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { inlineHtmlAssets, referencedHtmlAssetPaths } from '../htmlAssets'
import { listAssets } from '../storage'
import { captureHtmlRuntime, createHtmlRuntimeDocument, subscribeHtmlRuntime, restoreHtmlRuntimeFocus, setHtmlRuntimeShortcuts, type HtmlRuntimeFocus, type HtmlRenderSnapshot } from '../htmlRuntime'

export type HtmlRuntimePreviewHandle = { capture: () => Promise<HtmlRenderSnapshot> }

export function HtmlRuntimePreview({ value, title, shortcuts, onShortcut, onSnapshot, onError, ref }: {
  ref?: Ref<HtmlRuntimePreviewHandle>
  value: string
  title: string
  shortcuts: readonly string[]
  onShortcut: (event: KeyboardEvent) => void
  onSnapshot: (snapshot: HtmlRenderSnapshot) => string
  onError: (message: string) => void
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const callbacks = useRef({ onSnapshot, onError, onShortcut })
  callbacks.current = { onSnapshot, onError, onShortcut }
  const shortcutBindings = useRef(shortcuts)
  shortcutBindings.current = shortcuts
  useEffect(() => { if (frameRef.current) setHtmlRuntimeShortcuts(frameRef.current, shortcuts) }, [shortcuts])
  const [srcDoc, setSrcDoc] = useState('')
  const appliedSource = useRef(value)
  const latestValue = useRef(value)
  latestValue.current = value
  const loading = useRef(true)
  const pendingFocus = useRef<HtmlRuntimeFocus | undefined>(undefined)
  useImperativeHandle(ref, () => ({
    capture: () => frameRef.current && !loading.current && latestValue.current === appliedSource.current ? captureHtmlRuntime(frameRef.current) : Promise.reject(new Error('The HTML page is still loading.')),
  }), [])
  // Resolve committed source before the next runtime snapshot is accepted.
  // A delayed effect could otherwise reload the frame with an older value.
  useLayoutEffect(() => {
    if (srcDoc && value === appliedSource.current) return
    const frame = frameRef.current
    const focus = frame && srcDoc && !loading.current && frame.ownerDocument.activeElement === frame
      ? captureHtmlRuntime(frame).then(snapshot => snapshot.focus).catch(() => undefined)
      : Promise.resolve(undefined)
    loading.current = true
    appliedSource.current = value
    let active = true
    const resolve = referencedHtmlAssetPaths(value).size ? listAssets().then(assets => inlineHtmlAssets(value, assets, '', { forPreview: true })) : Promise.resolve(value)
    void Promise.all([resolve, focus]).then(([source, bookmark]) => {
      if (active) {
        pendingFocus.current = bookmark
        setSrcDoc(createHtmlRuntimeDocument(source))
      }
    }).catch(error => { if (active) callbacks.current.onError(error instanceof Error ? error.message : 'Could not resolve page resources.') })
    return () => { active = false }
  // srcDoc is deliberately not a trigger: accepting state must keep the live iframe.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  useLayoutEffect(() => {
    if (!frameRef.current || !srcDoc) return
    loading.current = false
    const frame = frameRef.current
    // Chrome 152 can leave a sandboxed srcdoc navigation at about:blank.
    // Retry the initial navigation only if its trusted wrapper has not started.
    const retry = window.setTimeout(() => { frame.srcdoc = srcDoc + '\n' }, 400)
    const ready = (event: MessageEvent) => {
      if (event.source === frame.contentWindow && event.data?.channel === 'markword-html-runtime' && event.data.kind === 'wrapper-ready') {
        window.clearTimeout(retry)
      }
    }
    window.addEventListener('message', ready)
    const unsubscribe = subscribeHtmlRuntime(frame, snapshot => {
      window.clearTimeout(retry)
      if (!loading.current && latestValue.current === appliedSource.current) {
        const frame = frameRef.current
        if (frame && pendingFocus.current && (frame.ownerDocument.activeElement === frame || frame.ownerDocument.activeElement === frame.ownerDocument.body)) restoreHtmlRuntimeFocus(frame, pendingFocus.current)
        pendingFocus.current = undefined
        appliedSource.current = callbacks.current.onSnapshot(snapshot)
      }
    }, message => callbacks.current.onError(message), event => callbacks.current.onShortcut(event))
    return () => {
      window.clearTimeout(retry)
      window.removeEventListener('message', ready)
      unsubscribe()
    }
  }, [srcDoc])
  return <iframe ref={frameRef} title={title} className="html-preview-frame" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={srcDoc} onLoad={() => { if (frameRef.current) setHtmlRuntimeShortcuts(frameRef.current, shortcutBindings.current) }} />
}
