import DOMPurify from 'dompurify'
import { getHtmlBlockId } from './htmlBlocks'
import { runtimeSource } from './htmlRuntimeSource'
import type { HtmlRenderSnapshot } from './htmlRuntime'

const SOURCE_ATTRIBUTE = 'data-markword-source-id'
const STATE_ATTRIBUTE = 'data-markword-saved-state'
const RESTORE_ATTRIBUTE = 'data-markword-restore-state'
const KEY_ATTRIBUTE = 'data-markword-saved-key'
const CONTROL = 'input:not([type=file]):not([type=password]), textarea, select'

type SavedState = {
  tag: string
  id?: string
  key?: string
  source?: string
  control?: number
  name?: string
  value?: string
  checked?: boolean
  selected?: { value: string; text: string; occurrence: number }[]
  text?: string
  html?: string
  children?: string
}

function serialize(document: Document) {
  return Array.from(document.childNodes, node => node.nodeType === Node.ELEMENT_NODE
    ? (node as Element).outerHTML : new XMLSerializer().serializeToString(node)).join('\n')
}

function readState(element: Element, target: SavedState): SavedState {
  if (target.children !== undefined) return { ...target, children: withoutControlValues(editedRegionHtml(element, true)) }
  if (target.html !== undefined) return { ...target, html: element.innerHTML }
  return readSavedValue(element, target)
}

// These helpers are serialized into portable documents. Keep them standalone.
function readSavedValue(element: Element, target: SavedState): SavedState {
  if (element.tagName === 'SELECT') {
    const occurrences = new Map<string, number>()
    const selected = Array.from((element as HTMLSelectElement).options).flatMap(option => {
      const key = JSON.stringify([option.value, option.textContent])
      const occurrence = occurrences.get(key) ?? 0
      occurrences.set(key, occurrence + 1)
      return option.selected ? [{ value: option.value, text: option.textContent ?? '', occurrence }] : []
    })
    selected.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    return { ...target, selected }
  }
  if (element.tagName === 'TEXTAREA') return { ...target, value: (element as HTMLTextAreaElement).value }
  if (element.tagName === 'INPUT') {
    const input = element as HTMLInputElement
    return input.type === 'checkbox' || input.type === 'radio'
      ? { ...target, checked: input.checked } : { ...target, value: input.value }
  }
  return { ...target, text: element.textContent ?? '' }
}

function restoreSavedControl(element: Element, state: SavedState) {
  if (state.tag === 'INPUT' || state.tag === 'TEXTAREA') {
    const input = element as HTMLInputElement
    if (input.type === 'file' || input.type === 'password') return
    if (state.checked !== undefined) { input.checked = state.checked; input.toggleAttribute('checked', state.checked) }
    if (state.value !== undefined) {
      input.value = state.value
      if (state.tag === 'TEXTAREA') input.textContent = state.value
      else input.setAttribute('value', state.value)
    }
  } else if (state.tag === 'SELECT' && state.selected) {
    const occurrences = new Map<string, number>()
    for (const option of (element as HTMLSelectElement).options) {
      const key = JSON.stringify([option.value, option.textContent])
      const occurrence = occurrences.get(key) ?? 0
      occurrences.set(key, occurrence + 1)
      option.selected = state.selected.some(saved => saved.value === option.value && saved.text === option.textContent && saved.occurrence === occurrence)
      option.toggleAttribute('selected', option.selected)
    }
  }
}

