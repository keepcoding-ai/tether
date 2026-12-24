// The words on the board's screen come from the issues' table (extensions/issues/words.ts), never from the model's English keys.
// Pure, over what each part of the board SAYS: the filter line, the moment editor, the panel's numbers and lines, a row's moment,
// a card's task; plus a read of the renderer's sources for a bare stage, rest or token appended as text.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { ContextMenuItem } from '../../app/renderer/ext-api.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { PAUSE_MANY, PAUSE_NAME, STAGE_MANY, STAGE_NAME } from '../../extensions/issues/words.ts'
import { RESTS, STAGES, lineOf, type Filter } from '../../extensions/boards/filter-rules.ts'
import { TOKENS, tokenName } from '../../extensions/boards/view-rules.ts'
import { cardView } from '../../extensions/boards/renderer/card.ts'
import { editorRows, type EditorCtx } from '../../extensions/boards/renderer/filter-edit.ts'
import { numbersOf } from '../../extensions/boards/renderer/panel-view.ts'
import { panelOf } from '../../extensions/boards/view-rules.ts'
import { englishIn } from './ext.issues-words.test.ts'

const NOW = new Date(2026, 11, 12, 15).getTime()
const base: Summary = {
  id: 'i_aaaaaaa', number: 1, title: 'Lentidão', stage: 'doing', owner: 's_a', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana', tags: [],
  created: '2026-12-01T10:00:00.000Z', updated: new Date(2026, 11, 12, 9, 5).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 },
}
const noEnglish = (texts: readonly string[]): void => {
  const leaks = texts.flatMap((t) => englishIn(t).map((w) => `${w} in “${t}”`))
  assert.deepEqual(leaks, [])
}

describe('the board says the issue\'s words', () => {
  test('the filter line says each moment and rest from the table, in the plural', () => {
    const names = (s: string): string => s
    const filters: Filter[] = [
      { mom: [...STAGES] }, { mom: ['planning', 'doing', 'presenting'] }, { mom: ['doing'] }, { mom: ['doing', 'closed'] }, { mom: ['planning', 'doing', 'closed'] },
      { mom: ['suspended'] }, { mom: ['hibernated'] }, { mom: ['planning', 'doing', 'presenting', 'hibernated'] }, { mom: ['closed', 'suspended'] },
      { tags: { how: 'any', v: ['x'] } }, { tags: { how: 'none', v: ['x', 'y'] } },
    ]
    noEnglish(filters.map((f) => lineOf(f, names)))
    assert.equal(lineOf({ mom: ['doing'] }, names), `em ${STAGE_MANY.doing}`)
    assert.equal(lineOf({ mom: ['suspended', 'hibernated'] }, names), `em ${PAUSE_MANY.suspended} ou ${PAUSE_MANY.hibernated}`)
  })

  test('the moment editor labels its switches with the table', () => {
    const c: EditorCtx = {
      filter: () => ({}), commit: () => {}, agents: () => [], tags: () => [], dirs: () => [], desks: () => [], pinned: () => undefined, pin: () => {}, askText: () => {},
    }
    const labels = editorRows('mom', c).filter((r): r is ContextMenuItem => typeof r === 'object' && 'id' in r).map((r) => r.label)
    for (const s of STAGES) assert.ok(labels.includes(STAGE_MANY[s]), `stage ${s}`)
    for (const r of RESTS) assert.ok(labels.includes(PAUSE_MANY[r]), `rest ${r}`)
    noEnglish(labels)
  })

  test('the panel\'s numbers and a row\'s moment', () => {
    const p = panelOf([{ ...base, counts: { ...base.counts, blocked: 1 } }, { ...base, id: 'i_bbbbbbb', rest: 'suspended' }], STAGES, NOW)
    const labels = numbersOf(p, STAGES, {}).map((n) => n.label)
    noEnglish(labels)
    assert.ok(labels.includes(STAGE_MANY.planning) && labels.includes(STAGE_MANY.impeded) && labels.includes(PAUSE_NAME.suspended))
    assert.ok(labels.includes('com passo impedido'))
    for (const t of TOKENS) assert.ok(tokenName(t) === (t === 'suspended' || t === 'hibernated' ? PAUSE_NAME[t] : STAGE_NAME[t]), t)
    noEnglish(TOKENS.map(tokenName))
  })

  test('a panel number of one says its word in the singular', () => {
    const impeded: Summary = { ...base, stage: 'impeded' }
    const words = (items: Summary[]): string[] => numbersOf(panelOf(items, STAGES, NOW), STAGES, {}).filter((n) => n.key === 'impeded' || n.key === 'sus').map((n) => `${n.n} ${n.label}`)
    const rest: Summary = { ...base, id: 'i_ccccccc', rest: 'suspended' }
    assert.deepEqual(words([impeded, rest]), [`1 ${PAUSE_NAME.suspended}`, `1 ${STAGE_NAME.impeded}`])
    assert.deepEqual(words([impeded, { ...impeded, id: 'i_bbbbbbb' }, rest, { ...rest, id: 'i_ddddddd' }]), [`2 ${PAUSE_MANY.suspended}`, `2 ${STAGE_MANY.impeded}`])
  })

  test('a card with blocked steps says it in Portuguese', () => {
    const v = cardView({ ...base, counts: { ...base.counts, blocked: 2 } }, NOW)
    assert.equal(v.now?.text, '2 impedidos')
  })

  test('no renderer file appends a bare stage, rest or token as text', () => {
    const dir = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'extensions', 'boards', 'renderer')
    const bad = /el\('span', '[^']*', (stage|s|r|c\.stage|v\.token)\)|append\([^)]*`\)?, (stage|v\.token), count\)/
    const hits = readdirSync(dir).filter((f) => f.endsWith('.ts')).flatMap((f) => readFileSync(join(dir, f), 'utf8').split(/\r?\n/).map((l, i) => (bad.test(l) ? `${f}:${i + 1}` : '')).filter(Boolean))
    assert.deepEqual(hits, [])
  })
})
