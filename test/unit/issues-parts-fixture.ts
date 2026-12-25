// Issues that together have every field the schema knows, for the tests of the parts, and the small tools those tests share.
import assert from 'node:assert/strict'
import { diff, mount, split, type Here, type LocalState, type MountedIssue, type PartChanges, type WholeIssue } from '../../extensions/issues/parts-rules.ts'
import { Issue, ItemsDoc } from '../../extensions/issues/schema.ts'

export const HERE: Here = { machine: 'machine-a', mark: 'k3x' }
export const THERE: Here = { machine: 'machine-b', mark: '7qp' }
export const T0 = '2026-12-12T10:00:00.000Z'
export const T1 = '2026-12-12T11:00:00.000Z'
const ANA = { at: T0, by: 'a1', byName: 'ana' }
const LAST = { updated: T1, updatedBy: 'user', updatedByName: 'Guga' }
const common = { ...ANA, ...LAST }
const hold = { reason: 'falta saber', review: T1, every: 60, ...ANA }

export const DESCRIPTION = 'Antes.\n\n## Visão\n\nComo Bia eu quero achar.\n\n- v1: a busca acha.\n\n## Como está hoje\n\nNada.\n'

/** Every field at once, as far as they fit together. */
const full = (): WholeIssue => ({
  description: DESCRIPTION,
  issue: {
    id: 'i_ab12cd3', number: 84, title: 'Nada se perde', owner: 'a1', ownerName: 'ana', to: 'user', toName: 'Guga', openedBy: 'user', openedByName: 'Guga', tags: ['sync', 'a b'],
    channel: 'c1', channelAt: T0, desk: 'desk1', created: T0, ...LAST, closedAt: T1, closedBy: 'user', closedByName: 'Guga', closedNote: 'pronto', started: T0,
    pause: { kind: 'suspended', reason: 'espera', back: { issue: 'i_zz12cd3', date: '2026-12-20', phrase: 'depois' }, ...ANA, batch: 'b_1', seen: true },
    visionChange: { ...ANA, why: 'mudou', before: '## Visão\n\nA de antes.' },
    extra: { minha_chave: 'v', lista: ['x', 'y'] },
  },
  doc: {
    version: 1, rev: 31, next: 60, ...LAST,
    questions: [
      { id: 'q1', text: 'Pode?', why: 'w', ...common, block: true, detail: 'd', suggestion: 's', options: ['sim', 'não'], state: 'resolved', answer: 'sim', resolvedAt: T1, resolvedBy: 'user', resolvedByName: 'Guga' },
      { id: 'q12', text: 'Quando?', ...common, state: 'open' },
    ],
    plan: [
      { id: 'p9', text: 'M', why: 'w', ...common, state: 'planned' },
      { id: 'p3', text: 'a', ...common, block: true, parent: 'p9', state: 'blocked', hold: { ...hold, way: 'agent', plan: 'tentar', wait: { issue: 'i_zz12cd3', number: 7 }, woke: { why: 'resource', at: T1, n: 2, free: 3.5, nobody: true } } },
      { id: 'p20', text: 'b', ...common, parent: 'p9', state: 'blocked', hold: { ...hold, way: 'to', wait: { question: 'q12' } } },
      { id: 'p4', text: 'N', ...common, state: 'planned' },
      { id: 'p5', text: 'c', ...common, parent: 'p4', state: 'blocked', hold: { ...hold, way: 'agent', plan: 'esperar', wait: { resource: 'disk', free: 10 } } },
      { id: 'p6', text: 'd', ...common, parent: 'p4', state: 'blocked', hold: { ...hold, way: 'agent', plan: 'esperar', wait: { date: true } } },
      { id: 'p7', text: 'e', ...common, state: 'done', redo: 'd2' },
    ],
    yours: [{ id: 'y8', text: 'olhar', why: 'w', ...common, block: true, done: false }],
    deliverables: [
      { id: 'd2', text: 'A tela', why: 'v1 | w', ...common, block: true, description: 'd', passlist: [{ id: 'c10', text: 'abre' }, { id: 'c11', text: 'fecha', passed: ANA }], milestone: 'p9', state: 'returned', round: 2, file: 'foto.png', note: 'falta', deliveredAt: T0, deliveredBy: 'a1', deliveredByName: 'ana', decidedAt: T1, decidedBy: 'user', decidedByName: 'Guga' },
    ],
    workflow: [{ id: 'r14', text: 'provar', why: 'w', ...common, block: true }, { id: 'r13', text: 'medir', ...common }],
    dev: [{ id: 'dev15', text: 'não medi', ...common, block: true, why: 'era pequeno', rule: 'r13' }],
    wf: { from: ['w_ab12cd3', 'w_zz12cd3'], fromName: ['Obra', 'Prova'], base: ['provar', 'medir'], by: 'ana', at: T0 },
    used: [
      { id: 'u16', text: 'a pasta', why: 'w', ...common, block: true, kind: 'folder', where: 'C:\\casa\\pasta', undo: 'rm pasta', until: { milestone: 'p9' }, state: 'left', endedAt: T1, endedBy: 'a1', endedByName: 'ana', left: 'serve ainda', file: 'foto.png' },
      { id: 'u17', text: 'a porta', ...common, kind: 'port', where: '7070', until: { words: 'até o fim' }, state: 'in-use' },
    ],
    stopped: { why: 'due', at: T1, n: 1, free: 0, nobody: true },
  },
  blocks: new Map(['q1', 'p3', 'y8', 'd2', 'r14', 'dev15', 'u16'].map((id) => [id, `# ${id}\r\n\r\ntexto`])),
  names: { c1: 'sala', desk1: 'tether' },
})
/** The other shape of the fields that take more than one, and as little as an issue may have. */
const bare = (): WholeIssue => ({
  description: '',
  issue: { id: 'i_ab12cd3', number: 1, title: 'x', to: 'user', toName: '', openedBy: 'a1', openedByName: 'ana', tags: [], created: T0, updated: T0, started: false, pause: { kind: 'hibernated', ...ANA } },
  doc: { version: 1, rev: 0, next: 1, updated: T0, updatedBy: 'a1', updatedByName: 'ana', questions: [], plan: [], yours: [], deliverables: [], workflow: [], dev: [], used: [], wf: { from: 'w_ab12cd3', fromName: 'Obra' } },
  blocks: new Map(),
})
/** The same as `full`, with every item, check, rule, deviation and used thing made on a machine away from home: each id, and whatever cites it, ends with its mark. */
export const marked = (): WholeIssue => {
  const mark = (text: string): string => text.replace(/^(dev|[qpydcru])([1-9]\d*)$/, '$1$2-k3x')
  const whole = full()
  return {
    ...whole,
    doc: JSON.parse(JSON.stringify(whole.doc), (_, v: unknown) => (typeof v === 'string' ? mark(v) : v)) as WholeIssue['doc'],
    blocks: new Map([...whole.blocks!].map(([id, text]) => [mark(id), text])),
  }
}
export const SAMPLES = (): WholeIssue[] => [full(), bare(), marked()]