function restoreSavedState(restoreControl: typeof restoreSavedControl, readValue: typeof readSavedValue) {
  const node = document.querySelector('script[data-markword-saved-state]')
  if (!node) return
  const states: SavedState[] = JSON.parse(node.textContent ?? '[]')
  // Keep existing nodes so authored listeners and references remain attached.
  const restoreChildren = (parent: Element, html: string) => {
    const template = document.createElement('template')
    template.innerHTML = html
    const patch = (target: Node, wanted: Node) => {
      const remaining = Array.from(target.childNodes)
      for (const [index, child] of Array.from(wanted.childNodes).entries()) {
        const key = child instanceof Element ? child.id || child.getAttribute('data-markword-saved-key') : null
        const compatible = (node: Node) => node.nodeType === child.nodeType && (!(node instanceof Element) || node.tagName === (child as Element).tagName)
        const match = remaining.find(node => compatible(node) && (key
          ? node instanceof Element && (node.id || node.getAttribute('data-markword-saved-key')) === key
          : node === target.childNodes[index]))
        if (!match) { target.insertBefore(child.cloneNode(true), target.childNodes[index] ?? null); continue }
        remaining.splice(remaining.indexOf(match), 1)
        if (target.childNodes[index] !== match) target.insertBefore(match, target.childNodes[index] ?? null)
        if (match instanceof Element && child instanceof Element) {
          for (const attr of Array.from(match.attributes)) {
            if (attr.name !== 'data-markword-source-id' && !attr.name.startsWith('on') && !child.hasAttribute(attr.name)) match.removeAttribute(attr.name)
          }
          for (const attr of Array.from(child.attributes)) if (match.getAttribute(attr.name) !== attr.value) match.setAttribute(attr.name, attr.value)
          patch(match, child)
          if (match instanceof HTMLInputElement && child instanceof HTMLInputElement) {
            if (match.type !== 'file' && match.type !== 'password') match.value = child.value
            match.checked = child.checked
          } else if (match instanceof HTMLTextAreaElement && child instanceof HTMLTextAreaElement) match.value = child.value
          else if (match instanceof HTMLSelectElement && child instanceof HTMLSelectElement) Array.from(match.options).forEach((option, index) => { option.selected = child.options[index].selected })
        } else if (match.nodeValue !== child.nodeValue) match.nodeValue = child.nodeValue
      }
      for (const node of remaining) node.parentNode?.removeChild(node)
    }
    patch(parent, template.content)
  }
  const elementForState = (state: SavedState) => {
    let element: Element | null | undefined = state.key ? document.querySelector('[data-markword-saved-key="' + CSS.escape(state.key) + '"]') : state.id ? document.getElementById(state.id) : null
    if (!element && state.source === undefined) {
      const generated = state.id ? document.getElementById(state.id)
        : state.control === undefined ? null : document.querySelectorAll('input:not([type=file]):not([type=password]), textarea, select')[state.control]
      if (generated && !generated.hasAttribute('data-markword-saved-key')) {
        element = generated
        if (state.key) element.setAttribute('data-markword-saved-key', state.key)
      }
    }
    if (state.key && !element) return null
    if (!element && state.source !== undefined) {
      element = document.body
      for (const index of state.source.split('.').filter(Boolean)) element = element?.children[Number(index)]
    }
    if (!element && state.control !== undefined) element = document.querySelectorAll('input:not([type=file]):not([type=password]), textarea, select')[state.control]
    return element && element.tagName === state.tag && (!state.name || element.getAttribute('name') === state.name) ? element : null
  }
  const restore = () => {
    const ordered = [...states].sort((a, b) => Number(b.children !== undefined || b.html !== undefined) - Number(a.children !== undefined || a.html !== undefined))
    for (const state of ordered) {
      const element = elementForState(state)
      if (!element) continue
      if (state.children !== undefined) {
        restoreChildren(element, state.children)
        continue
      }
      if (state.tag === 'INPUT' || state.tag === 'TEXTAREA' || state.tag === 'SELECT') {
        restoreControl(element, state)
      } else if (state.html !== undefined && element instanceof HTMLElement && element.isContentEditable) {
        const copy = element.cloneNode(true) as Element
        copy.querySelectorAll<HTMLElement>('*').forEach(child => { if (child.dataset) delete child.dataset.markwordSourceId })
        if (copy.innerHTML !== state.html) element.innerHTML = state.html
      } else if (state.text !== undefined && !element.children.length && !element.matches('script,style,noscript,template')) element.textContent = state.text
    }
  }
  restore()
  let pending = true
  // A visible page can be edited before images finish loading. Remember those
  // edits before authored load handlers rebuild rows or reset their controls.
  const remember = () => {
    if (!pending) return
    for (const state of states) {
      const element = elementForState(state)
      if (!element) continue
      if (state.children !== undefined || state.html !== undefined) {
        const copy = element.cloneNode(true) as Element
        const controls = element.querySelectorAll('input, textarea, select')
        copy.querySelectorAll('input, textarea, select').forEach((control, index) => {
          restoreControl(control, readValue(controls[index], { tag: control.tagName }))
        })
        if (state.children !== undefined) state.children = copy.innerHTML
        else state.html = copy.innerHTML
      } else Object.assign(state, readValue(element, state))
    }
  }
  for (const event of ['input', 'change', 'click']) document.addEventListener(event, remember)
  const finish = () => {
    pending = false
    for (const event of ['input', 'change', 'click']) document.removeEventListener(event, remember)
    setTimeout(restore, 0)
  }
  if (document.readyState === 'complete') setTimeout(finish, 0)
  else window.addEventListener('load', finish, { once: true, capture: true })
}

