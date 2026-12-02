import { getHtmlBlockId } from './htmlBlocks'
import { shortcutFromEvent } from './shortcuts'

export type HtmlRuntimeFocus = { id?: string; key?: string; source?: string; control: number; from: number | null; to: number | null; direction?: 'forward' | 'backward' | 'none'; scrollTop: number; scrollLeft: number; scrollX: number; scrollY: number }
export type HtmlRenderSnapshot = { html: string; dynamicIds: string[]; interacted?: boolean; editedTextIds?: string[]; editedStructureIds?: string[]; focus?: HtmlRuntimeFocus }

const CHANNEL = 'markword-html-runtime'
const CAPTURE_TIMEOUT = 3000
const SOURCE_ATTRIBUTE = 'data-markword-source-id'
const RUNTIME_ATTRIBUTE = 'data-markword-runtime'
const SCRIPT_ATTRIBUTE = 'data-markword-runtime-script'
const SCRIPT_TYPE_ATTRIBUTE = 'data-markword-runtime-type'
const POLICY = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data: https: http:; img-src data: blob: https: http:; font-src data: https: http:; media-src data: blob: https: http:; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

function isExecutableScript(script: HTMLScriptElement) {
  const type = script.type.trim().toLowerCase()
  return !type || type === 'module' || /^(?:application|text)\/(?:java|ecma)script(?:\s*;|$)/.test(type)
}

export function hasHtmlScripts(source: string) {
  const document = new DOMParser().parseFromString(source, 'text/html')
  return Array.from(document.scripts).some(isExecutableScript)
}

