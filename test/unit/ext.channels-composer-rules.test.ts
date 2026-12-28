// The keyboard rules of the speaking box (extensions/channels/renderer/composer-rules.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { placeholderOf, sayWords } from '../../extensions/channels/renderer/composer.ts'
import { completeSlash, escLayer, filterSlash, lastOtherSpeech, parseSlashLine, slashArg, slashTrigger, type SlashId } from '../../extensions/channels/renderer/composer-rules.ts'

const ALL = new Set<SlashId>(['join', 'remove', 'mute', 'unmute', 'close', 'rename', 'poll'])
const L = (seq: number, id: string, role: string, kind = 'message') => ({ seq, kind, from: { seat: id, id, role } })

test('Esc peels one layer: the list, then the edit, then the reply, then the field', () => {
  assert.equal(escLayer({ listOpen: true, replying: true, editing: true }), 'list')
  assert.equal(escLayer({ listOpen: false, replying: true, editing: true }), 'edit')
  assert.equal(escLayer({ listOpen: false, replying: false, editing: true }), 'edit')
  assert.equal(escLayer({ listOpen: true, replying: true }), 'list')
  assert.equal(escLayer({ listOpen: true, replying: false }), 'list')
  assert.equal(escLayer({ listOpen: false, replying: true }), 'reply')
  assert.equal(escLayer({ listOpen: false, replying: false }), 'blur')
  // The delayed send: held speeches come back before the reply is given up (repeated Esc keep bringing them), after the list and an edit.
  assert.equal(escLayer({ listOpen: false, replying: true, pending: true }), 'pending')
  assert.equal(escLayer({ listOpen: false, replying: false, pending: true }), 'pending')
  assert.equal(escLayer({ listOpen: true, replying: false, pending: true }), 'list')
  assert.equal(escLayer({ listOpen: false, replying: false, editing: true, pending: true }), 'edit')
  assert.equal(escLayer({ listOpen: false, replying: false, pending: false }), 'blur')
})

test('Ctrl+Up answers the newest speech of another member, never hers, a notice or the tether', () => {
  const lines = [L(1, 'a1', 'member'), L(2, 'user', 'moderator'), L(3, 'a2', 'owner'), L(4, 'tether', 'system', 'notice'), L(5, 'a2', 'member', 'reaction'), L(6, 'user', 'moderator')]
  assert.equal(lastOtherSpeech(lines)?.seq, 3)
  assert.equal(lastOtherSpeech([L(1, 'user', 'moderator'), L(2, 'tether', 'system')]), undefined)
  assert.equal(lastOtherSpeech([]), undefined)
  assert.equal(lastOtherSpeech([L(9, 'x', 'member', 'poll'), L(4, 'y', 'member')])?.seq, 4)
})

test('the list opens only for the first word of a text that starts with "/"', () => {
  assert.deepEqual(slashTrigger('/', 1), { term: '' })
  assert.deepEqual(slashTrigger('/sil', 4), { term: 'sil' })
  assert.equal(slashTrigger('/silenciar Knot', 15), undefined)
  assert.equal(slashTrigger(' /sil', 5), undefined)
  assert.equal(slashTrigger('oi /sil', 7), undefined)
  assert.equal(slashTrigger('//x', 3), undefined)
  assert.equal(slashTrigger('/sil', 0), undefined)
})

test('the list filters as one types, accent-blind, prefix first; a command the box cannot run is not offered', () => {
  assert.deepEqual(filterSlash('', ALL).map(c => c.name), ['entrar', 'tirar', 'silenciar', 'reativar', 'fechar', 'renomear', 'enquete'])
  assert.deepEqual(filterSlash('en', ALL).map(c => c.name), ['entrar', 'enquete', 'silenciar', 'renomear'])
  assert.deepEqual(filterSlash('ar', ALL).map(c => c.name), ['entrar', 'tirar', 'silenciar', 'reativar', 'fechar', 'renomear'])
  assert.deepEqual(filterSlash('xyz', ALL), [])
  assert.deepEqual(filterSlash('', new Set<SlashId>(['poll'])).map(c => c.id), ['poll'])
})