// Editable and scripted regions can gain or lose whole child elements.
// Persist their markup without the sandbox's source-binding attributes.
function editedRegionHtml(live: Element, preserveGraphics = false) {
  const copy = live.cloneNode(true) as Element
  copy.querySelectorAll('[' + SOURCE_ATTRIBUTE + ']').forEach(child => child.removeAttribute(SOURCE_ATTRIBUTE))
  copy.querySelectorAll('input[type=password], input[type=file]').forEach(input => input.removeAttribute('value'))
  const sanitized = DOMPurify.sanitize(copy, {
    RETURN_DOM: true,
    USE_PROFILES: preserveGraphics ? { html: true, svg: true, svgFilters: true, mathMl: true } : { html: true },
    ADD_ATTR: ['contenteditable'],
    FORBID_TAGS: ['script', 'style', 'link', 'meta', 'base', 'iframe', 'object', 'embed'],
    FORBID_ATTR: [SOURCE_ATTRIBUTE],
  })
  return (sanitized as HTMLElement).firstElementChild?.innerHTML ?? ''
}

function writeStates(document: Document, states: SavedState[]) {
  let data = document.querySelector<HTMLScriptElement>('script[' + STATE_ATTRIBUTE + ']')
  if (!data) {
    data = document.createElement('script')
    data.type = 'application/json'
    data.setAttribute(STATE_ATTRIBUTE, '')
    document.head.append(data)
  }
  data.textContent = JSON.stringify(states).replace(/</g, '\\u003c')
  let restore = document.querySelector<HTMLScriptElement>('script[' + RESTORE_ATTRIBUTE + ']')
  if (!restore) {
    restore = document.createElement('script')
    restore.setAttribute(RESTORE_ATTRIBUTE, '')
    document.head.append(restore)
  }
  restore.textContent = '(' + restoreSavedState.toString() + ')(' + restoreSavedControl.toString() + ',' + readSavedValue.toString() + ');'
}

function sourceElement(document: Document, elements: Map<string, Element>, state: SavedState) {
  const element = state.key ? document.querySelector('[' + KEY_ATTRIBUTE + '="' + CSS.escape(state.key) + '"]') : state.id ? document.getElementById(state.id) : state.source === undefined ? undefined : elements.get(state.source)
  return element?.tagName === state.tag ? element : null
}

// Portable files need saved rows in their initial DOM, before page scripts bind
// per-row event listeners. The editor retains its original source and bindings.
export function materializeHtmlRuntimeStructure(source: string) {
  if (!source.includes(STATE_ATTRIBUTE)) return source
  const parsed = runtimeSource(source)
  let states: SavedState[]
  try { states = JSON.parse(parsed.document.querySelector('script[' + STATE_ATTRIBUTE + ']')?.textContent ?? '[]') }
  catch { return source }
  if (!Array.isArray(states)) return source
  const elements = new Map([parsed.document.body, ...parsed.document.body.querySelectorAll('*')].map(element => [getHtmlBlockId(element), element]))
  const regions = new Set<Element>()
  for (const state of states) {
    if (typeof state.children !== 'string') continue
    const element = sourceElement(parsed.document, elements, state)
    if (!element) continue
    element.innerHTML = state.children
    regions.add(element)
  }
  // A merged field can be newer than its region's last structural snapshot.
  for (const state of states) {
    if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(state.tag)) continue
    const element = sourceElement(parsed.document, elements, state)
    if (element) restoreSavedControl(element, state)
  }
  return parsed.serialize(regions)
}

