// `tether remote` and the relay (RR8 step 5, src/cli/remote.ts): `on <url>` is an own relay, `on --keep` only with the
// Keep's text accepted (`--accept`, the version the daemon says), `--confirm` for a change that leaves the paired devices
// out, and `status` says the mode and the version accepted. The CLI's `on` stays a bench gesture (A-2). A fake daemon client.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { cmdRemote, describeStatus, type RemoteIo } from '../../src/cli/remote.ts'
import { DaemonError, type DaemonClient } from '../../src/daemon/client.ts'
import { KEEP_TERMS, KEEP_UNAVAILABLE } from '../../extensions/remote/rules.ts'

const BENCH_HOME = 'C:\\atrium\\.tmp\\bench-home-cli-relay'

interface Sent { name: string; args?: Record<string, unknown> }

function fakeIo(o: { status?: Record<string, unknown>; refuse?: string } = {}): { io: RemoteIo; sent: Sent[]; out: string[]; err: string[] } {
  const sent: Sent[] = []
  const out: string[] = []
  const err: string[] = []
  const status = { on: false, mode: 'off', portal: { state: 'off' }, link: 'down', sessions: 0, devices: [], keepTerms: { version: KEEP_TERMS.version, text: KEEP_TERMS.text }, ...o.status }
  const client = {
    request: async (b: { name: string; args?: Record<string, unknown> }) => {
      sent.push({ name: b.name, ...(b.args ? { args: b.args } : {}) })
      if (b.name === 'remote.status') return { result: status }
      if (b.name === 'remote.on' && o.refuse) throw new DaemonError('bad-request', o.refuse)
      return { result: { on: true } }
    },
    close: () => {},
  } as unknown as DaemonClient
  return {
    io: { out: (t) => out.push(t), err: (t) => err.push(t), env: { TETHER_TEST_REMOTE: '1' }, home: BENCH_HOME, connect: async () => client },
    sent, out, err,
  }
}

const ons = (sent: Sent[]): Sent[] => sent.filter((s) => s.name === 'remote.on')

