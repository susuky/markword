import { diff } from '@codemirror/merge'
import { ChangeSet, Text } from '@codemirror/state'

export function textChanges(previous: string, next: string): ChangeSet {
  return ChangeSet.of(diff(previous, next).map(({ fromA, toA, fromB, toB }) => ({
    from: fromA, to: toA, insert: next.slice(fromB, toB),
  })), previous.length, '\n')
}

export function mergeTextEdit(previous: string, next: string, current: string): string {
  if (previous === current) return next
  const requested = diff(previous, next)
  const concurrent = diff(previous, current)
  // The same source normalization can reach both tabs before either has seen
  // the other. Reapplying an identical replacement would duplicate its text.
  const distinct = requested.filter(change => !concurrent.some(other =>
    change.fromA === other.fromA && change.toA === other.toA
      && next.slice(change.fromB, change.toB) === current.slice(other.fromB, other.toB)))
  return ChangeSet.of(distinct.map(({ fromA, toA, fromB, toB }) => ({
    from: fromA, to: toA, insert: next.slice(fromB, toB),
  })), previous.length, '\n').map(textChanges(previous, current))
    .apply(Text.of(current.split('\n'))).toString()
}
