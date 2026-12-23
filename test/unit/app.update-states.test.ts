// The states of an apply as the window shows them (app/shared/update-notice.ts), read from state.json and current.json, and
// what main does with them: the bell, and a card closed for good.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { UpdateNotifier } from '../../app/main/update-notice.ts'
import { updateAskOf } from '../../app/shared/tether-url.ts'
import { actionRequest, panelActions, updateNotices, updateView, type LocalUpdate } from '../../app/shared/update-notice.ts'
import { writeCurrent, type Current } from '../../src/update/layout.ts'
import { writeUpdateState, updateStatePath, type UpdateApply, type UpdateState } from '../../src/update/state.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-update-states-'))
after(() => rmSync(base, { recursive: true, force: true }))

const record = (over: Partial<UpdateApply>): UpdateApply => ({ root: 'R', from: '0.1.0', version: '0.2.0', mode: 'when-idle', step: 'waiting', at: 't', ...over })
const state = (apply?: UpdateApply, current = '0.1.0'): UpdateState =>
  ({ v: 1, channel: 'stable', url: 'u', current, result: { kind: 'available', version: '0.2.0' }, ...(apply ? { apply } : {}) })
const at = (installed: Partial<Current> = {}): LocalUpdate => ({ root: 'R', installed: { current: '0.1.0', confirmed: '0.1.0', bad: [], ...installed } })
const notices = (apply: UpdateApply, local = at()) => updateNotices(updateView(state(apply), '0.1.0', local))

describe('states', () => {
  test('a version that failed here after the check that found it is no longer offered', () => {
    const view = updateView(state(), '0.1.0', at({ bad: ['0.2.0'] }))
    assert.deepEqual([view.kind, view.version], ['none', undefined])
  })

  test('ready: "quando pararem" is the default; outside a versioned install there is no button', () => {
    const view = updateView(state(), '0.1.0', at())
    assert.deepEqual(panelActions(view).map(a => [a.label, !!a.primary]), [['Quando pararem', true], ['Atualizar agora', false]])
    assert.deepEqual(panelActions(updateView(state(), '0.1.0')), [])
    assert.deepEqual(actionRequest('update.when-idle'), { rollback: false, mode: 'when-idle' })
    assert.deepEqual(actionRequest('update.rollback-now'), { rollback: true, mode: 'now' })
    assert.equal(actionRequest('update.copy'), undefined)
  })

  test('waiting names who holds it, instead of the new version toast', () => {
    const [n, ...rest] = notices(record({ waiting: ['Nina', 'Teo'] }))
    assert.equal(rest.length, 0)
    assert.match(n!.body, /Nina, Teo/)
    assert.deepEqual([n!.type, n!.bell, n!.actions.map(a => a.id)], ['card', false, ['update.now', 'update.cancel']])
  })

  test('a refused "agora" says why and offers to wait', () => {
    const [n] = notices(record({ step: 'failed', error: { code: 'handoff-refused', message: '1 painel rodando dentro do tetherd' } }))
    assert.match(n!.title, /^Aguardando/)
    assert.match(n!.body, /dentro do tetherd/)
    assert.deepEqual(n!.actions.map(a => a.label), ['Quando pararem'])
  })

  test('a failure shows only when there is something to do', () => {
    const failed = (code: string) => notices(record({ step: 'failed', error: { code, message: 'm' } })).filter(n => n.title.startsWith('Falhou'))
    assert.deepEqual(failed('disk')[0]!.actions.map(a => a.label), ['Tentar de novo'])
    assert.deepEqual(failed('stale')[0]!.actions, [])
    for (const code of ['bad', 'no-asset', 'reverted']) assert.deepEqual(failed(code), [])
  })

  test('updated is a toast, only once current.json has confirmed the version', () => {
    const done = state(record({ step: 'done' }), '0.2.0')
    const local = (confirmed: string): LocalUpdate => ({ root: 'R', installed: { current: '0.2.0', previous: '0.1.0', confirmed, bad: [] } })
    assert.equal(updateView(done, '0.2.0', local('0.1.0')).updated, undefined)
    const n = updateNotices(updateView(done, '0.2.0', local('0.2.0'))).find(x => x.key.startsWith('updated:'))!
    assert.deepEqual([n.type, n.title], ['toast', 'Tether atualizado para a 0.2.0'])
  })

  test('reverted is read from current.json even with the record still `done`, and goes away after a later switch', () => {
    const failure = { version: '0.2.0', reason: 'timeout' as const, at: 'y' }
    const [n] = notices(record({ step: 'done' }), at({ bad: ['0.2.0'], failure }))
    assert.deepEqual([n!.type, n!.key, n!.bell, n!.once], ['card', 'reverted:0.2.0:y', true, true])
    assert.equal(updateView(state(), '0.1.0', at({ bad: ['0.2.0'], failure, previous: '0.0.9' })).reverted, undefined)
  })

  test('the CLI links are asks, and nothing else is', () => {
    assert.equal(updateAskOf('tether://update/apply'), 'apply')
    assert.equal(updateAskOf('tether://update/rollback/'), 'rollback')
    for (const link of ['tether://update/apply?now=1', 'tether://update/', 'tether://sync/now']) assert.equal(updateAskOf(link), undefined)
  })
})

test('main: reverted goes to the bell, and once closed it does not come back', async () => {
  const home = join(base, 'home')
  const root = join(base, 'install')
  mkdirSync(root, { recursive: true })
  await writeCurrent(root, { current: '0.1.0', confirmed: '0.1.0', bad: ['0.2.0'], failure: { version: '0.2.0', reason: 'exit', at: 'y' } })
  await writeUpdateState(updateStatePath(home), { v: 1, channel: 'stable', url: 'u', current: '0.1.0', result: { kind: 'none' } })
  const rig = () => {
    const bell: string[] = []
    const notifier = new UpdateNotifier({
      home, current: '0.1.0', send: () => {}, addToBell: id => { bell.push(id) },
      windowInFront: () => true, quiet: () => false, osNotify: () => {}, install: async () => ({ root }),
    })
    return { bell, notifier }
  }
  const a = rig()
  await a.notifier.publish()
  assert.deepEqual(a.bell, ['update:reverted:0.2.0:y'])
  await a.notifier.close('reverted:0.2.0:y')
  const b = rig()
  await b.notifier.publish()
  assert.deepEqual([b.bell, updateNotices(await b.notifier.view())], [[], []])
})
