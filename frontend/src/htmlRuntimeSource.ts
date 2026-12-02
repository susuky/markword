import { htmlLanguage } from '@codemirror/lang-html'
import type { SyntaxNode } from '@lezer/common'

type Binding = {
  element: Element
  node: SyntaxNode
  open: SyntaxNode
  attributes: Map<string, string>
  html: string
}

// A DOM serializer normalizes unrelated source spelling. Runtime changes need
// the original attribute ranges so removing checked never touches checkbox.
export function runtimeSource(source: string) {
  const document = new DOMParser().parseFromString(source, 'text/html')
  const elements = Array.from(document.querySelectorAll('*'))
  const known = new Set(elements)
  const bindings: Binding[] = []
  let cursor = 0
  htmlLanguage.parser.parse(source).iterate({
    enter(ref) {
      if (ref.name !== 'Element') return
      const node = ref.node
      const open = node.getChild('OpenTag') ?? node.getChild('SelfClosingTag')
      const name = open?.getChild('TagName')
      if (!open || !name) return
      const tag = source.slice(name.from, name.to).toUpperCase()
      const index = elements.findIndex((element, index) => index >= cursor && element.tagName === tag)
      if (index < 0) return
      const element = elements[index]
      cursor = index + 1
      bindings.push({ element, node, open, attributes: new Map(Array.from(element.attributes, attr => [attr.name, attr.value])), html: element.innerHTML })
    },
  })
  return {
    document,
    serialize(regions: ReadonlySet<Element> = new Set()) {
      const edits: { from: number; to: number; insert: string }[] = []
      for (const binding of bindings) {
        const { element, node, open, attributes, html } = binding
        if (!document.contains(element)) continue
        const current = new Map(Array.from(element.attributes, attr => [attr.name, attr.value]))
        const attributeNodes = new Map(open.getChildren('Attribute').map(attr => {
          const name = attr.getChild('AttributeName')!
          return [source.slice(name.from, name.to).toLowerCase(), attr]
        }))
        for (const name of new Set([...attributes.keys(), ...current.keys()])) {
          if (attributes.get(name) === current.get(name) && attributes.has(name) === current.has(name)) continue
          const attr = attributeNodes.get(name)
          const value = current.get(name)
          const escaped = value?.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
          const insert = value === undefined ? '' : name + '="' + escaped + '"'
          if (attr) edits.push({ from: attr.from, to: attr.to, insert })
          else {
            const ending = open.getChild('EndTag') ?? open.getChild('SelfCloseEndTag')
            const at = ending?.from ?? open.to - 1
            edits.push({ from: at, to: at, insert: ' ' + insert })
          }
        }
        if (html !== element.innerHTML && (element.children.length === 0 || element.matches('textarea, [contenteditable]') || regions.has(element))) {
          const close = node.getChild('CloseTag')
          edits.push({ from: open.to, to: close?.from ?? node.to, insert: element.innerHTML })
        }
      }
      const helpers = Array.from(document.querySelectorAll('script[data-markword-saved-state],script[data-markword-restore-state]')).filter(node => !known.has(node))
      if (helpers.length) {
        const head = bindings.find(binding => binding.element === document.head)
        const at = head?.node.getChild('CloseTag')?.from ?? source.length
        edits.push({ from: at, to: at, insert: helpers.map(node => node.outerHTML).join('') })
      }
      const selected: typeof edits = []
      for (const edit of edits.sort((a, b) => a.from - b.from || b.to - a.to)) {
        if (selected.length && edit.from < selected[selected.length - 1].to) continue
        selected.push(edit)
      }
      let result = source
      for (const edit of selected.reverse()) result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to)
      return result
    },
  }
}
