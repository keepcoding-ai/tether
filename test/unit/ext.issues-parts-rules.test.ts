// An issue as parts (extensions/issues/parts-rules.ts): it goes and comes back whole, an act writes only what it changed, and what
// arrives broken, newer or halfway from another machine hides nothing else and is never written over.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { diff, mount, split, type MountedIssue, type WholeIssue } from '../../extensions/issues/parts-rules.ts'
import { IssueError, openIssue } from '../../extensions/issues/rules.ts'
import { emptyItems, Issue, ItemsDoc, type PlanItem } from '../../extensions/issues/schema.ts'
import { visionPieces, withoutVision, writeVision } from '../../extensions/issues/vision-rules.ts'
import { setRules } from '../../extensions/issues/workflow-rules.ts'
import { apply, assertRoundTrip, DESCRIPTION, HERE, partsOf, reread, SAMPLES, T0, T1, THERE } from './issues-parts-fixture.ts'

type Raw = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const stamp = (min: number, by = 'a1') => ({ by, byName: by === 'a1' ? 'ana' : by, at: `2026-12-12T12:${String(min).padStart(2, '0')}:00.000Z` })
const edit = (parts: Map<string, string>, path: string, change: (p: Raw) => void): void => { const p = JSON.parse(parts.get(path)!) as Raw; change(p); parts.set(path, JSON.stringify(p)) }
const json = (parts: ReadonlyMap<string, string>, path: string): Raw => JSON.parse(parts.get(path)!) as Raw
const shape = (m: { doc: ItemsDoc }): string => { const depth = new Map<string, number>(); return m.doc.plan.map((p) => { const d = p.parent ? depth.get(p.parent)! + 1 : 0; depth.set(p.id, d); return '.'.repeat(d) + p.id }).join(' ') }
const planned = (outline: string): WholeIssue => ({
  issue: openIssue({ id: 'i_ab12cd3', number: 12, title: 'Deploy', person: { id: 'user', name: 'Guga' } }, stamp(0)).issue,
  description: DESCRIPTION, doc: applyOutline(emptyItems(stamp(0)), { outline }, stamp(0)).doc,
})
/** An issue in its parts, and an act on its items. */
const opened = (whole: WholeIssue) => { const { parts, local } = partsOf(whole); return { parts, m: reread(parts, local) } }
const withDoc = (m: MountedIssue, r: { doc: ItemsDoc }): WholeIssue => ({ ...m, doc: r.doc })
const refused = (path: string) => (e: unknown): boolean => e instanceof IssueError && e.code === 'broken-file' && e.message.includes(path) && /Nada foi gravado/.test(e.message)

// ---- every field -----------------------------------------------------------------------------

/** Every field a schema has, as paths; a list and the keys of a record are `*`. */
function fieldsOf(schema: z.ZodTypeAny, at = ''): string[] {
  if (schema instanceof z.ZodEffects) return fieldsOf(schema.innerType(), at)
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return fieldsOf(schema.unwrap(), at)
  if (schema instanceof z.ZodDefault) return fieldsOf(schema.removeDefault(), at)
  if (schema instanceof z.ZodArray) return fieldsOf(schema.element, `${at}.*`)
  if (schema instanceof z.ZodRecord) return [`${at}.*`]
  if (schema instanceof z.ZodUnion) return (schema.options as z.ZodTypeAny[]).flatMap((o) => fieldsOf(o, at))
  if (schema instanceof z.ZodObject) return Object.entries(schema.shape as Record<string, z.ZodTypeAny>).flatMap(([k, s]) => [`${at}.${k}`, ...fieldsOf(s, `${at}.${k}`)])
  return at === '' ? [] : [at]
}
function pathsOf(value: unknown, at = ''): string[] {
  if (Array.isArray(value)) return [at, ...value.flatMap((v) => pathsOf(v, `${at}.*`))]
  if (value === null || typeof value !== 'object') return [at]
  return [at, ...Object.entries(value).flatMap(([k, v]) => pathsOf(v, `${at}.${k}`))]
}

