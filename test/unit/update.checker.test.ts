// The update checker with a fake channel, fake timers and a key made here: what it records, what it refuses, when it tries
// again. No request leaves the process.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { CHECK_EVERY_MS, CHECK_JITTER_MS, FETCH_TIMEOUT_MS, FIRST_CHECK_MAX_MS, FIRST_CHECK_MIN_MS, SIGNATURE_RETRY_MS, UpdateChecker, type UpdateCheckerDeps, type UpdateFetch } from '../../src/update/checker.ts'
import { machineIdPath, rolloutBucket } from '../../src/update/rollout.ts'
import { normalizeUpdateChannel, updateChannelUrl } from '../../app/shared/update-settings.ts'
import { updateStatePath, type UpdateState } from '../../src/update/state.ts'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const PUBLIC = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
const URL = 'https://example.invalid/channels/stable.json'
const NOW = '2026-12-23T12:00:00.000Z'
const MIN = 60_000

const homes: string[] = []
after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }) })

function channel(manifest: object) {
  const bytes = Buffer.from(JSON.stringify(manifest))
  return { bytes, sig: sign(null, bytes, privateKey).toString('base64') }
}

function setup(over: Partial<UpdateCheckerDeps> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'tether-update-'))
  homes.push(home)
  const pending = new Map<number, { run: () => void; ms: number }>()
  let next = 0
  const served = { ...channel({ sequence: 5, version: '0.2.0', minVersion: '0.1.0', notes: ['novidade'] }), status: 200, offline: false }
  const requests: string[] = []
  // The wait before the signature retry ends by itself (unless held); `before` changes what the channel serves meanwhile.
  const retry = { waits: 0, hold: false, before: (): void => {} }
  const fetch: UpdateFetch = async url => {
    requests.push(url)
    if (served.offline) throw new Error('ENOTFOUND')
    const body = url.endsWith('.sig') ? Buffer.from(served.sig) : served.bytes
    return { ok: served.status === 200, status: served.status, arrayBuffer: async () => new Uint8Array(body).buffer }
  }
  const deps: UpdateCheckerDeps = {
    home, current: '0.1.0', channel: () => 'stable', url: () => URL, publicKeys: [PUBLIC], fromSource: false, fetch,
    now: () => new Date(NOW), random: () => 0.5,
    timers: {
      set: (run, ms) => {
        const id = ++next
        pending.set(id, { run, ms })
        if (ms === SIGNATURE_RETRY_MS) {
          retry.waits++
          if (!retry.hold) queueMicrotask(() => { if (pending.delete(id)) { retry.before(); run() } })
        }
        return id
      },
      clear: h => { pending.delete(h as number) },
    },
    ...over,
  }
  const checker = new UpdateChecker(deps)
  const delays = (): number[] => [...pending.values()].map(t => t.ms)
  const stored = (): UpdateState => JSON.parse(readFileSync(updateStatePath(home), 'utf8')) as UpdateState
  return { home, checker, served, requests, pending, delays, stored, retry }
}

