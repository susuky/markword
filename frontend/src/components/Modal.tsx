import { useLayoutEffect, useRef, type ReactNode } from 'react'

export function Modal({ label, onClose, className = '', children, closeOnBackdrop = true }: {
  label: string
  onClose: () => void
  className?: string
  children: ReactNode
  closeOnBackdrop?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const pressedBackdrop = useRef(false)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return <dialog ref={ref} className={`productivity-overlay ${className}`} aria-label={label} onKeyDown={(event) => {
    if (event.key !== 'Tab' || event.defaultPrevented) return
    const dialog = event.currentTarget
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex], [contenteditable]'))
      .filter(element => (element.tabIndex >= 0 || (element.isContentEditable && !element.hasAttribute('tabindex')))
        && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0
        && getComputedStyle(element).visibility !== 'hidden')
    const first = controls[0]
    const last = controls[controls.length - 1]
    const active = dialog.ownerDocument.activeElement
    if (!first || active === dialog || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first)?.focus()
    }
  }} onCancel={(event) => {
    event.preventDefault()
    onClose()
  }} onPointerDown={(event) => {
    // The dialog fills the viewport; its child panels contain the visible content.
    pressedBackdrop.current = event.target === event.currentTarget
  }} onPointerUp={(event) => {
    const dismiss = closeOnBackdrop && pressedBackdrop.current && event.target === event.currentTarget
    pressedBackdrop.current = false
    if (dismiss) onClose()
  }} onPointerCancel={() => { pressedBackdrop.current = false }}>{children}</dialog>
}