describe('there and back', () => {
  test('the samples have every field of the schema: a new one belongs in issues-parts-fixture.ts, and then its part has to keep it', () => {
    const used = new Set(SAMPLES().flatMap(({ issue, doc }) => [...pathsOf(issue, 'issue'), ...pathsOf(doc, 'doc')]))
    // The keys of `extra` are the file's own.
    if ([...used].some((p) => p.startsWith('issue.extra.'))) used.add('issue.extra.*')
    const missing = [...new Set([...fieldsOf(Issue, 'issue'), ...fieldsOf(ItemsDoc, 'doc')])].filter((p) => !used.has(p))
    assert.deepEqual(missing, [])
  })

  test('every field, together and each optional one taken away', () => {
    for (const whole of SAMPLES()) {
      assertRoundTrip(whole)
      const at = (path: string[]): Raw => path.reduce<Raw>((o, k) => o[k] as Raw, whole as unknown as Raw)
      let tried = 0
      for (const root of ['issue', 'doc']) {
        for (const path of pathsIn(at([root]), [root])) {
          const parent = at(path.slice(0, -1))
          if (Array.isArray(parent)) continue
          const key = path.at(-1)!
          const had = parent[key] as unknown
          delete parent[key]
          if (Issue.safeParse(whole.issue).success && ItemsDoc.safeParse(whole.doc).success && key !== 'block' && !['workflow', 'dev', 'used', 'passlist'].includes(key)) { assertRoundTrip(whole); tried++ }
          parent[key] = had
        }
      }
      assert.ok(tried > 0)
    }
  })

  test('a field no part keeps stops the split, never leaves in silence', () => {
    const [whole] = SAMPLES()
    assert.throws(() => split({ ...whole!, issue: { ...whole!.issue, novo: 1 } as Issue }, HERE), /"novo"/)
    assert.throws(() => split({ ...whole!, doc: { ...whole!.doc, novo: [] } as ItemsDoc }, HERE), /"novo"/)
  })

  test('the parts: their paths, sorted keys, the same text each time, and the last one is registro.json', () => {
    const [whole] = SAMPLES()
    const { parts } = partsOf(whole!)
    assert.deepEqual([...parts.keys()].filter((p) => p.startsWith('partes/')).sort(), ['d2', 'descricao', 'dev15', 'estado', 'etiquetas', 'gente', 'lugar', 'numero', 'p20', 'p3', 'p4', 'p5', 'p6', 'p7', 'p9', 'q1', 'q12', 'regras', 'u16', 'u17', 'visao', 'y8'].map((n) => `partes/${n}.json`))
    assert.equal([...parts.keys()].at(-1), 'registro.json')
    assert.deepEqual([...partsOf(SAMPLES()[0]!).parts], [...parts])
    for (const [path, text] of parts) {
      const part = JSON.parse(text) as Raw
      assert.deepEqual([Object.keys(part), part.v, typeof part.updated, text], [Object.keys(part).sort(), 1, 'string', `${JSON.stringify(part, null, 2)}\n`], path)
    }
    assert.deepEqual(json(parts, 'partes/lugar.json'), { channel: 'c1', channelAt: T0, channelName: 'sala', desk: 'desk1', deskName: 'tether', updated: T1, updatedBy: 'user', updatedByName: 'Guga', v: 1 })
    const { maquina, piso } = json(parts, 'registro.json')
    assert.deepEqual([maquina, piso], ['machine-a', 60])
  })

  test('what is of this machine never enters a part, and mount takes it back', () => {
    const [whole] = SAMPLES()
    const { parts, local } = partsOf(whole!)
    const text = [...parts.values()].join('')
    for (const word of ['pasta"', 'casa', '7070', '"woke"', '"stopped"', '"rev"', '"where"', '"undo"']) assert.ok(!text.replaceAll('"a pasta"', '').includes(word), word)
    assert.deepEqual(local, { rev: 31, used: { u16: { where: 'C:\\casa\\pasta', undo: 'rm pasta' }, u17: { where: '7070' } }, woke: { p3: { hold: T0, woke: { why: 'resource', at: T1, n: 2, free: 3.5, nobody: true } } }, stopped: { why: 'due', at: T1, n: 1, free: 0, nobody: true } })
    const other = reread(parts)
    assert.deepEqual([other.doc.rev, other.doc.stopped, other.doc.used, other.doc.plan[1]!.hold!.woke], [0, undefined, [], undefined])
    assert.deepEqual(other.elsewhere.map((u) => [u.id, u.text, u.machine, 'where' in u]), [['u16', 'a pasta', 'machine-a', false], ['u17', 'a porta', 'machine-a', false]])
    assert.deepEqual(other.problems, [])
    // The calls were for the impediment of that moment.
    edit(parts, 'partes/p3.json', (p) => { p.hold.at = T1 })
    assert.equal(reread(parts, local).doc.plan[1]!.hold!.woke, undefined)
  })

  test('a list a hand put out of order keeps it, and what comes later goes to the end', () => {
    const whole = SAMPLES()[0]!
    whole.doc.questions.reverse()
    whole.doc.used.reverse()
    assertRoundTrip(whole)
    const { parts, m } = opened(whole)
    assert.deepEqual(apply(parts, m, withDoc(m, askQuestion(m.doc, { question: 'e?' }, stamp(1)))).now.doc.questions.map((q) => q.id), ['q12', 'q1', 'q60'])
  })

  test('a flag with no text stays a flag; a text with no flag is kept, taken out', () => {
    const whole = SAMPLES()[0]!
    assertRoundTrip({ ...whole, blocks: new Map() })
    delete whole.doc.questions[0]!.block
    const { parts, local } = partsOf(whole)
    assert.deepEqual(json(parts, 'blocos/q1.json').removed, { at: T1, by: 'user', byName: 'Guga' })
    assert.deepEqual(reread(parts, local).doc, whole.doc)
  })

  test('the newest part dates the issue, even when an old clock left the items behind one of theirs', () => {
    const whole = planned('a\nb')
    whole.doc.plan[1] = { ...whole.doc.plan[1]!, ...{ updated: T1, updatedBy: 'b2', updatedByName: 'bia' } }
    whole.doc = { ...whole.doc, updated: T0 }
    const m = opened(whole).m
    assert.deepEqual([m.doc.updated, m.doc.updatedBy], [whole.doc.plan[0]!.updated > T1 ? whole.doc.plan[0]!.updated : T1, whole.doc.plan[0]!.updated > T1 ? 'a1' : 'b2'])
  })
})

