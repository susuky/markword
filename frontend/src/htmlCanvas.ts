import { getHtmlBlockCapabilities, moveHtmlBlock, setHtmlBlockLayout } from './htmlBlocks'
const BLOCK = 'data-markword-edit-block'
export type CanvasPlacement = 'before' | 'after' | 'inside' | 'left' | 'right'

export function placeHtmlBlock(element: HTMLElement, target: HTMLElement, placement: CanvasPlacement) {
  if (element === target || element.contains(target)) return element
  if (placement === 'left' || placement === 'right') {
    const section = element.ownerDocument.createElement('section')
    target.before(section)
    section.append(...(placement === 'left' ? [element, target] : [target, element]))
    setHtmlBlockLayout(section, 'two-columns')
    return element
  }
  return moveHtmlBlock(element, target, placement)
}

export function resizeHtmlBlock(element: HTMLElement, rendered: HTMLElement, width: number) {
  const parent = element.parentElement
  const renderedParent = rendered.parentElement
  const layout = parent?.getAttribute('data-markword-layout')
  if (parent && renderedParent && ['two-columns', 'three-columns', 'image-left', 'image-right'].includes(layout || '')) {
    const columns = layout === 'three-columns' ? 3 : 2
    const siblings = Array.from(renderedParent.children).filter(node => node.hasAttribute(BLOCK))
    const index = siblings.indexOf(rendered)
    if (index >= 0 && index < columns - 1) {
      const bounds = renderedParent.getBoundingClientRect()
      const gap = parseFloat(rendered.ownerDocument.defaultView!.getComputedStyle(renderedParent).gap) || 0
      const available = bounds.width - gap * (columns - 1)
      const sizes = siblings.slice(0, columns).map(node => (node as HTMLElement).getBoundingClientRect().width)
      if (sizes.length === columns && available > 0) {
        const combined = sizes[index] + sizes[index + 1]
        sizes[index] = Math.min(combined - 64, Math.max(64, width))
        sizes[index + 1] = combined - sizes[index]
        parent.style.setProperty('--markword-columns', sizes.map(size => (size / available).toFixed(4) + 'fr').join(' '))
        return
      }
    }
  }
  element.removeAttribute('data-markword-width')
  element.style.setProperty('width', Math.round(width) + 'px', 'important')
  element.style.setProperty('max-width', '100%', 'important')
  element.style.setProperty('box-sizing', 'border-box')
}