describe('tether remote on: the relay', () => {
  test('on <url>: an own relay, with the phone app\'s address when given', async () => {
    const f = fakeIo()
    assert.equal(await cmdRemote(['on', 'ws://localhost:9/v1/house', '--web', 'http://localhost:5173/'], f.io), 0)
    assert.deepEqual(ons(f.sent), [{ name: 'remote.on', args: { relay: 'own', relayUrl: 'ws://localhost:9/v1/house', webUrl: 'http://localhost:5173/' } }])
    assert.match(f.out.join(''), /relay próprio/)
  })

  test('on --keep without --accept, the text never accepted: the daemon\'s refusal with the text, and how to accept', async () => {
    const f = fakeIo({ refuse: `para ligar pelo relay da Keep, aceite antes o texto dele (versão ${KEEP_TERMS.version}): ${KEEP_TERMS.text}` })
    assert.equal(await cmdRemote(['on', '--keep'], f.io), 2)
    assert.deepEqual(ons(f.sent), [{ name: 'remote.on', args: { relay: 'keep' } }], 'no acceptance sent')
    assert.ok(f.err.join('').includes(KEEP_TERMS.text))
    assert.match(f.err.join(''), /Para aceitar: tether remote on --keep --accept/)
    assert.deepEqual(f.out, [])
  })

  test('the Keep\'s relay not up yet: the sentence, a code other than 0, nothing said as on', async () => {
    for (const argv of [['on', '--keep'], ['on', '--keep', '--accept']]) {
      const f = fakeIo({ refuse: KEEP_UNAVAILABLE })
      assert.notEqual(await cmdRemote(argv, f.io), 0, argv.join(' '))
      assert.match(f.err.join(''), /O relay da Keep ainda não está disponível\./)
      assert.deepEqual(f.out, [])
    }
  })

  test('on --keep --accept: the version the daemon says goes with the request; the text is printed', async () => {
    const f = fakeIo()
    assert.equal(await cmdRemote(['on', '--keep', '--accept'], f.io), 0)
    assert.deepEqual(ons(f.sent), [{ name: 'remote.on', args: { relay: 'keep', accept: KEEP_TERMS.version } }])
    assert.ok(f.out.join('').includes(KEEP_TERMS.text))
  })

  test('on --keep with the text accepted (the daemon takes it) needs no flag', async () => {
    const ok = fakeIo()
    assert.equal(await cmdRemote(['on', '--keep'], ok.io), 0)
    assert.deepEqual(ons(ok.sent), [{ name: 'remote.on', args: { relay: 'keep' } }])
    assert.match(ok.out.join(''), /ligado pelo relay da Keep/)
  })

  test('a change that leaves the paired devices out: the refusal says how to confirm; --confirm sends it', async () => {
    const f = fakeIo({ refuse: 'Ao trocar de relay, os aparelhos pareados deixam de entrar. Você vai parear cada um de novo. Confirme a troca para seguir.' })
    assert.equal(await cmdRemote(['on', 'ws://localhost:10/v1/house'], f.io), 1)
    assert.match(f.err.join(''), /deixam de entrar[\s\S]*repita com --confirm/)
    const g = fakeIo()
    assert.equal(await cmdRemote(['on', '--keep', '--accept', '--confirm'], g.io), 0)
    assert.equal(ons(g.sent)[0]!.args!.confirmRelayChange, true)
  })

  test('a url with --keep, or --accept with a url, is a usage error; outside the bench, on stays refused', async () => {
    await assert.rejects(cmdRemote(['on', '--keep', 'ws://localhost:9'], fakeIo().io), /uso \(bancada\)/)
    await assert.rejects(cmdRemote(['on', 'ws://localhost:9', '--accept'], fakeIo().io), /uso \(bancada\)/)
    const f = fakeIo()
    assert.equal(await cmdRemote(['on', '--keep', '--accept'], { ...f.io, env: {} }), 2)
    assert.deepEqual(f.sent, [])
  })
})

describe('tether remote status: the mode and the version accepted', () => {
  const base = { portal: { state: 'up' }, link: 'up', sessions: 0, devices: [] }
  test('the Keep\'s relay with its version; the own one; off; an older acceptance says it is still on', () => {
    const keep = describeStatus({ ...base, on: true, mode: 'keep', relay: 'relay.tether.keepcoding.app', accepted: { version: 1, at: '2026-11-29T10:00:00.000Z' }, keepTerms: { version: 1, text: 'x' } })
    assert.match(keep, /^Acesso remoto: ligado pelo relay da Keep \(relay\.tether\.keepcoding\.app\)\./)
    assert.match(keep, /Texto do relay da Keep aceito: versão 1, em 2026-11-29T10:00:00\.000Z\./)
    assert.doesNotMatch(keep, /mudou/)
    assert.match(describeStatus({ ...base, on: true, mode: 'own', relay: 'localhost:9' }), /^Acesso remoto: ligado pelo relay próprio \(localhost:9\)\./)
    assert.match(describeStatus({ ...base, on: false, mode: 'off', portal: { state: 'off' } }), /^Acesso remoto: desligado\./)
    const old = describeStatus({ ...base, on: true, mode: 'keep', relay: 'r', accepted: { version: 1, at: 'a' }, keepTerms: { version: 2, text: 'x' } })
    assert.match(old, /mudou \(versão 2\): a remota segue ligada/)
  })

  test('status prints what the daemon says', async () => {
    const f = fakeIo({ status: { on: true, mode: 'keep', relay: 'relay.tether.keepcoding.app', accepted: { version: 1, at: '2026-11-29T10:00:00.000Z' } } })
    assert.equal(await cmdRemote(['status'], { ...f.io, env: {} }), 0)
    assert.match(f.out.join(''), /ligado pelo relay da Keep[\s\S]*versão 1/)
  })
})