// Source/visual edits update saved defaults, so reopening never revives a value
// that the user has subsequently changed in the editor.
export function refreshHtmlRuntimeState(source: string, previous?: string) {
  if (!source.includes(STATE_ATTRIBUTE)) return source
  const parsed = runtimeSource(source)
  const document = parsed.document
  const data = document.querySelector('script[' + STATE_ATTRIBUTE + ']')
  if (!data) return source
  let states: SavedState[]
  try { states = JSON.parse(data.textContent ?? '') } catch { return source }
  if (!Array.isArray(states)) return source
  const before = serialize(document)
  const programs = (html: string) => Array.from(new DOMParser().parseFromString(html, 'text/html').scripts)
    .filter(script => !script.hasAttribute(STATE_ATTRIBUTE) && !script.hasAttribute(RESTORE_ATTRIBUTE)).map(script => script.outerHTML).join('\n')
  const programChanged = previous !== undefined && programs(previous) !== programs(source)
  const previousDocument = previous === undefined ? undefined : new DOMParser().parseFromString(previous, 'text/html')
  const previousElements = previousDocument ? new Map([previousDocument.body, ...previousDocument.body.querySelectorAll('*')].map(element => [getHtmlBlockId(element), element])) : undefined
  const elements = new Map([document.body, ...document.body.querySelectorAll('*')].map(element => [getHtmlBlockId(element), element]))
  const structuralRoots = states.filter(state => state.children !== undefined).map(state => sourceElement(document, elements, state)).filter((element): element is Element => Boolean(element))
  states = states.flatMap(state => {
    if (programChanged && (state.text !== undefined || state.children !== undefined)) return []
    const element = sourceElement(document, elements, state)
    if (state.source === undefined && !element) return [state]
    if (element && element.matches(CONTROL) && structuralRoots.some(root => root.contains(element))) {
      const before = previousDocument && previousElements && sourceElement(previousDocument, previousElements, state)
      if (before && stateValue(readState(before, state)) === stateValue(readState(element, state))) return [state]
    }
    if (element && state.children !== undefined) {
      const before = previousDocument && previousElements && sourceElement(previousDocument, previousElements, state)
      return [before && before.innerHTML !== element.innerHTML ? readState(element, state) : state]
    }
    return element ? [readState(element, { ...state, source: getHtmlBlockId(element) })] : []
  })
  writeStates(document, states)
  const after = serialize(document)
  return before === after ? source : parsed.serialize()
}