/** The issue as the store would read it back from its parts. */
export function reread(parts: ReadonlyMap<string, string>, local?: LocalState): MountedIssue {
  const m = mount('i_ab12cd3', parts, local)
  assert.ok(m)
  return m
}
export const partsOf = (whole: WholeIssue, here = HERE): { parts: Map<string, string>; local: LocalState } => split(whole, here)

/** Fits the schema, and comes back the same from its parts. */
export function assertRoundTrip(whole: WholeIssue): void {
  Issue.parse(whole.issue)
  ItemsDoc.parse(whole.doc)
  const { parts, local } = split(whole, HERE)
  // The local state goes to a file too.
  const m = reread(parts, JSON.parse(JSON.stringify(local)) as LocalState)
  assert.deepEqual(m.problems, [])
  assert.deepEqual({ issue: m.issue, description: m.description, doc: m.doc, blocks: m.blocks, elsewhere: m.elsewhere }, { issue: whole.issue, description: whole.description, doc: whole.doc, blocks: whole.blocks ?? new Map(), elsewhere: [] })
}

/** Applies what an act wrote, and proves that it reads back as the act left it. */
export function apply(parts: ReadonlyMap<string, string>, before: MountedIssue, after: WholeIssue, here = HERE): { parts: Map<string, string>; now: MountedIssue; changes: PartChanges; wrote: string[] } {
  const changes = diff(before, after, here)
  const next = new Map([...parts, ...changes.write])
  const now = reread(next, changes.local)
  assert.deepEqual(now.doc, after.doc)
  assert.equal(now.description, after.description)
  return { parts: next, now, changes, wrote: [...changes.write.keys()] }
}
