// Every issue, list of items and description the tests of the issues' rules make also goes through the parts and comes back the
// same. Those tests run here once more, with the rules telling this file what they were given and what they gave.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import type { Issue, ItemsDoc } from '../../extensions/issues/schema.ts'

const seen = { acts: new Set<string>(), docs: new Set<string>(), issues: new Set<string>(), texts: new Set<string>() }
Object.assign(globalThis, { issuesPartsSee: (what: keyof typeof seen, value: unknown): void => { seen[what].add(JSON.stringify(value)) } })

/** Where each kind passes by: every act on the items ends in `commit`, every summary reads an issue, every reading of a vision scans its text. */
const WATCH: [file: string, before: RegExp, tell: string][] = [
  ['plan-rules.ts', /^  return \{ doc: d\.doc, changed/m, "issuesPartsSee('acts', [d.before, d.doc]);"],
  ['rules.ts', /^  const fromDoc = doc\.updated/m, "issuesPartsSee('issues', issue); issuesPartsSee('docs', doc);"],
  ['vision-rules.ts', /^  const lines = splitLines\(text\)$/m, "issuesPartsSee('texts', text);"],
]
const hooked = new Set<string>()
const hooks = registerHooks({
  load(url, context, next) {
    const loaded = next(url, context)
    const at = WATCH.find(([file]) => url.endsWith(`/extensions/issues/${file}`))
    if (!at) return loaded
    const source = (typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source as Uint8Array).toString('utf8')).replaceAll('\r\n', '\n')
    const told = source.replace(at[1], (found) => `${at[2]}${found}`)
    if (told !== source) hooked.add(at[0])
    return { ...loaded, source: told }
  },
})
after(() => hooks.deregister())

for (const name of ['schema', 'rules', 'plan-rules', 'item-rules', 'outline-rules', 'used-rules', 'used-end-rules', 'wf-rules', 'hold', 'hold-watch', 'impeded-rows', 'vision-rules', 'vision-change-rules']) await import(`./ext.issues-${name}.test.ts`)
const { assertRoundTrip, HERE, partsOf, reread, SAMPLES } = await import('./issues-parts-fixture.ts')
const { ItemsDoc: Doc, Issue: Whole } = await import('../../extensions/issues/schema.ts')
const { diff } = await import('../../extensions/issues/parts-rules.ts')
const { visionPieces } = await import('../../extensions/issues/vision-rules.ts')

/** A clock put back leaves a document older than one of its items; from the parts, the newest one dates it. That is all that may differ. */
function datedByItsNewest(doc: ItemsDoc): ItemsDoc {
  let out = doc
  for (const i of [...doc.questions, ...doc.plan, ...doc.dev, ...doc.yours, ...doc.deliverables, ...doc.used]) if (i.updated > out.updated) out = { ...doc, updated: i.updated, updatedBy: i.updatedBy ?? i.by, updatedByName: i.updatedByName ?? i.byName }
  return out
}

// Registered last, so it runs when the others have said all they had.
test('everything those tests made comes back the same from its parts', () => {
  assert.deepEqual([...hooked].sort(), WATCH.map(([file]) => file).sort(), 'the rules changed: point WATCH at where a document passes now')
  const [, bare] = SAMPLES()
  // What a test broke on purpose, or left half made, is not an issue of today.
  const acts = [...seen.acts].map((t) => JSON.parse(t) as [ItemsDoc, ItemsDoc]).filter((a) => a.every((d) => Doc.safeParse(d).success))
  const docs = [...acts.flat(), ...[...seen.docs].map((t) => JSON.parse(t) as ItemsDoc).filter((d) => Doc.safeParse(d).success)]
  const issues = [...seen.issues].map((t) => JSON.parse(t) as Issue).filter((i) => Whole.safeParse(i).success)
  const texts = [...seen.texts].map((t) => JSON.parse(t) as string)
  assert.ok(acts.length > 200 && docs.length > 500 && issues.length > 10 && texts.length > 100, `only ${acts.length} acts, ${docs.length} documents, ${issues.length} issues and ${texts.length} descriptions seen`)
  for (const doc of docs) assertRoundTrip({ ...bare!, doc: datedByItsNewest(doc) })
  // Each of their acts, written as parts over the parts of what was there, reads back as the act left it. Those tests stop the clock, so who came last is not compared.
  const undated = ({ updated: _a, updatedBy: _b, updatedByName: _c, ...doc }: ItemsDoc): unknown => doc
  for (const [was, now] of acts) {
    const { parts, local } = partsOf({ ...bare!, doc: was })
    const { write, local: left } = diff(reread(parts, local), { ...bare!, doc: now }, HERE)
    const m = reread(new Map([...parts, ...write]), left)
    assert.deepEqual(m.problems, [])
    assert.deepEqual(undated(m.doc), undated(now))
  }
  for (const issue of issues) assertRoundTrip({ ...bare!, issue: { ...issue, id: bare!.issue.id } })
  for (const description of texts) {
    const { before, vision, after: rest } = visionPieces(description)
    assert.equal(before + vision + rest, description)
    assertRoundTrip({ ...bare!, description })
  }
})
