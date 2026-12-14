// What changed in a vision since its owner last saw it (renderer/vision-change-rules.ts): topic by topic, by their ids.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { didLine, visionDiff } from '../../extensions/issues/renderer/vision-change-rules.ts'
import { readVision } from '../../extensions/issues/vision-rules.ts'

const BEFORE = '## Visão\n\nAnotar.\n\n- v1: um\n- v2: dois\n- v3: três\n\nresto\n'
const diff = (now: string, before = BEFORE) => { const d = visionDiff(before, readVision(now)); return { ...d, topics: Object.fromEntries(d.topics) } }

describe('visionDiff', () => {
  test('the same vision, however it is written, has no difference', () => {
    assert.deepEqual(diff(BEFORE.replace(/\n/g, '\r\n').replace('resto', '\r\nresto')), { topics: {}, gone: [], told: [] })
  })
  test('the phrase: the one before; none before is told, none now still gives the one before', () => {
    assert.equal(diff(BEFORE.replace('Anotar.', 'Anotar já.')).phrase, 'Anotar.')
    assert.equal(diff(BEFORE.replace('Anotar.\n\n', '')).phrase, 'Anotar.')
    const fresh = diff(BEFORE, BEFORE.replace('Anotar.\n\n', ''))
    assert.deepEqual([fresh.phrase, fresh.told], [undefined, ['A frase é nova.']])
  })
  test('topics by id: another text, a new one, one that left; the ones that stay say nothing', () => {
    const d = diff(BEFORE.replace('dois', 'dois e meio').replace('- v3: três', '- v4: três'))
    assert.deepEqual(d.topics, { v2: { was: 'dois' }, v4: { isNew: true } })
    assert.deepEqual(d.gone, [{ id: 'v3', text: 'três' }])
    assert.deepEqual(d.told, [], 'a topic that comes or goes is no change of order')
  })
  test('only the order, or the rest of the text: one line each', () => {
    const swapped = diff('## Visão\n\nAnotar.\n\n- v2: dois\n- v1: um\n- v3: três\n\nresto\n')
    assert.deepEqual([swapped.topics, swapped.gone, swapped.told], [{}, [], ['A ordem dos tópicos mudou.']])
    assert.deepEqual(diff(BEFORE.replace('resto', 'outro')).told, ['O resto do texto mudou.'])
    assert.deepEqual(diff(BEFORE.replace('\nresto\n', '')).told, ['O resto do texto saiu.'])
    assert.deepEqual(diff(BEFORE, BEFORE.replace('\nresto\n', '')).told, ['O resto do texto é novo.'])
  })
  test('the vision taken away: everything left', () => {
    const d = visionDiff(BEFORE, undefined)
    assert.deepEqual([d.phrase, d.topics.size, d.gone.map((t) => t.id), d.told], ['Anotar.', 0, ['v1', 'v2', 'v3'], ['O resto do texto saiu.']])
  })
})

test('what was done, after the name', () => {
  assert.equal(didLine(readVision(BEFORE)), 'mudou a visão')
  assert.equal(didLine(undefined), 'tirou a visão')
  assert.equal(didLine(readVision('## Visão\n')), 'tirou a visão')
})