// Apply state to its authored element. Resolved resources and runtime markup
// never replace original scripts, styles or source structure.
export function persistHtmlRuntimeState(source: string, snapshot: HtmlRenderSnapshot) {
  const parsed = runtimeSource(source)
  const original = parsed.document
  const rendered = new DOMParser().parseFromString(snapshot.html, 'text/html')
  const before = serialize(original)
  const elements = new Map([original.body, ...original.body.querySelectorAll('*')].map(element => [getHtmlBlockId(element), element]))
  const dynamic = new Set(snapshot.dynamicIds)
  const editedText = new Set(snapshot.editedTextIds ?? [])
  const editedStructure = new Set(snapshot.editedStructureIds ?? [])
  // Browsers insert a tbody even when the authored table has none. Persist the
  // table's structure so its stable key belongs to an actual source element.
  for (const id of editedStructure) {
    const section = elements.get(id)
    if (!section?.matches('tbody, thead, tfoot')) continue
    const table = section.closest('table')
    if (table) editedStructure.add(getHtmlBlockId(table))
  }
  const editableRoots: Element[] = []
  let previousTextKeys = new Set<string>()
  let previousStructureKeys = new Set<string>()
  try {
    const previous: SavedState[] = JSON.parse(original.querySelector('script[' + STATE_ATTRIBUTE + ']')?.textContent ?? '[]')
    previousTextKeys = new Set(previous.flatMap(state => state.html !== undefined && state.key ? [state.key] : []))
    previousStructureKeys = new Set(previous.flatMap(state => state.children !== undefined && state.key ? [state.key] : []))
  } catch { /* No previous editable-region state. */ }
  const controls = Array.from(rendered.querySelectorAll(CONTROL))
  const candidates = new Set([...rendered.querySelectorAll('[' + SOURCE_ATTRIBUTE + ']'), ...controls, ...rendered.querySelectorAll('output')])
  const states: SavedState[] = []
  let nextKey = Math.max(0, ...Array.from(original.querySelectorAll('[' + KEY_ATTRIBUTE + ']'), element => Number(element.getAttribute(KEY_ATTRIBUTE)) || 0))
  const remember = (live: Element, element: Element | undefined, target: SavedState) => {
    if (element && target.source !== undefined) {
      target.key = element.getAttribute(KEY_ATTRIBUTE) || live.getAttribute(KEY_ATTRIBUTE) || String(++nextKey)
      element.setAttribute(KEY_ATTRIBUTE, target.key)
    }
    states.push(readState(live, target))
  }
  for (const live of candidates) {
    if (editableRoots.some(root => root.contains(live)) && !live.matches(CONTROL)) continue
    const sourceId = live.getAttribute(SOURCE_ATTRIBUTE)
    const savedKey = live.getAttribute(KEY_ATTRIBUTE)
    const mapped = (savedKey ? original.querySelector('[' + KEY_ATTRIBUTE + '="' + CSS.escape(savedKey) + '"]') : null) ?? (sourceId === null ? undefined : elements.get(sourceId))
    const element = mapped?.tagName === live.tagName ? mapped : undefined
    const id = live.id && rendered.querySelectorAll('#' + CSS.escape(live.id)).length === 1 ? live.id : undefined
    const key = live.getAttribute(KEY_ATTRIBUTE)
    const target: SavedState = { tag: live.tagName, ...(id ? { id } : {}), ...(key ? { key } : {}), ...(element ? { source: getHtmlBlockId(element) } : {}) }
    if (element && element !== original.body && element.hasAttribute('contenteditable')
      && element.getAttribute('contenteditable') !== 'false'
      && (editedText.has(sourceId!) || previousTextKeys.has(element.getAttribute(KEY_ATTRIBUTE) ?? ''))) {
      if (editedText.has(sourceId!)) element.innerHTML = editedRegionHtml(live)
      remember(element, element, { ...target, html: element.innerHTML })
      editableRoots.push(live)
      continue
    }
    if (element && element !== original.body
      && !live.closest('script, style, noscript, template, svg, math, textarea, select')
      && !live.matches(CONTROL)
      && !live.querySelector('script, style, link, meta, base, iframe, object, embed, canvas')
      && (editedStructure.has(sourceId!) || previousStructureKeys.has(element.getAttribute(KEY_ATTRIBUTE) ?? ''))) {
      remember(live, element, { ...target, children: '' })
      editableRoots.push(live)
      continue
    }
    if (live.matches(CONTROL)) {
      const input = live as HTMLInputElement
      if (live.tagName === 'INPUT' && ['button', 'submit', 'reset', 'image'].includes(input.type)) continue
      target.control = controls.indexOf(live)
      if (live.getAttribute('name')) target.name = live.getAttribute('name')!
      if (element?.tagName === 'SELECT') {
        const optionIds = new Set(Array.from((element as HTMLSelectElement).options, getHtmlBlockId))
        if (Array.from((live as HTMLSelectElement).selectedOptions).some(option => !optionIds.has(option.getAttribute(SOURCE_ATTRIBUTE) ?? ''))) delete target.source
      }
      remember(live, element, target)
      if (!element || editableRoots.some(root => root.contains(live))) continue
      if (element.tagName === 'TEXTAREA') element.textContent = (live as HTMLTextAreaElement).value
      else if (element.tagName === 'SELECT') {
        const choices = Array.from((live as HTMLSelectElement).options)
        // Scripts may reorder choices; source IDs retain option identity.
        Array.from((element as HTMLSelectElement).options).forEach(option => {
          const choice = choices.find(item => item.getAttribute(SOURCE_ATTRIBUTE) === getHtmlBlockId(option))
          if (choice) option.toggleAttribute('selected', choice.selected)
        })
      } else if (input.type === 'checkbox' || input.type === 'radio') element.toggleAttribute('checked', input.checked)
      else element.setAttribute('value', input.value)
    } else if (((sourceId !== null && dynamic.has(sourceId)) || live.tagName === 'OUTPUT')
      && !live.closest('script, style, noscript, template, svg, math, textarea, select')
      && !live.children.length && (!element || !element.children.length)
      && (element || id)) {
      remember(live, element, target)
      if (element) element.textContent = live.textContent
    }
  }
  if (states.length) writeStates(original, states)
  const after = serialize(original)
  return before === after ? source : parsed.serialize()
}