describe('update checker', () => {
  test('a signed manifest is accepted and recorded, and the listeners hear it', async () => {
    const t = setup()
    const heard: UpdateState[] = []
    const off = t.checker.onResult(s => heard.push(s))
    const state = await t.checker.checkNow()
    assert.deepEqual(t.requests, [URL, `${URL}.sig`])
    assert.deepEqual(t.stored(), {
      v: 1, channel: 'stable', url: URL, current: '0.1.0', lastCheck: NOW, lastSequence: 5,
      result: { kind: 'available', version: '0.2.0', notes: ['novidade'], minVersion: '0.1.0' },
    })
    assert.deepEqual(heard, [state])
    off()
    await t.checker.checkNow()
    assert.equal(heard.length, 1)
  })

  test('a tampered signature is a security error and keeps the previous result', async () => {
    const t = setup()
    await t.checker.checkNow()
    const good = t.stored()
    Object.assign(t.served, channel({ sequence: 9, version: '9.9.9' }), { sig: t.served.sig })
    await t.checker.checkNow()
    const state = t.stored()
    assert.equal(state.lastError?.code, 'signature')
    assert.equal(state.lastError?.security, true)
    assert.deepEqual([state.result, state.lastSequence], [good.result, 5])
  })

  test('a new manifest beside the old signature: the retry gets the pair and nothing is flagged', async () => {
    const t = setup()
    await t.checker.checkNow()
    const fresh = channel({ sequence: 9, version: '0.3.0' })
    Object.assign(t.served, { bytes: fresh.bytes })
    t.retry.before = () => { Object.assign(t.served, fresh) }
    t.requests.length = 0
    await t.checker.checkNow()
    assert.deepEqual(t.requests, [URL, `${URL}.sig`, URL, `${URL}.sig`])
    assert.equal(t.retry.waits, 1)
    assert.equal(t.stored().lastError, undefined)
    assert.deepEqual([t.stored().result.version, t.stored().lastSequence], ['0.3.0', 9])
  })

  test('a signature still bad on the retry is flagged, after one retry only', async () => {
    const t = setup()
    Object.assign(t.served, { sig: channel({ sequence: 1, version: '0.0.1' }).sig })
    await t.checker.checkNow()
    assert.equal(t.requests.length, 4)
    assert.equal(t.retry.waits, 1)
    assert.deepEqual([t.stored().lastError?.code, t.stored().lastError?.security], ['signature', true])
  })

  test('a channel out of reach on the retry is a network error, not a security one', async () => {
    const t = setup()
    Object.assign(t.served, { sig: channel({ sequence: 1, version: '0.0.1' }).sig })
    t.retry.before = () => { t.served.offline = true }
    await t.checker.checkNow()
    assert.deepEqual([t.stored().lastError?.code, t.stored().lastError?.security], ['network', undefined])
  })

  test('stop during the wait for the retry ends the check, with no new request', async () => {
    const t = setup()
    Object.assign(t.served, { sig: channel({ sequence: 1, version: '0.0.1' }).sig })
    t.retry.hold = true
    const check = t.checker.checkNow()
    while (t.retry.waits === 0) await new Promise(resolve => setImmediate(resolve))
    t.checker.stop()
    assert.equal(await check, undefined)
    assert.equal(t.requests.length, 2)
    assert.deepEqual(t.delays(), [])
  })

  test('a manifest in a bad format, though signed, is a security error', async () => {
    const t = setup()
    Object.assign(t.served, channel({ sequence: 0, version: 'x' }))
    await t.checker.checkNow()
    assert.deepEqual([t.stored().lastError?.code, t.stored().lastError?.security, t.stored().result.kind], ['format', true, 'unknown'])
  })

  test('a lower sequence is refused', async () => {
    const t = setup()
    await t.checker.checkNow()
    Object.assign(t.served, channel({ sequence: 4, version: '0.1.5' }))
    await t.checker.checkNow()
    const state = t.stored()
    assert.deepEqual([state.lastError?.code, state.lastError?.security], ['rollback-refused', true])
    assert.deepEqual([state.result.version, state.lastSequence], ['0.2.0', 5])
  })

  test('the next accepted manifest clears the error', async () => {
    const t = setup()
    t.served.status = 500
    await t.checker.checkNow()
    assert.equal(t.stored().lastError?.code, 'http')
    t.served.status = 200
    await t.checker.checkNow()
    assert.equal(t.stored().lastError, undefined)
  })

  test('another address or another version starts the judgement over', async () => {
    const t = setup()
    await t.checker.checkNow()
    Object.assign(t.served, { offline: true })
    const other = new UpdateChecker({ home: t.home, current: '0.2.0', channel: () => 'stable', url: () => URL, publicKeys: [PUBLIC], fromSource: false, fetch: async () => { throw new Error('offline') } })
    await other.checkNow()
    assert.deepEqual([t.stored().result.kind, t.stored().lastSequence], ['unknown', 5])
    const beta = new UpdateChecker({ home: t.home, current: '0.2.0', channel: () => 'beta', url: () => `${URL}?beta`, publicKeys: [PUBLIC], fromSource: false, fetch: async () => { throw new Error('offline') } })
    await beta.checkNow()
    assert.equal(t.stored().lastSequence, undefined)
  })

  test('the first check comes soon after start, then every 4 h', async () => {
    const t = setup()
    t.checker.start()
    assert.deepEqual(t.delays(), [(FIRST_CHECK_MIN_MS + FIRST_CHECK_MAX_MS) / 2])
    await t.checker.checkNow()
    assert.deepEqual(t.delays(), [CHECK_EVERY_MS])
    for (const [random, expected] of [[0, CHECK_EVERY_MS - CHECK_JITTER_MS], [1, CHECK_EVERY_MS + CHECK_JITTER_MS]] as const) {
      const edge = setup({ random: () => random })
      edge.checker.start()
      await edge.checker.checkNow()
      assert.deepEqual(edge.delays(), [expected])
    }
  })

  test('a channel out of reach is quiet and tried later each time: 30 min, 1 h, 2 h, 4 h', async () => {
    const t = setup()
    t.served.offline = true
    t.checker.start()
    for (const minutes of [30, 60, 120, 240, 240]) {
      await t.checker.checkNow()
      assert.deepEqual(t.delays(), [minutes * MIN])
    }
    assert.deepEqual([t.stored().lastError?.code, t.stored().lastError?.security, t.stored().lastSequence], ['network', undefined, undefined])
    t.served.offline = false
    await t.checker.checkNow()
    assert.deepEqual(t.delays(), [CHECK_EVERY_MS])
  })

  test('a request without an answer is aborted after 15 s', async () => {
    let asked!: () => void
    const started = new Promise<void>(resolve => { asked = resolve })
    const t = setup({
      fetch: (_url, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); asked() }),
    })
    const check = t.checker.checkNow()
    await started
    const [timeout] = [...t.pending.values()]
    assert.equal(timeout!.ms, FETCH_TIMEOUT_MS)
    timeout!.run()
    assert.equal((await check)?.lastError?.code, 'timeout')
  })

  test('no public key, or running from source: off, with no request and no timer', async () => {
    const cases: [Partial<UpdateCheckerDeps>, string][] = [[{ publicKeys: [] }, 'sem chave'], [{ fromSource: true }, 'roda do fonte']]
    for (const [over, why] of cases) {
      const t = setup(over)
      t.checker.start()
      const state = await t.checker.checkNow()
      assert.equal(state?.disabled, why)
      assert.equal(t.stored().disabled, why)
      assert.deepEqual([t.requests, t.delays()], [[], []])
    }
  })

  test('stop cancels the schedule', () => {
    const t = setup()
    t.checker.start()
    t.checker.stop()
    assert.deepEqual(t.delays(), [])
  })

  test('the state is written by temp and rename: whole file, nothing left beside it', async () => {
    const t = setup()
    await t.checker.checkNow()
    await t.checker.checkNow()
    assert.deepEqual(readdirSync(dirname(updateStatePath(t.home))), ['state.json'])
    assert.equal(t.stored().v, 1)
  })
})

