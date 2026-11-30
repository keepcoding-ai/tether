// Remembered answers of the close-tab dialog (app/shared/dialog.ts) and the gentle-pause offer of quit-all
// (situations.ts imports icons, which node cannot load, so the pure parts live in shared/dialog.ts and sessions-rules.ts).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { choiceToRemember, rememberedClose, type DialogSpec } from '../../app/shared/dialog.ts'
import { pauseAction } from '../../app/renderer/pause-rules.ts'
import * as sessions from '../../app/renderer/sessions-rules.ts'
import { pauseFirstConsequence } from '../../app/renderer/sessions-rules.ts'

const choices = ['detach', 'stop'].map(id => ({ id, icon: 'x', label: id, consequence: '', tone: 'neutral' as const }))
const live: DialogSpec = {
  situation: 'close-panel-live', tone: 'warn', icon: 'warning', title: 't', choices,
  remember: { choice: 'detach', label: 'Sempre só fechar a guia' }, rememberAlso: { choice: 'stop', label: 'Sempre encerrar o agente' },
}
const idle: DialogSpec = { ...live, situation: 'close-panel-idle', rememberAlso: undefined }

describe('close tab: remembered answers', () => {
  test('a stored answer is honoured only if the dialog offers it; forget/unknown asks again', () => {
    assert.equal(rememberedClose(live, 'detach'), 'detach')
    assert.equal(rememberedClose(live, 'stop'), 'stop')
    assert.equal(rememberedClose(live, 'forget'), undefined)
    assert.equal(rememberedClose(live, undefined), undefined)
  })
  test('the idle dialog never remembers stopping', () => {
    assert.equal(rememberedClose(idle, 'detach'), 'detach')
    assert.equal(rememberedClose(idle, 'stop'), undefined)
  })
  test('persists the ticked box only when it matches the clicked choice', () => {
    assert.equal(choiceToRemember(live, { choice: 'stop', remember: true, rememberChoice: 'stop' }), 'stop')
    assert.equal(choiceToRemember(live, { choice: 'detach', remember: true, rememberChoice: 'detach' }), 'detach')
    assert.equal(choiceToRemember(live, { choice: 'detach', remember: true, rememberChoice: 'stop' }), undefined)
    assert.equal(choiceToRemember(live, { choice: 'cancel', remember: true, rememberChoice: 'detach' }), undefined)
    assert.equal(choiceToRemember(live, { choice: 'detach', remember: false }), undefined)
    assert.equal(choiceToRemember(live, { choice: 'detach', remember: true }), 'detach', 'no rememberChoice: the first box')
  })
})

describe('quit all: gentle pause first', () => {
  test('the consequence agrees in number and says nothing quits', () => {
    assert.match(pauseFirstConsequence(1), /^Pede ao agente em andamento/)
    assert.match(pauseFirstConsequence(3), /^Pede aos 3 agentes em andamento/)
    assert.match(pauseFirstConsequence(2), /Nada é encerrado agora/)
  })
  const PLAIN = { id: 'pause-first', icon: 'pause', label: 'Pedir pausa gentil primeiro', consequence: 'Pede aos 2 agentes em andamento que pare no seu passo e abre o Acompanhar. Nada é encerrado agora.', tone: 'neutral' }
  test('with nothing to lose the choices are the same as ever; with nobody working there is none', () => {
    assert.deepEqual(sessions.pauseFirstChoices(2), [PLAIN])
    assert.deepEqual(sessions.pauseFirstChoices(2, { notes: 0, bare: 0, upTo: false, keys: [] }), [PLAIN])
    assert.deepEqual(sessions.pauseFirstChoices(0, { notes: 1, bare: 0, upTo: false, keys: [] }), [])
  })
  test('what the pause would throw away is said before the choice, and there is a way to see it first', () => {
    const [first, see, ...more] = sessions.pauseFirstChoices(2, { notes: 2, bare: 1, upTo: true, keys: ['a'] })
    assert.deepEqual(more, [])
    assert.deepEqual(first, { ...PLAIN, consequence: `${PLAIN.consequence} Descarta até 2 notas e 1 aviso sem nota da lista de quem saiu da pausa.` })
    assert.deepEqual([see!.id, see!.label, see!.tone], ['see-first', 'Ver antes', 'neutral'], 'never the choice Enter takes')
    assert.match(see!.consequence, /^Não sai e não pede pausa/)
  })
  test('menu button N=1 reads "ao agente"', () => {
    assert.equal(pauseAction([{ turn: 'busy' }], null).label, 'Pedir pausa ao agente em andamento')
    assert.equal(pauseAction([{ turn: 'busy' }, { turn: 'busy' }], null).label, 'Pedir pausa aos 2 em andamento')
  })
})