function stateIdentity(state: SavedState) {
  return JSON.stringify([state.tag, state.id ? 'id' : state.key ? 'key' : 'control', state.id ?? state.key ?? state.control])
}

function withoutControlValues(html: string) {
  const template = document.createElement('template')
  template.innerHTML = html
  // Values belong to independent field states. Keep checkbox/radio values and
  // button captions, which describe the control rather than its edited value.
  template.content.querySelectorAll('input').forEach(input => {
    if (!['checkbox', 'radio', 'button', 'submit', 'reset', 'image'].includes(input.type)) input.removeAttribute('value')
    input.removeAttribute('checked')
  })
  template.content.querySelectorAll('textarea').forEach(textarea => { textarea.textContent = '' })
  template.content.querySelectorAll('option').forEach(option => option.removeAttribute('selected'))
  return template.innerHTML
}

function stateValue(state: SavedState) {
  return JSON.stringify([state.value, state.checked, state.selected, state.text, state.html, state.children])
}

// Runtime fields are indivisible values. Two computers choosing 19 and 7 must
// converge on one choice, while edits to different controls both survive.
export function htmlRuntimeStateChanges(previous: string, next: string): Map<string, string | null> {
  const changes = new Map<string, string | null>()
  if (!previous.includes(STATE_ATTRIBUTE) && !next.includes(STATE_ATTRIBUTE)) return changes
  const before = new DOMParser().parseFromString(previous, 'text/html')
  const after = new DOMParser().parseFromString(next, 'text/html')
  const states = (document: Document): SavedState[] => {
    try {
      const value: unknown = JSON.parse(document.querySelector('script[' + STATE_ATTRIBUTE + ']')?.textContent ?? '[]')
      return Array.isArray(value) ? value : []
    } catch { return [] }
  }
  const oldStates = new Map(states(before).map(state => [stateIdentity(state), state]))
  const nextStates = new Map(states(after).map(state => [stateIdentity(state), state]))
  const elements = new Map([before.body, ...before.body.querySelectorAll('*')].map(element => [getHtmlBlockId(element), element]))
  for (const [key, state] of nextStates) {
    const element = sourceElement(before, elements, state)
      ?? (state.id ? before.getElementById(state.id) : state.source !== undefined ? elements.get(state.source) : !state.key && state.control !== undefined ? before.querySelectorAll(CONTROL)[state.control] : null)
    const baseline = oldStates.get(key) ?? (element ? readState(element, state) : undefined)
    if (!baseline || stateValue(state) !== stateValue(baseline)) changes.set(key, JSON.stringify(state))
  }
  for (const key of oldStates.keys()) if (!nextStates.has(key)) changes.set(key, null)
  return changes
}