/** The path of every value inside, as keys. */
function pathsIn(value: unknown, at: string[]): string[][] {
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([k, v]) => [[...at, k], ...pathsIn(v, [...at, k])])
}

// ---- the description -------------------------------------------------------------------------

describe('the vision in three pieces', () => {
  const block = '## Visão\n\nUma frase.\n\n- v1: um\n\n'
  const odd = [
    '', '\n', '\r\n', ' ', 'só texto', 'sem fim de linha\n\n\n', block, block.trimEnd(), `Antes.\n\n${block}## Depois\n\nfim`, `${block}# Outro\n${block}`, DESCRIPTION,
    '## Visão', '## Visão\n## Visão\n', '```\n## Visão\n```\n', '```\n## Visão\n', `# T\n\n~~~\n## Visão\n~~~\n${block}`, '## Visão\n```\n## Depois\n',
    '\uFEFF## Visão\nx\n## y', 'a\rb\r## Visão\r', '## Visão\r\n\nmisturado\r\n\n## Fim\n\r', '\u2028## Visão\n\u0000\u0007"\\ \u{1F355} e\u0301 \uD800 solto\n## z\n', '__proto__',
  ]
  test('put together they are the description, byte by byte, and so through the parts', () => {
    for (const d of odd.flatMap((t) => [t, t.replace(/\r?\n/g, '\r\n')])) {
      const { before, vision, after } = visionPieces(d)
      assert.equal(before + vision + after, d)
      assert.equal(before + after, withoutVision(d))
      assertRoundTrip({ ...planned('a'), description: d })
    }
  })

  test('an act on the vision writes only it; one on the rest leaves it alone', () => {
    for (const description of [DESCRIPTION, DESCRIPTION.replaceAll('\n', '\r\n')]) {
      const { parts, m } = opened({ ...planned('a'), description })
      const issue = { ...m.issue, updated: T1, updatedBy: 'user', updatedByName: 'Guga' }
      const a = apply(parts, m, { ...m, issue, description: writeVision(description, { phrase: 'Outra.' }) })
      assert.deepEqual(a.wrote, ['partes/visao.json'])
      assert.deepEqual(apply(parts, m, { ...m, issue, description: `${description}Mais.` }).wrote, ['partes/descricao.json'])
      assert.deepEqual(apply(parts, m, { ...m, issue, description: `${withoutVision(description)}Mais.` }).wrote, ['partes/visao.json', 'partes/descricao.json'])
    }
    const bare = opened({ ...planned('a'), description: '## Hoje\n' })
    assert.deepEqual(apply(bare.parts, bare.m, { ...bare.m, description: writeVision('## Hoje\n', { phrase: 'Nova.' }) }).wrote, ['partes/visao.json'])
  })

  test('pieces changed apart meet with a line between them, and the next act writes what is read', () => {
    const { parts, m } = opened({ ...planned('a'), description: '## Visão\n\nfim sem linha' })
    edit(parts, 'partes/descricao.json', (p) => { p.after = '## Depois\n' })
    const met = reread(parts)
    assert.equal(met.description, '## Visão\n\nfim sem linha\n## Depois\n')
    assert.equal(diff(met, met, HERE).write.size, 0)
    apply(parts, met, { ...met, description: `${met.description}x` })
    assert.equal(m.description, '## Visão\n\nfim sem linha')
  })
})

// ---- what an act writes ----------------------------------------------------------------------

