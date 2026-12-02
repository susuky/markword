import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { inlineHtmlAssets, referencedHtmlAssetPaths } from '../htmlAssets'
import { listAssets } from '../storage'
import { captureHtmlRuntime, createHtmlRuntimeDocument, subscribeHtmlRuntime, restoreHtmlRuntimeFocus, type HtmlRuntimeFocus, type HtmlRenderSnapshot } from '../htmlRuntime'

export type HtmlRuntimePreviewHandle = { capture: () => Promise<HtmlRenderSnapshot> }

export function HtmlRuntimePreview({ value, title, onSnapshot, onError, ref }: {
  ref?: Ref<HtmlRuntimePreviewHandle>
  value: string
  title: string
  onSnapshot: (snapshot: HtmlRenderSnapshot) => string
  onError: (message: string) => void
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const callbacks = useRef({ onSnapshot, onError })
  callbacks.current = { onSnapshot, onError }
  const [srcDoc, setSrcDoc] = useState('')
  const appliedSource = useRef(value)
  const latestValue = useRef(value)
  latestValue.current = value
  const loading = useRef(true)
  const pendingFocus = useRef<HtmlRuntimeFocus | undefined>(undefined)
  useImperativeHandle(ref, () => ({
    capture: () => frameRef.current && !loading.current && latestValue.current === appliedSource.current ? captureHtmlRuntime(frameRef.current) : Promise.reject(new Error('The HTML page is still loading.')),
  }), [])
  useEffect(() => {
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
    return subscribeHtmlRuntime(frameRef.current, snapshot => {
      if (!loading.current && latestValue.current === appliedSource.current) {
        const frame = frameRef.current
        if (frame && pendingFocus.current && (frame.ownerDocument.activeElement === frame || frame.ownerDocument.activeElement === frame.ownerDocument.body)) restoreHtmlRuntimeFocus(frame, pendingFocus.current)
        pendingFocus.current = undefined
        appliedSource.current = callbacks.current.onSnapshot(snapshot)
      }
    }, message => callbacks.current.onError(message))
  }, [srcDoc])
  return <iframe ref={frameRef} title={title} className="html-preview-frame" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={srcDoc} />
}