export function installHtmlCanvas(document: Document, elements: Map<string, HTMLElement>, callbacks: {
  label: (key: string) => string
  controlsVisible?: () => boolean
  select: (id: string) => void
  commit: (element: HTMLElement | null) => void
  onError: (message: string) => void
}) {
  const view = document.defaultView!
  const controls = document.createElement('div')
  controls.setAttribute('data-markword-canvas-controls', '')
  controls.contentEditable = 'false'
  controls.style.cssText = 'position:fixed;z-index:2147483000;display:none;gap:2px;align-items:center;font:13px system-ui;pointer-events:none'
  const grip = document.createElement('button')
  grip.type = 'button'
  grip.textContent = '⠿'
  grip.setAttribute('aria-label', callbacks.label('Move block'))
  grip.title = callbacks.label('Move block')
  grip.style.cssText = 'width:32px;height:32px;padding:0;border:1px solid #bdcec8;border-radius:6px;background:#fff;color:#167469;font:22px system-ui;cursor:grab;touch-action:none;box-shadow:0 1px 4px #0002;pointer-events:auto'
  const resize = document.createElement('button')
  resize.type = 'button'
  resize.textContent = '↔'
  resize.setAttribute('aria-label', callbacks.label('Resize block'))
  resize.title = callbacks.label('Resize block')
  resize.style.cssText = grip.style.cssText + ';cursor:ew-resize;font-size:18px'
  controls.append(grip)
  const resizeBox = document.createElement('div')
  resizeBox.style.cssText = 'position:fixed;z-index:2147483000;display:none;pointer-events:none'
  resizeBox.setAttribute('data-markword-canvas-controls', '')
  resizeBox.append(resize)
  const indicator = document.createElement('div')
  indicator.setAttribute('data-markword-canvas-controls', '')
  indicator.style.cssText = 'position:fixed;z-index:2147482999;display:none;pointer-events:none;background:#16746926;border:2px solid #167469;border-radius:4px;box-sizing:border-box'
  const style = document.createElement('style')
  style.textContent = '@media(pointer:coarse){[data-markword-canvas-controls] button{width:44px!important;height:44px!important}}'
  document.head.append(style)
  document.body.append(controls, resizeBox, indicator)
  let active: HTMLElement | null = null
  let drag: { element: HTMLElement; source: HTMLElement; x: number; width: number; resize: boolean; target?: HTMLElement; placement?: CanvasPlacement; nextWidth?: number } | null = null
  const update = () => {
    if (drag) return
    if (!active?.isConnected || callbacks.controlsVisible?.() === false) {
      controls.style.display = resizeBox.style.display = 'none'
      return
    }
    const rect = active.getBoundingClientRect()
    const visible = rect.bottom > 0 && rect.top < view.innerHeight && rect.width > 0
    controls.style.display = resizeBox.style.display = visible ? 'flex' : 'none'
    const size = view.matchMedia('(pointer: coarse)').matches ? 44 : 32
    const text = document.createRange()
    text.selectNodeContents(active)
    const textRects = Array.from(text.getClientRects())
    const media = active.matches('img,svg,video,canvas,audio')
    if (media) {
      textRects.push(rect)
      for (const field of active.parentElement?.querySelectorAll('[data-markword-edit-text]') ?? []) textRects.push(...Array.from(field.getClientRects()))
    }
    const candidates = [
      { left: rect.left - size - 2, top: Math.max(0, rect.top) },
      { left: Math.min(view.innerWidth - size, rect.right - size), top: rect.top - size - 2 },
      { left: Math.min(view.innerWidth - size, rect.right - size), top: Math.max(0, rect.top) },
      { left: Math.min(view.innerWidth - size, rect.right - size), top: rect.bottom + 2 },
    ]
    const position = candidates.find(({ left, top }) => left >= 0 && top >= 0 && top + size <= view.innerHeight && !textRects.some(textRect => left < textRect.right && left + size > textRect.left && top < textRect.bottom && top + size > textRect.top))
    if (position) {
      controls.style.left = position.left + 'px'
      controls.style.top = position.top + 'px'
    } else controls.style.display = 'none'
    if (media) {
      const positions = [
        { left: rect.right + 2, top: Math.max(0, rect.bottom - size) },
        { left: Math.min(view.innerWidth - size, rect.right + 2), top: rect.bottom + 2 },
        { left: Math.max(0, rect.right - size), top: rect.top - size - 2 },
      ]
      const outside = positions.find(({ left, top }) => left >= 0 && top >= 0 && left + size <= view.innerWidth && top + size <= view.innerHeight && !textRects.some(area => left < area.right && left + size > area.left && top < area.bottom && top + size > area.top) && !(position && left < position.left + size && left + size > position.left && top < position.top + size && top + size > position.top))
      if (outside) {
        resizeBox.style.left = outside.left + 'px'
        resizeBox.style.top = outside.top + 'px'
      } else resizeBox.style.display = 'none'
    } else {
      resizeBox.style.left = Math.max(0, Math.min(view.innerWidth - size, rect.right - size / 2)) + 'px'
      resizeBox.style.top = Math.min(view.innerHeight - size, Math.max(0, rect.bottom - size / 2)) + 'px'
    }
  }
  const point = (target: EventTarget | null) => {
    const element = (target as HTMLElement | null)?.closest?.<HTMLElement>('[' + BLOCK + ']')
    if (!element || element.closest('[data-markword-canvas-controls]')) return null
    const visual = element.closest<HTMLElement>('[data-markword-visual][' + BLOCK + ']')
    const chosen = visual ?? element
    const source = elements.get(chosen.getAttribute(BLOCK) || '')
    return source && getHtmlBlockCapabilities(source).duplicate ? chosen : null
  }
  const refresh = () => {
    const selected = document.querySelector('[data-markword-edit-selected]')
    if (selected) active = point(selected)
    update()
  }
  const hover = (event: PointerEvent) => {
    if (drag || (event.target as HTMLElement)?.closest('[data-markword-canvas-controls]')) return
    const selection = document.getSelection()
    if (selection && !selection.isCollapsed) return
    const element = point(event.target)
    if (element) { active = element; update() }
  }
  const begin = (event: PointerEvent, resizing: boolean) => {
    if (!active) return
    const source = elements.get(active.getAttribute(BLOCK) || '')
    if (!source) return
    event.preventDefault()
    event.stopPropagation()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    callbacks.select(active.getAttribute(BLOCK)!)
    const rect = active.getBoundingClientRect()
    drag = { element: active, source, x: event.clientX, width: rect.width, resize: resizing }
    document.documentElement.style.userSelect = 'none'
  }
  const move = (event: PointerEvent) => {
    if (!drag) return
    event.preventDefault()
    if (drag.resize) {
      const max = drag.element.parentElement?.getBoundingClientRect().width ?? view.innerWidth
      const width = Math.max(64, Math.min(max, drag.width + event.clientX - drag.x))
      drag.nextWidth = width
      const rect = drag.element.getBoundingClientRect()
      indicator.style.cssText += ';display:block;left:' + rect.left + 'px;top:' + rect.top + 'px;width:' + width + 'px;height:' + rect.height + 'px'
      return
    }
    if (event.clientY < 36) view.scrollBy(0, -16)
    else if (event.clientY > view.innerHeight - 36) view.scrollBy(0, 16)
    const target = point(document.elementFromPoint(event.clientX, event.clientY))
    const original = target ? elements.get(target.getAttribute(BLOCK) || '') : null
    if (!target || !original || original === drag.source || drag.source.contains(original)) { indicator.style.display = 'none'; drag.target = undefined; return }
    const rect = target.getBoundingClientRect()
    const x = (event.clientX - rect.left) / rect.width
    const y = (event.clientY - rect.top) / rect.height
    const container = original.matches('section,main,article,aside,div,blockquote,details')
    const placement: CanvasPlacement = original.matches('li') || drag.source.matches('li') ? (y < .5 ? 'before' : 'after') : y < .22 ? 'before' : y > .78 ? 'after' : x < .22 ? 'left' : x > .78 ? 'right' : container ? 'inside' : y < .5 ? 'before' : 'after'
    drag.target = original; drag.placement = placement
    let left = rect.left, top = rect.top, width = rect.width, height = rect.height
    if (placement === 'before' || placement === 'after') { top += placement === 'after' ? rect.height : 0; height = 3 }
    if (placement === 'left' || placement === 'right') { width /= 2; if (placement === 'right') left += width }
    indicator.style.cssText += ';display:block;left:' + left + 'px;top:' + top + 'px;width:' + width + 'px;height:' + height + 'px'
  }
  const finish = (event: PointerEvent) => {
    if (!drag) return
    const current = drag
    drag = null
    indicator.style.display = 'none'
    document.documentElement.style.removeProperty('user-select')
    ;(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId)
    try {
      if (current.resize && current.nextWidth !== undefined) {
        resizeHtmlBlock(current.source, current.element, current.nextWidth)
        callbacks.commit(current.source)
      } else if (current.target && current.placement) callbacks.commit(placeHtmlBlock(current.source, current.target, current.placement))
    } catch (error) { callbacks.onError((error as Error).message) }
    update()
  }
  const cancel = () => { drag = null; indicator.style.display = 'none'; document.documentElement.style.removeProperty('user-select'); update() }
  const gripDown = (event: PointerEvent) => begin(event, false)
  const resizeDown = (event: PointerEvent) => begin(event, true)
  const keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') cancel()
    if (!active || event.target !== grip || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    const source = elements.get(active.getAttribute(BLOCK) || '')
    const target = event.key === 'ArrowUp' ? source?.previousElementSibling : source?.nextElementSibling
    if (!source || !target) return
    event.preventDefault()
    try { callbacks.commit(moveHtmlBlock(source, target as HTMLElement, event.key === 'ArrowUp' ? 'before' : 'after')) }
    catch (error) { callbacks.onError((error as Error).message) }
  }
  grip.addEventListener('pointerdown', gripDown)
  resize.addEventListener('pointerdown', resizeDown)
  for (const button of [grip, resize]) {
    button.addEventListener('pointermove', move)
    button.addEventListener('pointerup', finish)
    button.addEventListener('pointercancel', cancel)
  }
  document.addEventListener('markword:canvas-controls', refresh)
  document.addEventListener('pointerover', hover)
  document.addEventListener('pointerdown', hover)
  document.addEventListener('keydown', keydown)
  view.addEventListener('scroll', update)
  view.addEventListener('resize', update)
  refresh()
  return () => {
    document.removeEventListener('markword:canvas-controls', refresh)
    document.removeEventListener('pointerover', hover)
    document.removeEventListener('pointerdown', hover)
    document.removeEventListener('keydown', keydown)
    view.removeEventListener('scroll', update)
    view.removeEventListener('resize', update)
    controls.remove(); resizeBox.remove(); indicator.remove(); style.remove()
  }
}
