// The Activity's pure rules (extensions/efforts/renderer/activity-rules.ts): the words of each kind of change, the person as
// "você", the filters, the merge of pages and events by line number, and the cursor of "Carregar mais".
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  activityRows, activityTotal, changeWords, mergeActivity, noteText, olderCursor, whenText, type ActivityItem,
} from '../../extensions/efforts/renderer/activity-rules.ts'

let n = 0
const item = (extra: Partial<ActivityItem>): ActivityItem => ({ n: ++n, at: '2026-11-28T10:00:00.000Z', by: 'a1', byName: 'bia', kind: 'change', ...extra })
const words = (extra: Partial<ActivityItem>, labels: Record<string, string> = {}): string | undefined =>
  changeWords(item(extra), { labelName: id => labels[id] })

describe('activity rules', () => {
  test('the words of each change', () => {
    assert.equal(words({ field: 'status', from: 'queued', to: 'doing' }), 'moveu para Andando')
    assert.equal(words({ field: 'status', to: 'review' }), 'moveu para Para conferir')
    assert.equal(words({ field: 'created', to: 'Reforma' }), 'criou a frente “Reforma”')
    assert.equal(words({ field: 'title', from: 'A', to: 'B' }), 'renomeou a frente: A → B')
    assert.equal(words({ field: 'now', to: 'lendo' }), 'escreveu o Agora: lendo')
    assert.equal(words({ field: 'next', from: 'x', to: 'y' }), 'mudou o Próximo: x → y')
    assert.equal(words({ field: 'link', from: 'x' }), 'limpou a Issue')
    assert.equal(words({ field: 'body' }), 'mudou o corpo')
    assert.equal(words({ field: 'checklist', from: 's1: queued', to: 's1: done', text: 'marcou o passo "Pintar" como feito' }), 'marcou o passo "Pintar" como feito')
    assert.equal(words({ field: 'attachments', to: 'print.png' }), 'adicionou o anexo print.png')
    assert.equal(words({ field: 'attachments', from: 'a.txt', to: 'b.txt' }), 'renomeou o anexo a.txt → b.txt')
    assert.equal(words({ field: 'attachments', from: 'a.txt' }), 'tirou o anexo a.txt')
    assert.equal(words({ field: 'decision', to: 'd1: Qual cor?' }), 'abriu a decisão d1: Qual cor?')
    assert.equal(words({ field: 'decision', from: 'd1: Qual cor?', to: 'd1: azul' }), 'respondeu a decisão d1: azul')
    const whole = 'Nenhuma das duas, penso diferente: um cinza grafite com acabamento fosco e detalhes em madeira clara'
    assert.equal(words({ field: 'decision', from: 'd1: Qual cor?', to: `d1: ${whole}` }), `respondeu a decisão d1: ${whole}`)
    assert.equal(words({ field: 'decision-edit', from: 'd1: Qual cor?\n• azul', to: 'd1: Qual cor mesmo?\n• azul\n• verde' }), 'editou a decisão d1: Qual cor mesmo? (2 opções)')
    assert.equal(words({ field: 'decision-edit', from: 'd1: Qual cor?', to: 'd1: Qual?' }), 'editou a decisão d1: Qual?')
    assert.equal(words({ field: 'channel', to: 'c_1' }), 'ligou o canal')
    assert.equal(words({ field: 'desk', to: 'd2' }), 'trocou a mesa')
    assert.equal(words({ field: 'desk', from: 'd2' }), 'tirou a frente da mesa')
  })

  test('the code: the repository came, went or was swapped, in Portuguese', () => {
    assert.equal(words({ field: 'code', to: 'tether · agent/x → develop · PR #4' }), 'ligou o repositório tether · agent/x → develop · PR #4')
    assert.equal(words({ field: 'code', from: 'tether · agent/x' }), 'tirou o repositório tether · agent/x')
    assert.equal(words({ field: 'code', from: 'tether · agent/x', to: 'atrium · main' }), 'trocou o código de tether · agent/x para atrium · main')
  })

  test('no field falls back to its English name', () => {
    assert.equal(words({ field: 'mystery' }), 'mudou mystery')
    for (const field of ['desk', 'link', 'next', 'now', 'code', 'channel', 'request', 'requestFrom', 'labels', 'attachments', 'decision', 'title', 'status', 'body', 'created']) {
      assert.doesNotMatch(words({ field, to: 'x', from: 'y' }) ?? '', /^mudou (desk|link|next|now|code|channel|request|requestFrom|labels|attachments|decision|title|status|body|created)$/, field)
    }
  })

  test('labels say which came and which went, by name', () => {
    const names = { l1: 'urgente', l2: 'casa', l3: 'obra' }
    assert.equal(words({ field: 'labels', to: 'l1' }, names), 'pôs a etiqueta urgente')
    assert.equal(words({ field: 'labels', from: 'l1,l2', to: 'l2' }, names), 'tirou a etiqueta urgente')
    assert.equal(words({ field: 'labels', from: 'l1', to: 'l2,l3' }, names), 'pôs as etiquetas casa, obra e tirou a etiqueta urgente')
    assert.equal(words({ field: 'labels', from: 'l9', to: 'l9' }, names), 'mexeu nas etiquetas')
  })

  test('long texts are cut, a note keeps its words', () => {
    const long = 'x'.repeat(200)
    assert.ok(words({ field: 'now', to: long })!.length < 90)
    assert.equal(words({ kind: 'note', text: 'cuidado com a rede' }), 'cuidado com a rede')
  })

  test('the owner: the id entry is silent and the name entry says "trocou o dono"; alone, the name only follows the tab', () => {
    const at = '2026-11-28T11:00:00.000Z'
    const rows = activityRows([
      item({ field: 'owner', from: 's1', to: 's2', at, by: 'user', byName: 'Guga' }),
      item({ field: 'ownerName', from: 'x', to: 'y', at, by: 'user', byName: 'Guga' }),
    ], 'all')
    assert.deepEqual(rows.map(r => `${r.who} ${r.text}`), ['você trocou o dono: x → y'])
    const alone = activityRows([item({ field: 'ownerName', from: 'x', to: 'z', at: '2026-11-28T12:00:00.000Z' })], 'all')
    assert.equal(alone[0]!.text, 'agora o dono se chama z')
  })

  test('the person is "você"; an agent is its name', () => {
    const rows = activityRows([item({ field: 'body', by: 'user', byName: 'Guga' }), item({ field: 'status', to: 'doing' })], 'all')
    assert.deepEqual(rows.map(r => r.who), ['bia', 'você'])
    assert.equal(rows[0]!.initial, 'B')
    assert.equal(rows[1]!.initial, 'V')
  })

  test('newest first, and the filters', () => {
    const list = [item({ field: 'status', to: 'doing' }), item({ kind: 'note', text: 'oi' }), item({ field: 'body' })]
    const all = activityRows(list, 'all')
    assert.deepEqual(all.map(r => r.n), [list[2]!.n, list[1]!.n, list[0]!.n])
    assert.deepEqual(activityRows(list, 'notes').map(r => r.kind), ['note'])
    assert.deepEqual(activityRows(list, 'changes').map(r => r.kind), ['change', 'change'])
  })

  test('events and pages join by line number, and the cursor is the oldest held', () => {
    const a = [{ ...item({ field: 'body' }), n: 5 }, { ...item({ field: 'body' }), n: 4 }]
    const merged = mergeActivity(a, [{ ...item({ field: 'body' }), n: 6 }, { ...item({ field: 'body' }), n: 5 }])
    assert.deepEqual(merged.map(i => i.n), [6, 5, 4])
    assert.equal(olderCursor(merged), 4)
    assert.equal(activityTotal(merged), 6)
    assert.equal(olderCursor([{ ...item({}), n: 1 }]), undefined)
    assert.equal(olderCursor([]), undefined)
  })

  test('the hour, and the note while empty', () => {
    const now = new Date('2026-11-28T18:00:00')
    assert.match(whenText('2026-11-28T10:05:00', now), /^10:05$/)
    assert.match(whenText('2026-11-27T10:05:00', now), /^27\/11 10:05$/)
    assert.equal(whenText('lixo', now), '')
    assert.equal(noteText('   '), undefined)
    assert.equal(noteText('  oi  '), 'oi')
  })
})