describe('update checker: channels, rollout and bad versions', () => {
  const served = (t: ReturnType<typeof setup>, manifest: object): void => { Object.assign(t.served, channel(manifest)) }

  test('the manifest of the chosen channel is the one fetched', async () => {
    let chosen = 'stable'
    const t = setup({ channel: () => chosen, url: () => updateChannelUrl('https://example.invalid/<channel>.json', normalizeUpdateChannel(chosen)) })
    await t.checker.checkNow()
    chosen = 'beta'
    served(t, { sequence: 2, version: '0.3.0' })
    t.requests.length = 0
    await t.checker.checkNow()
    assert.deepEqual(t.requests, ['https://example.invalid/beta.json', 'https://example.invalid/beta.json.sig'])
    // Each channel counts its own sequence.
    assert.deepEqual([t.stored().channel, t.stored().result.version, t.stored().lastSequence], ['beta', '0.3.0', 2])
  })

  test('outside the rollout the version is not offered; the machine id is made once', async () => {
    const t = setup()
    served(t, { sequence: 6, version: '0.2.0', rollout: 0 })
    await t.checker.checkNow()
    assert.deepEqual(t.stored().result, { kind: 'none' })
    assert.equal(t.stored().lastSequence, 6)
    const id = readFileSync(machineIdPath(t.home), 'utf8')
    const bucket = rolloutBucket(id)
    served(t, { sequence: 7, version: '0.2.0', rollout: bucket })
    await t.checker.checkNow()
    assert.equal(t.stored().result.kind, 'none')
    served(t, { sequence: 8, version: '0.2.0', rollout: bucket + 1 })
    await t.checker.checkNow()
    assert.equal(t.stored().result.kind, 'available')
    assert.equal(readFileSync(machineIdPath(t.home), 'utf8'), id)
  })

  test('a blocked or too old running version is offered the way out whatever the rollout', async () => {
    const t = setup()
    served(t, { sequence: 6, version: '0.2.0', blocked: ['0.1.0'], rollout: 0 })
    await t.checker.checkNow()
    assert.equal(t.stored().result.kind, 'blocked-current')
    served(t, { sequence: 7, version: '0.2.0', minVersion: '0.1.5', rollout: 0 })
    await t.checker.checkNow()
    assert.equal(t.stored().result.kind, 'required')
  })

  test('a version that failed on this machine is never offered', async () => {
    for (const extra of [{}, { blocked: ['0.1.0'] }, { minVersion: '0.1.5' }]) {
      const t = setup({ bad: async () => ['0.2.0'] })
      served(t, { sequence: 6, version: '0.2.0', ...extra })
      await t.checker.checkNow()
      assert.deepEqual(t.stored().result, { kind: 'none' })
    }
  })
})