describe('diff', () => {
  const OUTLINE = 'A\n  b\n  c\n  d\nE\n  f\nG'
  test('nothing changed, nothing written', () => {
    for (const whole of [...SAMPLES(), planned(OUTLINE)]) {
      const { m } = opened(whole)
      const same = diff(m, structuredClone({ issue: m.issue, description: m.description, doc: m.doc }), HERE)
      assert.deepEqual([[...same.write], same.removed, same.local], [[], [], m.local])
    }
  })

  test('one field of one item is one part, and only that field in it', () => {
    const { parts, m } = opened(planned(OUTLINE))
    const r = apply(parts, m, withDoc(m, applyItem(m.doc, { ids: ['p2'], state: 'doing' }, stamp(5))))
    assert.deepEqual(r.wrote, ['partes/p2.json'])
    assert.deepEqual(json(r.parts, 'partes/p2.json'), { ...json(parts, 'partes/p2.json'), state: 'doing', updated: stamp(5).at })
    assert.deepEqual(r.now.problems, [])
  })

  test('moving a step writes only it, wherever it goes', () => {
    // p1 A, p2 b, p3 c, p4 d, p5 E, p6 f, p7 G
    const moves: [string[], Raw, string][] = [
      [['p4'], { before: 'p2' }, 'p1 .p4 .p2 .p3 p5 .p6 p7'],
      [['p2'], { after: 'p4' }, 'p1 .p3 .p4 .p2 p5 .p6 p7'],
      [['p3'], { before: 'p2' }, 'p1 .p3 .p2 .p4 p5 .p6 p7'],
      [['p1'], { after: 'p7' }, 'p5 .p6 p7 p1 .p2 .p3 .p4'],
      [['p7'], { under: '', before: 'p1' }, 'p7 p1 .p2 .p3 .p4 p5 .p6'],
      [['p3'], { under: 'p5' }, 'p1 .p2 .p4 p5 .p6 .p3 p7'],
      [['p5'], { under: 'p1', before: 'p2' }, 'p1 .p5 ..p6 .p2 .p3 .p4 p7'],
      [['p4', 'p2'], { under: '' }, 'p1 .p3 p5 .p6 p7 p4 p2'],
    ]
    for (const [ids, move, plan] of moves) {
      const { parts, m } = opened(planned(OUTLINE))
      const r = apply(parts, m, withDoc(m, applyItem(m.doc, { ids, move }, stamp(5))))
      assert.deepEqual([shape(r.now), r.wrote.sort()], [plan, ids.map((id) => `partes/${id}.json`).sort()])
      assert.ok(ids.every((id) => (json(r.parts, `partes/${id}.json`).order as string).endsWith(HERE.mark)))
    }
  })

  test('inserting steps writes only them, parents first', () => {
    const { parts, m } = opened(planned(OUTLINE))
    const one = apply(parts, m, withDoc(m, applyItem(m.doc, { add: { section: 'plan', text: 'x', before: 'p3' } }, stamp(5))))
    assert.deepEqual([one.wrote, shape(one.now)], [['partes/p8.json'], 'p1 .p2 .p8 .p3 .p4 p5 .p6 p7'])
    const many = apply(one.parts, one.now, withDoc(one.now, applyOutline(one.now.doc, { outline: 'X\n  y\n    z\n  w', under: 'p5' }, stamp(6))))
    assert.deepEqual([many.wrote, shape(many.now)], [['p9', 'p10', 'p11', 'p12'].map((p) => `partes/${p}.json`), 'p1 .p2 .p8 .p3 .p4 p5 .p6 .p9 ..p10 ...p11 ..p12 p7'])
  })

  test('hundreds of steps put at one spot keep the order, one write each', () => {
    let { parts, m } = opened(planned('a\nb'))
    for (let i = 0; i < 300; i++) {
      const r = apply(parts, m, withDoc(m, applyItem(m.doc, { add: { section: 'plan', text: `n${i}`, before: 'p2' } }, { ...stamp(0), at: new Date(Date.parse(T1) + (i + 61) * 60_000).toISOString() })), i % 2 ? HERE : THERE)
      assert.equal(r.wrote.length, 1);
      ({ parts, now: m } = r)
    }
    assert.deepEqual(m.doc.plan.map((p) => p.text), ['a', ...Array.from({ length: 300 }, (_, i) => `n${i}`), 'b'])
  })

  test('removing marks the parts, from the leaves to the head; the ids are never given again', () => {
    const { parts, m } = opened(planned(OUTLINE))
    const r = apply(parts, m, withDoc(m, applyItem(m.doc, { ids: ['p5', 'p6', 'p7'], remove: true }, stamp(5))))
    assert.deepEqual([r.wrote, r.changes.removed], [['p7', 'p6', 'p5'].map((p) => `partes/${p}.json`), r.wrote])
    const { removed, updated, updatedBy, updatedByName, ...rest } = json(r.parts, 'partes/p7.json')
    const { updated: _a, updatedBy: _b, updatedByName: _c, ...was } = json(parts, 'partes/p7.json')
    assert.deepEqual([removed, updated, updatedBy, updatedByName, rest], [{ at: stamp(5).at, by: 'a1', byName: 'ana' }, stamp(5).at, 'a1', 'ana', was])
    edit(r.parts, 'registro.json', (p) => { p.piso = 1 })
    assert.equal(reread(r.parts).doc.next, 8)
  })

  test('a check and a rule that go leave their ids behind, and the next number is above them', () => {
    const { parts, m } = opened(SAMPLES()[0]!)
    const a = apply(parts, m, withDoc(m, applyItem(m.doc, { ids: ['c11'], remove: true }, stamp(5))))
    assert.deepEqual([a.wrote, json(a.parts, 'partes/d2.json').gone], [['partes/d2.json'], ['c11']])
    const b = apply(a.parts, a.now, withDoc(a.now, setRules(a.now.doc, ['provar', 'nova'], stamp(6), { said: 'mudou' })))
    assert.deepEqual([b.wrote, json(b.parts, 'partes/regras.json').gone], [['partes/regras.json'], ['r13']])
    edit(b.parts, 'partes/regras.json', (p) => { p.gone.push('r99-k3x'); p.rules = p.rules.slice(0, 1) })
    assert.equal(reread(b.parts).doc.next, 100)
  })

  test('each property of the issue writes its own part, with who and when', () => {
    const cases: [Partial<Issue>, string][] = [
      [{ title: 'Outro' }, 'registro.json'], [{ owner: 'b2', ownerName: 'bia' }, 'partes/gente.json'], [{ tags: [] }, 'partes/etiquetas.json'],
      [{ closedNote: 'fim' }, 'partes/estado.json'], [{ channel: 'c2', channelAt: T1 }, 'partes/lugar.json'], [{ number: 90 }, 'partes/numero.json'],
    ]
    for (const [change, path] of cases) {
      const { parts, m } = opened(SAMPLES()[0]!)
      const issue = { ...m.issue, ...change, updated: stamp(5).at, updatedBy: 'b2', updatedByName: 'b2' }
      const r = apply(parts, m, { ...m, issue })
      assert.deepEqual([r.wrote, r.now.issue], [[path], issue])
    }
    const { parts, m } = opened(SAMPLES()[0]!)
    const moved = apply(parts, m, { ...m, issue: { ...m.issue, channel: 'c2' }, names: { c2: 'outra' } })
    assert.deepEqual([moved.now.names, json(moved.parts, 'partes/lugar.json').channelName], [{ c2: 'outra', desk1: 'tether' }, 'outra'])
    assert.equal(json(apply(parts, m, { ...m, issue: { ...m.issue, channel: 'c2' } }).parts, 'partes/lugar.json').channelName, undefined)
  })

  test('an act on the items that starts the issue: the step, then the state, dated by the act', () => {
    const { parts, m } = opened(planned('a'))
    const { doc } = applyItem(m.doc, { ids: ['p1'], state: 'doing' }, stamp(5))
    const r = apply(parts, m, { ...m, doc, issue: { ...m.issue, started: stamp(5).at } })
    assert.deepEqual([r.wrote, json(r.parts, 'partes/estado.json').updated, r.now.issue.started], [['partes/p1.json', 'partes/estado.json'], stamp(5).at, stamp(5).at])
  })

  test('the calls of the clock and where a thing is write no part', () => {
    const { parts, m } = opened(SAMPLES()[0]!)
    const doc = structuredClone(m.doc)
    doc.rev++
    delete doc.stopped
    doc.plan[1]!.hold!.woke!.n = 9
    doc.used[0]!.where = 'D:\\outra'
    const r = apply(parts, m, { ...m, doc })
    assert.deepEqual([r.wrote, r.changes.local.used.u16!.where, r.changes.local.woke.p3!.woke.n, r.changes.local.stopped], [[], 'D:\\outra', 9, undefined])
  })

  test('a block: written before its item, marked when taken out, and written again over the mark', () => {
    const { parts, m } = opened(planned('a'))
    const flag = (doc: ItemsDoc, min: number, on: boolean): ItemsDoc => { const { block: _, ...p } = doc.plan[0]!; return { ...doc, updated: stamp(min).at, plan: [{ ...p, ...(on ? { block: true as const } : {}), updated: stamp(min).at }] } }
    const on = apply(parts, m, { ...m, doc: flag(m.doc, 1, true), blocks: new Map([['p1', '# oi\r\n']]) })
    assert.deepEqual([on.wrote, on.now.blocks.get('p1'), json(on.parts, 'partes/p1.json').block], [['blocos/p1.json', 'partes/p1.json'], '# oi\r\n', undefined])
    const off = apply(on.parts, on.now, { ...on.now, doc: flag(on.now.doc, 2, false) })
    assert.deepEqual([off.changes.removed, json(off.parts, 'blocos/p1.json').text, off.now.blocks.size], [['blocos/p1.json'], '# oi\r\n', 0])
    const again = apply(off.parts, off.now, { ...off.now, doc: flag(off.now.doc, 3, true), blocks: new Map([['p1', 'b']]) })
    assert.deepEqual([again.now.blocks.get('p1'), json(again.parts, 'blocos/p1.json').removed], ['b', undefined])
  })
})