test('/renomear takes the rest of the line as the new name; only offered when the box can run it', () => {
  assert.deepEqual(parseSlashLine('/renomear obra-nova', ALL), { kind: 'command', id: 'rename', arg: 'obra-nova' })
  assert.deepEqual(parseSlashLine('/Renomear', ALL), { kind: 'command', id: 'rename', arg: '' })
  assert.deepEqual(parseSlashLine('/renomear x', new Set<SlashId>(['join'])), { kind: 'none' })
  assert.deepEqual(filterSlash('renom', ALL).map(c => c.id), ['rename'])
})

test('a line is a command with its argument, a literal "//", or a plain speech', () => {
  assert.deepEqual(parseSlashLine('/silenciar Knot', ALL), { kind: 'command', id: 'mute', arg: 'Knot' })
  assert.deepEqual(parseSlashLine('/Fechar', ALL), { kind: 'command', id: 'close', arg: '' })
  assert.deepEqual(parseSlashLine('/enquete vamos? sim', ALL), { kind: 'command', id: 'poll', arg: 'vamos? sim' })
  assert.deepEqual(parseSlashLine('//enquete', ALL), { kind: 'literal', text: '/enquete' })
  assert.deepEqual(parseSlashLine('/nada disso', ALL), { kind: 'none' })
  assert.deepEqual(parseSlashLine('/usr/bin é um caminho', ALL), { kind: 'none' })
  assert.deepEqual(parseSlashLine('oi /fechar', ALL), { kind: 'none' })
  assert.deepEqual(parseSlashLine('/enquete x', new Set<SlashId>(['join'])), { kind: 'none' })
})

test('Tab completes the name and keeps the rest; the argument is what follows the first word', () => {
  assert.deepEqual(completeSlash('/sil', 'silenciar'), { text: '/silenciar ', caret: 11 })
  assert.deepEqual(completeSlash('/sil Knot', 'silenciar'), { text: '/silenciar Knot', caret: 11 })
  assert.equal(slashArg('/silenciar  Knot '), 'Knot')
  assert.equal(slashArg('/fechar'), '')
})

test('holdOrSend: a held speech never makes the box busy, so the next one is accepted (also with an outside quote)', async () => {
  const { holdOrSend } = await import('../../extensions/channels/renderer/composer-rules.ts')
  const { quotedBody } = await import('../../extensions/channels/renderer/speech-refs.ts')
  const quote = { label: 'issue#1', link: 'tether://issue/1', text: 'x' }
  for (const quoted of [undefined, quote]) {
    let busy = false
    const held: string[] = []
    const sent: string[] = []
    const speak = async (typed: string, hold: boolean): Promise<string> => {
      if (busy) return 'ignored' // the box's own gate: a busy box does nothing on Enter
      const body = quotedBody(typed, quoted)
      return holdOrSend(b => { busy = b }, () => { if (hold) held.push(body); return hold }, async () => { sent.push(body) })
    }
    assert.equal(await speak('um', true), 'held')
    assert.equal(busy, false)
    assert.equal(await speak('dois', true), 'held', 'the second speech is accepted after a held one')
    assert.equal(await speak('tres', false), 'sent')
    assert.equal(busy, false)
    assert.deepEqual([held.length, sent.length], [2, 1])
    if (quoted) assert.ok(held.every(b => b.startsWith(quote!.link)) && sent[0]!.startsWith(quote!.link), 'the quote link leads the body, held or sent')
  }
  // A failed send frees the box and the error reaches the caller.
  let busy = false
  await assert.rejects(holdOrSend(b => { busy = b }, () => false, async () => { throw new Error('daemon off') }), /daemon off/)
  assert.equal(busy, false)
})

test('the box says "o canal" in every room, a broadcast\'s too; only the Direct has words of its own', () => {
  const room = sayWords(undefined)
  const say = { enabled: true, quoting: false, files: false }
  assert.equal(placeholderOf(room, say), 'Escreva para o canal…')
  assert.ok(!placeholderOf(room, say).includes('alvo'))
  assert.equal(placeholderOf(room, { ...say, files: true }), 'Escreva para o canal… (opcional com anexo)')
  assert.equal(placeholderOf(room, { ...say, enabled: false }), 'Escreva para o canal… ninguém ouve ainda')
  assert.equal(placeholderOf(sayWords('Ana'), say), 'Escreva para Ana…')
})