// Keep a serialized document inside an inline script without introducing a closing tag.
function scriptString(value: string) {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

function runtimeDocument(source: string, settleAnimations: boolean) {
  const document = new DOMParser().parseFromString(source, 'text/html')
  ;[document.body, ...document.body.querySelectorAll('*')].forEach((element) => element.setAttribute(SOURCE_ATTRIBUTE, getHtmlBlockId(element)))
  document.querySelectorAll('base, iframe, object, embed, meta[http-equiv]').forEach((element) => element.remove())
  for (const script of Array.from(document.scripts)) {
    if (!isExecutableScript(script)) continue
    script.setAttribute(SCRIPT_ATTRIBUTE, script.hasAttribute('src') ? 'external' : 'inline')
    script.setAttribute(SCRIPT_TYPE_ATTRIBUTE, script.getAttribute('type') ?? '')
    script.removeAttribute('src')
    script.type = 'application/x-markword-script'
  }
  const policy = document.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = POLICY
  policy.setAttribute(RUNTIME_ATTRIBUTE, '')
  document.head.prepend(policy)
  const bridge = document.createElement('script')
  bridge.setAttribute(RUNTIME_ATTRIBUTE, '')
  bridge.textContent = `(() => {
    const channel = ${scriptString(CHANNEL)};
    const sourceAttribute = ${scriptString(SOURCE_ATTRIBUTE)};
    const runtimeAttribute = ${scriptString(RUNTIME_ATTRIBUTE)};
    const scriptAttribute = ${scriptString(SCRIPT_ATTRIBUTE)};
    const scriptTypeAttribute = ${scriptString(SCRIPT_TYPE_ATTRIBUTE)};
    const send = parent.postMessage.bind(parent);
    const shortcutFromEvent = ${shortcutFromEvent.toString()};
    let shortcuts = [];
    document.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return;
      const shortcut = shortcutFromEvent(event);
      if (shortcut === '?' && event.target.closest?.('input, textarea, select, [contenteditable]')) return;
      if (event.key !== 'Escape' && !shortcuts.includes(shortcut)) return;
      if (event.key !== 'Escape') { event.preventDefault(); event.stopPropagation(); }
      send({ channel, kind: 'shortcut', key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey }, '*');
    }, true);
    const originals = new Map([document.body, ...document.body.querySelectorAll('[' + sourceAttribute + ']')].map(element => [element.getAttribute(sourceAttribute), element]));
    const savedControlKeys = new Map();
    document.querySelectorAll('input, textarea, select').forEach(control => {
      const key = control.getAttribute('data-markword-saved-key');
      if (key && !savedControlKeys.has(key)) savedControlKeys.set(key, control);
    });
    window.addEventListener('message', event => {
      if (event.source === parent && event.data?.channel === channel && event.data.kind === 'ping') send({ channel, kind: 'pong', sequence: event.data.sequence }, '*');
    });
    const dynamicIds = new Set();
    const editedTextIds = new Set();
    const editedStructureIds = new Set();
    let timer;
    let loaded = false;
    let interacted = false;
    const settleAnimations = ${settleAnimations};
    const animationFrames = new Set();
    let renderDeadline = Infinity;
    if (settleAnimations) {
      const requestFrame = window.requestAnimationFrame.bind(window);
      const cancelFrame = window.cancelAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => {
        const id = requestFrame(time => {
          animationFrames.delete(id);
          try { callback(time); } finally { schedule(); }
        });
        animationFrames.add(id);
        return id;
      };
      window.cancelAnimationFrame = id => { cancelFrame(id); animationFrames.delete(id); schedule(); };
    }
    const isRuntimeNode = node => node.nodeType === 1 && (node.tagName === 'SCRIPT' || node.hasAttribute(runtimeAttribute));
    const record = records => {
      for (const mutation of records) {
        if (mutation.type === 'attributes') continue;
        if (mutation.type === 'childList' && [...mutation.addedNodes, ...mutation.removedNodes].every(isRuntimeNode)) continue;
        const element = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
        if (!element || element.closest('script, style, [' + runtimeAttribute + ']')) continue;
        let original = element;
        while (original && originals.get(original.getAttribute(sourceAttribute)) !== original) original = original.parentElement;
        if (original) {
          const id = original.getAttribute(sourceAttribute);
          dynamicIds.add(id);
          if (interacted && mutation.type === 'childList' && [...mutation.addedNodes, ...mutation.removedNodes].some(node => node.nodeType === 1 && !isRuntimeNode(node))) editedStructureIds.add(id);
        }
      }
    };
    const capture = (requestId) => {
      record(observer.takeRecords());
      // The key travels with a generated control when its row moves or is
      // reopened on another device. Authored paths agree on the first save.
      document.querySelectorAll('input:not([type=file]):not([type=password]), textarea, select').forEach(control => {
        const existing = control.getAttribute('data-markword-saved-key');
        const owner = existing && savedControlKeys.get(existing);
        if (existing && (!owner?.isConnected || owner === control)) { savedControlKeys.set(existing, control); return; }
        const source = control.getAttribute(sourceAttribute);
        const authored = source !== null && originals.get(source) === control;
        const id = control.id && document.querySelectorAll('#' + CSS.escape(control.id)).length === 1 ? control.id : null;
        const base = authored ? 'source-' + source : id ? 'id-' + id : 'runtime-' + (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2));
        let key = base, suffix = 1;
        while (savedControlKeys.get(key)?.isConnected && savedControlKeys.get(key) !== control) key = base + '-' + ++suffix;
        control.setAttribute('data-markword-saved-key', key);
        savedControlKeys.set(key, control);
      });
      const copy = document.documentElement.cloneNode(true);
      const liveSources = document.querySelectorAll('[' + sourceAttribute + ']');
      copy.querySelectorAll('[' + sourceAttribute + ']').forEach((element, index) => {
        if (originals.get(element.getAttribute(sourceAttribute)) !== liveSources[index]) element.removeAttribute(sourceAttribute);
      });
      const liveControls = document.querySelectorAll('input, textarea, select');
      copy.querySelectorAll('input, textarea, select').forEach((element, index) => {
        const live = liveControls[index];
        if (element.tagName === 'TEXTAREA') element.textContent = live.value;
        else if (element.tagName === 'SELECT') [...element.options].forEach((option, index) => option.toggleAttribute('selected', live.options[index].selected));
        else { element.setAttribute('value', live.value); element.toggleAttribute('checked', live.checked); }
      });
      const canvases = document.querySelectorAll('canvas');
      copy.querySelectorAll('canvas').forEach((canvas, index) => {
        try {
          const image = document.createElement('img');
          for (const attribute of canvas.attributes) image.setAttribute(attribute.name, attribute.value);
          image.src = canvases[index].toDataURL();
          image.width = canvases[index].width;
          image.height = canvases[index].height;
          canvas.replaceWith(image);
        } catch { /* A canvas containing protected image pixels cannot be exported. */ }
      });
      copy.querySelectorAll('[' + runtimeAttribute + ']').forEach(element => element.remove());
      copy.querySelectorAll('[' + scriptAttribute + ']').forEach(element => {
        element.removeAttribute(scriptAttribute);
        element.removeAttribute(scriptTypeAttribute);
      });
      const active = document.activeElement;
      const focus = active?.matches('input:not([type=file]):not([type=password]), textarea, select') ? {
        id: active.id || undefined, key: active.getAttribute('data-markword-saved-key') || undefined,
        source: active.getAttribute(sourceAttribute) ?? undefined, control: [...liveControls].indexOf(active),
        from: active.selectionStart ?? null, to: active.selectionEnd ?? null, direction: active.selectionDirection ?? undefined,
        scrollTop: active.scrollTop, scrollLeft: active.scrollLeft, scrollX: window.scrollX, scrollY: window.scrollY
      } : undefined;
      send({ channel, kind: 'snapshot', html: '<!doctype html>\\n' + copy.outerHTML, dynamicIds: [...dynamicIds], editedTextIds: [...editedTextIds], editedStructureIds: [...editedStructureIds], interacted, requestId, focus }, '*');
    };
    const schedule = () => {
      if (!loaded) return;
      clearTimeout(timer);
      const remaining = renderDeadline - performance.now();
      timer = setTimeout(capture, settleAnimations && animationFrames.size ? Math.max(0, remaining) : 80);
    };
    const observer = new MutationObserver(records => { record(records); schedule(); });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    const interaction = () => {
      interacted = true;
      // A microtask sees synchronous page handlers without waiting for the
      // debounce used by background chart/DOM mutations.
      queueMicrotask(() => { if (loaded) capture(); });
    };
    // Property assignments do not emit input events or DOM mutations. Observe
    // native control setters so delayed page actions reach the same save queue.
    for (const [prototype, properties] of [
      [HTMLInputElement.prototype, ['value', 'checked']],
      [HTMLTextAreaElement.prototype, ['value']],
      [HTMLSelectElement.prototype, ['value', 'selectedIndex']],
      [HTMLOptionElement.prototype, ['selected']],
    ]) {
      for (const property of properties) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
        Object.defineProperty(prototype, property, { ...descriptor, set(value) {
          descriptor.set.call(this, value);
          if (loaded && interacted && this.isConnected) schedule();
        } });
      }
    }
    document.addEventListener('input', event => {
      const target = event.target;
      if (target instanceof HTMLElement && target.isContentEditable && target.hasAttribute('contenteditable')) {
        const id = target.getAttribute(sourceAttribute);
        if (originals.get(id) === target) editedTextIds.add(id);
      }
      interaction();
    }, true);
    document.addEventListener('change', interaction, true);
    document.addEventListener('click', interaction, true);
    document.addEventListener('reset', () => { interacted = true; setTimeout(capture, 0); }, true);
    window.addEventListener('message', event => {
      if (event.source !== parent || event.data?.channel !== channel) return;
      if (event.data.kind === 'shortcuts' && Array.isArray(event.data.shortcuts)) shortcuts = event.data.shortcuts;
      if (event.data.kind === 'capture') capture(event.data.requestId);
      if (event.data.kind === 'focus' && event.data.focus) {
        const saved = event.data.focus;
        const target = (saved.id && document.getElementById(saved.id))
          || (saved.key && document.querySelector('[data-markword-saved-key="' + CSS.escape(saved.key) + '"]'))
          || (saved.source !== undefined && document.querySelector('[' + sourceAttribute + '="' + CSS.escape(saved.source) + '"]'))
          || document.querySelectorAll('input, textarea, select')[saved.control];
        if (!target?.matches('input:not([type=file]):not([type=password]), textarea, select')) return;
        target.focus({ preventScroll: true });
        if (saved.from !== null && target.selectionStart !== null && target.selectionStart !== undefined) {
          target.setSelectionRange(saved.from, saved.to, saved.direction);
        }
        target.scrollTop = saved.scrollTop;
        target.scrollLeft = saved.scrollLeft;
        window.scrollTo(saved.scrollX, saved.scrollY);
      }
    });
    document.addEventListener('submit', event => event.preventDefault(), true);
    document.addEventListener('click', event => {
      const anchor = event.target.closest && event.target.closest('a[href]');
      if (anchor && !anchor.getAttribute('href').startsWith('#')) event.preventDefault();
    }, true);
    window.addEventListener('error', event => {
      event.preventDefault();
      if (event.message) send({ channel, kind: 'error', message: event.message }, '*');
    });
    for (const placeholder of [...document.querySelectorAll('script[' + scriptAttribute + ']')]) {
      if (placeholder.getAttribute(scriptAttribute) === 'external') continue;
      const script = document.createElement('script');
      for (const attribute of placeholder.attributes) if (attribute.name !== 'type' && attribute.name !== scriptAttribute && attribute.name !== scriptTypeAttribute) script.setAttribute(attribute.name, attribute.value);
      const type = placeholder.getAttribute(scriptTypeAttribute);
      if (type) script.type = type;
      script.textContent = placeholder.textContent;
      placeholder.replaceWith(script);
    }
    // Let authored load handlers and saved-state restoration finish first.
    window.addEventListener('load', () => setTimeout(() => { loaded = true; renderDeadline = performance.now() + ${CAPTURE_TIMEOUT}; schedule(); }, 0), { once: true });
  })();`
  document.body.append(bridge)
  return '<!doctype html>\n' + document.documentElement.outerHTML
}

export function createHtmlRuntimeDocument(source: string, options: { settleAnimations?: boolean } = {}) {
  // The trusted parent policy also constrains navigations initiated by the opaque
  // child. Its own CSP cannot prevent a script from navigating its own frame.
  const wrapperPolicy = POLICY.replace("frame-src 'none'", 'frame-src about:')
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${wrapperPolicy}"><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block;overflow:hidden}</style></head><body><script>(() => {
    const source = ${scriptString(runtimeDocument(source, options.settleAnimations === true))};
    const channel = ${scriptString(CHANNEL)};
    const frame = document.createElement('iframe');
    frame.title = 'HTML runtime document';
    frame.sandbox = 'allow-scripts';
    frame.referrerPolicy = 'no-referrer';
    let sequence = 0;
    let checkTimer;
    let shortcuts = [];
    window.addEventListener('message', event => {
      if (event.source === parent && event.data?.channel === channel && ['capture', 'focus', 'shortcuts'].includes(event.data.kind)) {
        if (event.data.kind === 'shortcuts') shortcuts = event.data.shortcuts;
        frame.contentWindow.postMessage(event.data, '*');
        return;
      }
      if (event.source !== frame.contentWindow || !event.data || event.data.channel !== channel) return;
      if (event.data.kind === 'pong') { if (event.data.sequence === sequence) clearTimeout(checkTimer); return; }
      parent.postMessage(event.data, '*');
    });
    frame.addEventListener('load', () => {
      clearTimeout(checkTimer);
      sequence += 1;
      checkTimer = setTimeout(() => { frame.srcdoc = source; }, 150);
      frame.contentWindow.postMessage({ channel, kind: 'ping', sequence }, '*');
      frame.contentWindow.postMessage({ channel, kind: 'shortcuts', shortcuts }, '*');
    });
    frame.srcdoc = source;
    document.body.append(frame);
    parent.postMessage({ channel, kind: 'wrapper-ready' }, '*');
  })();</script></body></html>`
}

export function subscribeHtmlRuntime(
  frame: HTMLIFrameElement,
  onSnapshot: (snapshot: HtmlRenderSnapshot) => void,
  onError: (message: string, fatal?: boolean) => void,
  onShortcut?: (event: KeyboardEvent) => void,
) {
  let received = false
  const timeout = window.setTimeout(() => { if (!received) onError('The HTML page did not finish rendering.', true) }, 15_000)
  const receive = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || !event.data || event.data.channel !== CHANNEL) return
    const message = event.data
    if (message.kind === 'shortcut' && typeof message.key === 'string' && typeof message.code === 'string') {
      onShortcut?.(new KeyboardEvent('keydown', {
        key: message.key, code: message.code, cancelable: true,
        ctrlKey: message.ctrlKey === true, metaKey: message.metaKey === true,
        altKey: message.altKey === true, shiftKey: message.shiftKey === true,
      }))
      return
    }
    if (message.kind === 'error' && typeof message.message === 'string') onError(message.message)
    if (message.kind !== 'snapshot' || typeof message.html !== 'string' || !Array.isArray(message.dynamicIds) || !message.dynamicIds.every((id: unknown) => typeof id === 'string')) return
    received = true
    window.clearTimeout(timeout)
    onSnapshot({ html: message.html, dynamicIds: message.dynamicIds, interacted: message.interacted === true, editedTextIds: Array.isArray(message.editedTextIds) ? message.editedTextIds.filter((id: unknown) => typeof id === 'string') : [], editedStructureIds: Array.isArray(message.editedStructureIds) ? message.editedStructureIds.filter((id: unknown) => typeof id === 'string') : [], focus: message.focus })
  }
  window.addEventListener('message', receive)
  return () => {
    window.clearTimeout(timeout)
    window.removeEventListener('message', receive)
  }
}

export function setHtmlRuntimeShortcuts(frame: HTMLIFrameElement, shortcuts: readonly string[]) {
  frame.contentWindow?.postMessage({ channel: CHANNEL, kind: 'shortcuts', shortcuts }, '*')
}

export function restoreHtmlRuntimeFocus(frame: HTMLIFrameElement, focus: HtmlRuntimeFocus) {
  frame.contentWindow?.postMessage({ channel: CHANNEL, kind: 'focus', focus }, '*')
}

let captureSequence = 0

export function captureHtmlRuntime(frame: HTMLIFrameElement): Promise<HtmlRenderSnapshot> {
  return new Promise((resolve, reject) => {
    const requestId = ++captureSequence
    const cleanup = () => { window.clearTimeout(timeout); window.removeEventListener('message', receive) }
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.data?.channel !== CHANNEL || event.data.kind !== 'snapshot' || event.data.requestId !== requestId) return
      const message = event.data
      if (typeof message.html !== 'string' || !Array.isArray(message.dynamicIds) || !message.dynamicIds.every((id: unknown) => typeof id === 'string')) return
      cleanup()
      resolve({ html: message.html, dynamicIds: message.dynamicIds, interacted: message.interacted === true, editedTextIds: Array.isArray(message.editedTextIds) ? message.editedTextIds.filter((id: unknown) => typeof id === 'string') : [], editedStructureIds: Array.isArray(message.editedStructureIds) ? message.editedStructureIds.filter((id: unknown) => typeof id === 'string') : [], focus: message.focus })
    }
    const timeout = window.setTimeout(() => { cleanup(); reject(new Error('Could not read the current page state. Try saving again.')) }, CAPTURE_TIMEOUT)
    window.addEventListener('message', receive)
    frame.contentWindow?.postMessage({ channel: CHANNEL, kind: 'capture', requestId }, '*')
  })
}

export function renderHtmlDocument(source: string, signal?: AbortSignal): Promise<HtmlRenderSnapshot> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
    const frame = document.createElement('iframe')
    frame.title = 'HTML rendering'
    frame.setAttribute('aria-hidden', 'true')
    // Configure the detached frame so an initial about:blank navigation cannot race srcdoc.
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.referrerPolicy = 'no-referrer'
    frame.srcdoc = createHtmlRuntimeDocument(source, { settleAnimations: true })
    // Offscreen frames pause requestAnimationFrame in Chromium. Keep the render
    // surface in the viewport without displaying it or intercepting input.
    frame.style.cssText = 'position:fixed;left:0;top:0;width:1280px;max-width:100vw;height:900px;max-height:100dvh;border:0;opacity:0;z-index:-1;pointer-events:none'
    const cleanup = () => { dispose(); frame.remove(); signal?.removeEventListener('abort', abort) }
    const abort = () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')) }
    const dispose = subscribeHtmlRuntime(frame, snapshot => { cleanup(); resolve(snapshot) }, (message, fatal) => {
      if (fatal) { cleanup(); reject(new Error(message)) }
    })
    signal?.addEventListener('abort', abort, { once: true })
    document.body.append(frame)
  })
}