// ---- what arrives from the other machine -----------------------------------------------------

describe('tolerance', () => {
  const OUTLINE = 'A\n  b\n    c\nD'
  test('no registro.json: there is no issue yet', () => {
    const { parts } = opened(planned('a'))
    parts.delete('registro.json')
    assert.equal(mount('i_ab12cd3', parts), undefined)
  })

  test('unknown keys, at every level, are not shown and survive a write of the part', () => {
    const { parts, m } = opened(SAMPLES()[0]!)
    edit(parts, 'partes/p3.json', (p) => { p.cor = 'azul'; p.hold.peso = 3; p.hold.wait.x = [1] })
    edit(parts, 'partes/d2.json', (p) => { p.passlist[1].cor = 'verde' })
    edit(parts, 'partes/estado.json', (p) => { p.pause.humor = 'bom'; p.z = {} })
    edit(parts, 'partes/regras.json', (p) => { p.rules[1].n = 1; p.wf.n = 2 })
    const n = reread(parts, m.local)
    assert.deepEqual([n.problems, n.doc, n.issue], [[], m.doc, m.issue])
    const doc = structuredClone(n.doc)
    doc.plan[1]!.hold!.reason = 'outra'
    doc.deliverables[0]!.passlist[1]!.text = 'fecha bem'
    doc.workflow[1]!.text = 'medir bem'
    const r = apply(parts, n, { ...n, doc, issue: { ...n.issue, closedNote: 'fim' } })
    const [p, d, e, w] = ['partes/p3.json', 'partes/d2.json', 'partes/estado.json', 'partes/regras.json'].map((path) => json(r.parts, path)) as [Raw, Raw, Raw, Raw]
    assert.deepEqual([p.cor, p.hold.peso, p.hold.wait.x, p.hold.reason, d.passlist[1].cor, e.pause.humor, e.z, w.rules[1].n, w.wf.n], ['azul', 3, [1], 'outra', 'verde', 'bom', {}, 1, 2])
  })

  test('a bigger v is told, shown as far as it is understood, and never written over', () => {
    const { parts, m } = opened(SAMPLES()[0]!)
    edit(parts, 'partes/q1.json', (p) => { p.v = 2; p.tom = 'x' })
    edit(parts, 'partes/y8.json', (p) => { p.v = 3; p.done = 'talvez' })
    edit(parts, 'partes/gente.json', (p) => { p.v = 2; p.owner = { id: 'a1' } })
    const n = reread(parts, m.local)
    assert.deepEqual(n.problems.map((p) => [p.path, p.kind]), [['partes/gente.json', 'newer'], ['partes/q1.json', 'newer'], ['partes/y8.json', 'newer']])
    assert.match(n.problems[0]!.why, /tether mais novo.*atualize este/)
    assert.deepEqual([n.doc.questions, n.doc.yours, n.issue.owner, n.issue.toName], [m.doc.questions, [], undefined, 'Guga'])
    const doc = structuredClone(n.doc)
    doc.questions[0]!.text = 'outra'
    assert.throws(() => diff(n, { ...n, doc }, HERE), refused('partes/q1.json'))
    assert.throws(() => diff(n, { ...n, issue: { ...n.issue, owner: 'b2' } }, HERE), refused('partes/gente.json'))
    assert.deepEqual(apply(parts, n, { ...n, issue: { ...n.issue, tags: [] } }).wrote, ['partes/etiquetas.json'])
  })

  test('a part that cannot be read is told by name and hides nothing else', () => {
    const whole = SAMPLES()[0]!
    const { parts: good, local } = partsOf(whole)
    for (const path of good.keys()) {
      for (const text of ['', '<<<<<<< a\n{', 'null', '[]', '{}', '{"v":1}', good.get(path)!.replace(/"v": 1/, '"v": "1"')]) {
        const parts = new Map(good).set(path, text)
        const n = reread(parts, local)
        const quiet = text === '{"v":1}' && ['partes/estado.json', 'partes/lugar.json', 'partes/visao.json', 'partes/descricao.json', 'partes/regras.json'].includes(path)
        assert.deepEqual(n.problems.map((p) => p.path), quiet ? [] : [path], text)
        const lost = path.startsWith('partes/') && /\d/.test(path) ? 1 : 0
        const count = (d: ItemsDoc): number => d.questions.length + d.plan.length + d.yours.length + d.deliverables.length + d.dev.length + d.used.length
        assert.equal(count(n.doc), count(whole.doc) - lost, path)
        assert.equal(n.issue.id, 'i_ab12cd3')
        // Its number is not given again either.
        assert.ok(n.doc.next >= (path === 'registro.json' ? 21 : 60))
        if (!quiet) assert.throws(() => { for (const change of everyChange(n)) diff(n, change, HERE) }, refused(path), `${path} ${text}`)
      }
    }
  })
  /** The same issue with each of its parts changed, one at a time. */
  function everyChange(n: MountedIssue): WholeIssue[] {
    const issue = (change: Partial<Issue>): WholeIssue => ({ ...n, issue: { ...n.issue, ...change } })
    const bare = structuredClone(n.doc)
    for (const list of [bare.questions, bare.plan, bare.yours, bare.deliverables, bare.workflow, bare.dev, bare.used]) for (const i of list) delete i.block
    const again = (id: string): PlanItem => ({ id, text: 'x', at: T0, by: 'a1', byName: 'ana', updated: T0, state: 'planned' })
    return [
      issue({ title: 'z' }), issue({ number: 5 }), issue({ closedNote: 'z' }), issue({ to: 'z' }), issue({ desk: 'z' }), issue({ tags: ['z'] }), { ...n, description: '## Visão\nz\n' }, { ...n, description: 'z' }, { ...n, doc: { ...n.doc, workflow: [{ id: 'r70', text: 'x', at: T0, by: 'a1', byName: 'ana', updated: T0 }] } },
      { ...n, doc: bare }, ...['q1', 'q12', 'p9', 'p3', 'p20', 'p4', 'p5', 'p6', 'p7', 'y8', 'd2', 'dev15', 'u16', 'u17'].filter((id) => n.problems.some((p) => p.path === `partes/${id}.json`)).map((id): WholeIssue => ({ ...n, doc: { ...n.doc, plan: [...n.doc.plan, again(id)] } })),
    ]
  }

  test('a part named after another id is told and not shown', () => {
    const { parts } = opened(planned('a\nb'))
    parts.set('partes/p9.json', parts.get('partes/p1.json')!)
    const n = reread(parts)
    assert.deepEqual([n.problems.map((p) => p.path), shape(n), n.doc.next], [['partes/p9.json'], 'p1 p2', 10])
  })

  test('files that are not parts are left alone', () => {
    const { parts, m } = opened(planned('a'))
    for (const path of ['atividade/x.jsonl', 'anexos/a.pdf', 'partes/f-1234.json', 'blocos/f-1234.json', 'partes/nova.json']) parts.set(path, path.endsWith('json') ? `{"v":1,"updated":"${T0}","text":"x"}` : 'x')
    const n = reread(parts)
    assert.deepEqual([n.problems, n.doc.plan, n.blocks.size, n.doc.next], [[], m.doc.plan, 0, m.doc.next])
  })

  test('a step whose parent was removed or is not here goes to the first level, and only an act on it writes it', () => {
    for (const lose of [(p: Map<string, string>) => edit(p, 'partes/p1.json', (x) => { x.removed = { at: T1, by: 'user', byName: 'Guga' } }), (p: Map<string, string>) => { p.delete('partes/p1.json') }]) {
      const { parts } = opened(planned(OUTLINE))
      lose(parts)
      const n = reread(parts)
      // p1 A, p2 b, p3 c, p4 D: the key of p2 is that of the first in its old list, before D.
      assert.deepEqual([shape(n), n.problems], ['p2 .p3 p4', []])
      ItemsDoc.parse(n.doc)
      assert.equal(diff(n, n, HERE).write.size, 0)
      const other = apply(parts, n, withDoc(n, applyItem(n.doc, { ids: ['p4'], state: 'doing' }, stamp(5))))
      assert.deepEqual(other.wrote, ['partes/p4.json'])
      const moved = apply(parts, n, withDoc(n, applyItem(n.doc, { ids: ['p2'], move: { under: 'p4' } }, stamp(5))))
      assert.deepEqual([moved.wrote, shape(moved.now)], [['partes/p2.json'], 'p4 .p2 ..p3'])
    }
  })

  test('a circle is cut at its smallest id, the same on both machines, and an act leaves the plan as it was shown', () => {
    const { parts } = opened(planned('a\nb\nc\n  d\n    e'))
    // p3 under p5, which is under p4, which is under p3; p10 hangs from it, and p2 is its own parent.
    edit(parts, 'partes/p3.json', (p) => { p.parent = 'p5' })
    edit(parts, 'partes/p2.json', (p) => { p.parent = 'p2' })
    parts.set('partes/p10.json', JSON.stringify({ ...json(parts, 'partes/p5.json'), id: 'p10', parent: 'p4' }))
    const n = reread(parts)
    assert.deepEqual([shape(n), shape(reread(new Map([...parts].reverse())))], ['p1 p2 p3 .p4 ..p5 ..p10', shape(n)])
    ItemsDoc.parse(n.doc)
    assert.equal(diff(n, n, HERE).write.size, 0)
    // Taking p5 out of the circle would let p3 follow it: what the parts say of p3 is put right in the same act.
    const r = apply(parts, n, withDoc(n, applyItem(n.doc, { ids: ['p5'], move: { under: '' } }, stamp(5))))
    assert.deepEqual([shape(r.now), r.wrote.sort()], ['p1 p2 p3 .p4 ..p10 p5', ['partes/p3.json', 'partes/p5.json']])
  })

  test('the smallest id is by number, not by text', () => {
    const { parts } = opened(planned(Array.from({ length: 10 }, (_, i) => `s${i}`).join('\n')))
    edit(parts, 'partes/p9.json', (p) => { p.parent = 'p10' })
    edit(parts, 'partes/p10.json', (p) => { p.parent = 'p9' })
    assert.ok(shape(reread(parts)).endsWith('p9 .p10'))
  })

  test('deeper than an act allows is shown as it is', () => {
    const { parts } = opened(planned('a\n  b\n    c\n      d\ne\n  f\n    g\n      h'))
    edit(parts, 'partes/p5.json', (p) => { p.parent = 'p4' })
    assert.equal(shape(reread(parts)), 'p1 .p2 ..p3 ...p4 ....p5 .....p6 ......p7 .......p8')
  })

  test('the same key on two steps reads by id, and one put between them gives a new key to the next', () => {
    const { parts } = opened(planned('a\nb\nc'))
    edit(parts, 'partes/p2.json', (p) => { p.order = json(parts, 'partes/p1.json').order as string })
    const n = reread(parts)
    assert.equal(shape(n), 'p1 p2 p3')
    const r = apply(parts, n, withDoc(n, applyItem(n.doc, { add: { section: 'plan', text: 'x', after: 'p1' } }, stamp(5))))
    assert.deepEqual([shape(r.now), r.wrote.sort()], ['p1 p4 p2 p3', ['partes/p2.json', 'partes/p4.json']])
  })

  test('a step without a key reads at the end and gets one when something has to go after it', () => {
    const { parts } = opened(planned('a\nb\nc'))
    edit(parts, 'partes/p1.json', (p) => { delete p.order })
    edit(parts, 'partes/p2.json', (p) => { p.order = 'Á 5' })
    const n = reread(parts)
    assert.equal(shape(n), 'p3 p1 p2')
    assert.deepEqual(n.doc.plan.length, 3)
    assert.equal(diff(n, n, HERE).write.size, 0)
    const r = apply(parts, n, withDoc(n, applyItem(n.doc, { add: { section: 'plan', text: 'x' } }, stamp(5))))
    assert.equal(shape(r.now), 'p3 p1 p2 p4')
  })

  test('two machines insert at the same place: both steps stay, in the same order on both', () => {
    const { parts, m } = opened(planned('a\nb'))
    const add = (text: string): WholeIssue => withDoc(m, applyItem(m.doc, { add: { section: 'plan', text, after: 'p1' } }, stamp(5)))
    const [a, b] = [diff(m, add('de A'), HERE).write, diff(m, add('de B'), THERE).write]
    // The same id on the two is the next step's; here one takes another.
    const fromB = b.get('partes/p3.json')!.replace('"id": "p3"', '"id": "p4"')
    const [x, y] = [new Map([...parts, ...a, ['partes/p4.json', fromB]]), new Map([['partes/p4.json', fromB], ...a, ...parts])] as [Map<string, string>, Map<string, string>]
    assert.equal(shape(reread(x)), shape(reread(y)))
    assert.deepEqual(reread(x).doc.plan.map((p) => p.id).sort(), ['p1', 'p2', 'p3', 'p4'])
    assert.deepEqual([reread(x).doc.plan[0]!.id, reread(x).doc.plan.at(-1)!.id], ['p1', 'p2'])
  })

  test('what another machine uses stays out of the list, whole in its part, and an act here does not touch it', () => {
    const { parts, m } = opened(SAMPLES()[0]!)
    const { u16: _, ...used } = m.local.used
    const n = reread(parts, { ...m.local, used })
    assert.deepEqual([n.doc.used.map((u) => u.id), n.elsewhere.map((u) => u.id)], [['u17'], ['u16']])
    const r = apply(parts, n, withDoc(n, askQuestion(n.doc, { question: 'e?' }, stamp(5))))
    assert.deepEqual([r.wrote, r.now.doc.questions.at(-1)!.id], [['partes/q60.json'], 'q60'])
    // Marked by the other machine: the address known here is not forgotten.
    edit(parts, 'partes/u17.json', (p) => { p.removed = { at: T1, by: 'user', byName: 'Guga' } })
    const gone = reread(parts, m.local)
    assert.deepEqual([gone.doc.used.map((u) => u.id), diff(gone, gone, HERE).local.used], [['u16'], m.local.used])
  })
})
