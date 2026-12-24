// The update notice: which view and notices a checker's state is worth (app/shared/update-notice.ts), what main does with them
// (app/main/update-notice.ts: bell, Windows notification, once per version) and the bell's entry (app/shared/os-notify.ts).
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UpdateNotifier } from '../../app/main/update-notice.ts'
import { AttentionHistory } from '../../app/shared/os-notify.ts'
import { statusLines, updateNotices, updateView, type UpdateView } from '../../app/shared/update-notice.ts'
import type { UpdateState } from '../../src/update/state.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-update-notice-'))
after(() => rmSync(base, { recursive: true, force: true }))
let dirs = 0

const state = (kind: UpdateState['result']['kind'], extra: Partial<UpdateState> = {}): UpdateState =>
  ({ v: 1, channel: 'stable', url: 'http://localhost/c.json', current: '0.1.9', result: { kind, version: '0.2.0', notes: ['a'] }, ...extra })
const signature = { code: 'signature' as const, message: 'assinatura inválida', at: '2026-12-23T10:00:00.000Z', security: true as const }

describe('view and notices', () => {
  test('available is one toast, keyed by the version', () => {
    const view = updateView(state('available'), '0.1.9')
    assert.equal(view.version, '0.2.0')
    assert.deepEqual(updateNotices(view).map(n => [n.type, n.key]), [['toast', 'available:0.2.0']])
  })

  test('required, blocked and a refused manifest are cards; a network error is nothing', () => {
    for (const kind of ['required', 'blocked-current'] as const) assert.deepEqual(updateNotices(updateView(state(kind), '0.1.9')).map(n => n.type), ['card'])
    assert.deepEqual(updateNotices(updateView(state('none', { lastError: signature }), '0.1.9')).map(n => n.key), ['security:signature'])
    assert.deepEqual(updateNotices(updateView(state('none', { lastError: { code: 'network', message: 'x', at: signature.at } }), '0.1.9')), [])
  })

  test('none, unknown and a state of another version announce nothing', () => {
    for (const kind of ['none', 'unknown'] as const) {
      const view = updateView(state(kind), '0.1.9')
      assert.equal(view.version, undefined)
      assert.deepEqual(updateNotices(view), [])
    }
    const stale = updateView(state('required', { lastError: signature, lastCheck: signature.at }), '0.2.0')
    assert.deepEqual([stale.kind, stale.lastCheck, stale.lastError], ['unknown', signature.at, undefined])
  })

  test('an install the launcher could not write is a card, with the bell', () => {
    const local = { root: 'C:/t', installed: { current: '0.2.0', confirmed: '0.1.9', bad: [] }, unwritable: true }
    const view = updateView(undefined, '0.1.9', local)
    const [notice] = updateNotices(view)
    assert.deepEqual([notice?.type, notice?.key, notice?.bell], ['card', 'unwritable:0.1.9', true])
    assert.match(notice!.body, /0\.1\.9.*C:\/t/)
    assert.equal(new Map(statusLines(view)).get('Instalação'), 'não consegui gravar em C:/t')
  })

  test('the settings lines say the version, the check, the disabling and the error', () => {
    const view = updateView(state('none', { lastError: signature, disabled: 'sem chave' }), '0.1.9')
    const lines = new Map(statusLines(view))
    assert.equal(lines.get('Versão atual'), '0.1.9')
    assert.equal(lines.get('Última checagem'), 'nunca')
    assert.equal(lines.get('Checagem'), 'desligada (sem chave)')
    assert.equal(lines.get('Último erro'), 'Falha de segurança: assinatura inválida')
  })
})

describe('main', () => {
  const rig = (home = join(base, `h${dirs++}`)) => {
    const seen = { sent: [] as UpdateView[], bell: [] as string[], os: [] as string[], front: false, quiet: false }
    const notifier = new UpdateNotifier({
      home, current: '0.1.9',
      send: v => { seen.sent.push(v) },
      addToBell: id => { seen.bell.push(id) },
      windowInFront: () => seen.front,
      quiet: () => seen.quiet,
      osNotify: title => { seen.os.push(title) },
    })
    return { home, seen, notifier }
  }

  test('a new version: sent to the window, one Windows notification, across restarts, no bell entry', async () => {
    const a = rig()
    await a.notifier.publish(state('available'))
    await a.notifier.publish(state('available'))
    assert.equal(a.seen.sent.length, 2)
    assert.deepEqual([a.seen.os.length, a.seen.bell], [1, []])
    const b = rig(a.home)
    await b.notifier.publish(state('available'))
    assert.equal(b.seen.os.length, 0)
  })

  test('in front or muted nothing pops up, and the version is still due later', async () => {
    const a = rig()
    a.seen.front = true
    await a.notifier.publish(state('available'))
    a.seen.front = false
    a.seen.quiet = true
    await a.notifier.publish(state('available'))
    assert.equal(a.seen.os.length, 0)
    a.seen.quiet = false
    await a.notifier.publish(state('available'))
    assert.equal(a.seen.os.length, 1)
  })

  test('a card goes to the bell once per run, and again at the next start', async () => {
    const a = rig()
    await a.notifier.publish(state('required'))
    await a.notifier.publish(state('required'))
    assert.deepEqual([a.seen.bell, a.seen.os.length], [['update:required:0.2.0'], 1])
    const b = rig(a.home)
    await b.notifier.publish(state('required'))
    assert.deepEqual([b.seen.bell.length, b.seen.os.length], [1, 1])
  })

  test('the window claims the toast of a version once', async () => {
    const a = rig()
    assert.equal(await a.notifier.claim('toast:available:0.2.0'), true)
    assert.equal(await a.notifier.claim('toast:available:0.2.0'), false)
    assert.equal(await rig(a.home).notifier.claim('toast:available:0.2.0'), false)
  })
})

test('the bell keeps an update notice once, unseen until looked at', () => {
  const h = new AttentionHistory()
  h.addUpdate('update:required:0.2.0', 'Atualização obrigatória', 1)
  h.addUpdate('update:required:0.2.0', 'Atualização obrigatória', 2)
  assert.deepEqual(h.list(), [{ slotId: 'update:required:0.2.0', label: 'Atualização obrigatória', kind: 'update', at: 2, seen: false }])
})
