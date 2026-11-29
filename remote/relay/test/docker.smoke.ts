// Smoke test of the relay image: builds it, runs it read-only, waits for the health check, opens a WebSocket on the
// device leg and checks that an invalid frame is refused with no explanation. Skips when `docker` is not available (the
// day the test is run on a machine with it, it costs one image build). Not part of `npm test`: run it with
//   node --test remote/relay/test/docker.smoke.ts        (from the repository root)
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { WS_SUBPROTOCOL } from '../../../src/remote/index.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', cwd: ROOT, timeout: 600_000 })
const available = (() => { try { return docker('version', '--format', '{{.Server.Version}}').status === 0 } catch { return false } })()

const SKIP = available ? false : 'docker is not available on this machine: the image smoke test was skipped'
const TAG = `tether-relay-smoke:${process.pid}`
const NAME = `tether-relay-smoke-${process.pid}`

async function sleep(ms: number): Promise<void> { await new Promise(r => setTimeout(r, ms)) }

describe('relay image', { skip: SKIP }, () => {
  let port = 0

  before(async () => {
    const build = docker('build', '-f', 'remote/relay/Dockerfile', '-t', TAG, '.')
    assert.equal(build.status, 0, `docker build failed:\n${build.stderr}`)
    const run = docker('run', '-d', '--name', NAME, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--health-interval', '2s', '--health-start-period', '1s', '-p', '127.0.0.1::8787', TAG)
    assert.equal(run.status, 0, `docker run failed:\n${run.stderr}`)
    const mapped = docker('port', NAME, '8787/tcp').stdout.trim().split('\n')[0] ?? ''
    port = Number(mapped.slice(mapped.lastIndexOf(':') + 1))
    assert.ok(Number.isInteger(port) && port > 0, `no published port: ${mapped}`)
    for (let i = 0; i < 40; i++) {
      const status = docker('inspect', '--format', '{{.State.Health.Status}}', NAME).stdout.trim()
      if (status === 'healthy') return
      assert.notEqual(status, 'unhealthy', 'the container turned unhealthy')
      await sleep(1500)
    }
    assert.fail('the container did not become healthy in 60 s')
  })

  after(() => {
    docker('rm', '-f', NAME)
    docker('rmi', '-f', TAG)
  })

  test('runs as a non-root user and answers /healthz', async () => {
    assert.equal(docker('exec', NAME, 'id', '-u').stdout.trim(), '1000')
    const res = await fetch(`http://localhost:${port}/healthz`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'ok')
  })

  test('an invalid frame on the device leg closes the socket with policy 1008 and no reason', async () => {
    const ws = new WebSocket(`ws://localhost:${port}/v1/device`, WS_SUBPROTOCOL)
    const hello = await new Promise<Buffer>((ok, bad) => {
      ws.once('message', d => ok(d as Buffer))
      ws.once('error', bad)
    })
    assert.ok(hello.length > 0, 'the relay opens with R_HELLO')
    const closed = new Promise<{ code: number, reason: string }>(ok => ws.once('close', (code, reason) => ok({ code, reason: reason.toString() })))
    ws.send(new Uint8Array([0xff, 0x00, 0x01]))
    assert.deepEqual(await closed, { code: 1008, reason: '' })
  })

  test('logs go to stdout as JSON lines, with the listening line first', () => {
    const logs = docker('logs', NAME).stdout.trim().split('\n')
    const first = JSON.parse(logs[0] ?? '{}') as { event?: string }
    assert.equal(first.event, 'relay.listening')
  })
})
