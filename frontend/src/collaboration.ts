import * as Y from 'yjs'
import { ChangeSet, type ChangeSpec } from '@codemirror/state'
import { textChanges } from './textChanges'
import { htmlRuntimeStateChanges } from './htmlRuntimeState'
import type { DraftMetadata, StoredDraft } from './storage'

interface SyncMessage {
  update: string
  stateVector: string
}

export interface SyncResponse extends SyncMessage {
  draft: StoredDraft
}

interface PendingDraft {
  draft: StoredDraft
  update: string
}

function encode(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

function decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
}

/** Yjs updates are durable before sending and safe to replay after a lost response. */
export class SharedDraftSession {
  private readonly doc = new Y.Doc()
  private readonly text = this.doc.getText('content')
  private readonly metadata = this.doc.getMap('metadata')
  private readonly htmlRuntime = this.doc.getMap<string | null>('htmlRuntime')
  private readonly prefix: string
  private readonly pendingKey: string
  private readonly recovered = new Map<string, string>()
  private record!: StoredDraft
  private serverState: Uint8Array | undefined
  private generation = 0
  private acknowledged = 0
  private inFlight: Promise<StoredDraft> | null = null

  constructor(
    documentId: string,
    private readonly request: (message: SyncMessage) => Promise<SyncResponse>,
    private readonly onChange: (draft: StoredDraft, changes: ChangeSet) => void,
  ) {
    this.prefix = `markword.pending.${encodeURIComponent(documentId)}.`
    this.pendingKey = this.prefix + this.doc.clientID
  }

  get pending() { return this.generation !== this.acknowledged || this.recovered.size > 0 }

  get draft(): StoredDraft {
    return { ...this.record, content: this.text.toString(), metadata: this.metadata.toJSON() as DraftMetadata }
  }

  async initialize(load: () => Promise<StoredDraft>): Promise<StoredDraft> {
    // Separate keys keep simultaneous offline tabs from replacing each other's work.
    for (const key of Object.keys(localStorage).filter((key) => key.startsWith(this.prefix))) {
      const value = localStorage.getItem(key)!
      const pending = JSON.parse(value) as PendingDraft
      Y.applyUpdate(this.doc, decode(pending.update))
      this.record = pending.draft
      this.recovered.set(key, value)
    }
    try {
      this.record = await load()
      return await this.flush()
    } catch (error) {
      if (!this.recovered.size) throw error
      return this.draft
    }
  }

  update(content: string, metadata: DraftMetadata, editorChanges?: ChangeSet, editorSource?: string): boolean {
    const previous = this.text.toString()
    // CodeMirror normalizes imported CRLF/CR line endings to LF. Its offsets
    // describe that normalized source until the first edit saves it.
    const changes = editorChanges && editorSource === previous ? editorChanges : textChanges(previous, content)
    const runtimeChanges = metadata.mode === 'html' ? htmlRuntimeStateChanges(previous, content) : new Map<string, string | null>()
    const changedMetadata = Object.entries(metadata).filter(([key, value]) => this.metadata.get(key) !== value)
    if (changes.empty && !changedMetadata.length) return false
    this.doc.transact(() => {
      // Applying from the end keeps CodeMirror's UTF-16 offsets valid for Y.Text.
      const edits: { from: number; to: number; insert: string }[] = []
      changes.iterChanges((from, to, _fromB, _toB, insert) => edits.push({ from, to, insert: insert.toString() }))
      for (const { from, to, insert } of edits.reverse()) {
        if (to > from) this.text.delete(from, to - from)
        if (insert) this.text.insert(from, insert)
      }
      for (const [key, value] of changedMetadata) this.metadata.set(key, value)
      for (const [key, value] of runtimeChanges) this.htmlRuntime.set(key, value)
    })
    this.generation++
    this.persist()
    return true
  }

  private persist() {
    localStorage.setItem(this.pendingKey, JSON.stringify({
      draft: this.draft, update: encode(Y.encodeStateAsUpdate(this.doc)),
    } satisfies PendingDraft))
  }

  checkpoint(): StoredDraft {
    if (this.pending) this.persist()
    return this.draft
  }

  async flush(): Promise<StoredDraft> {
    if (this.inFlight) {
      await this.inFlight
      if (!this.pending) return this.draft
    }
    // Serialize requests: a response can only acknowledge the edits it actually sent.
    if (this.inFlight) return this.flush()
    this.inFlight = this.exchange()
    try { await this.inFlight }
    finally { this.inFlight = null }
    if (this.pending) return this.flush()
    return this.draft
  }

  private async exchange(): Promise<StoredDraft> {
    const generation = this.generation
    const response = await this.request({
      update: encode(Y.encodeStateAsUpdate(this.doc, this.serverState)),
      stateVector: encode(Y.encodeStateVector(this.doc)),
    })
    const before = this.draft
    const edits: ChangeSpec[] = []
    const observe = (event: Y.YTextEvent) => {
      let position = 0
      for (const part of event.delta) {
        if (part.retain) position += part.retain
        if (part.insert) edits.push({ from: position, insert: part.insert as string })
        if (part.delete) {
          edits.push({ from: position, to: position + part.delete })
          position += part.delete
        }
      }
    }
    this.text.observe(observe)
    Y.applyUpdate(this.doc, decode(response.update))
    this.text.unobserve(observe)
    this.serverState = decode(response.stateVector)
    this.record = response.draft
    this.acknowledged = generation
    for (const [key, value] of this.recovered) {
      if (localStorage.getItem(key) === value) localStorage.removeItem(key)
      this.recovered.delete(key)
    }
    if (this.pending) this.persist()
    else localStorage.removeItem(this.pendingKey)
    const draft = this.draft
    if (before.content !== draft.content || JSON.stringify(before.metadata) !== JSON.stringify(draft.metadata)) {
      this.onChange(draft, ChangeSet.of(edits, before.content.length, '\n'))
    }
    return draft
  }
}
