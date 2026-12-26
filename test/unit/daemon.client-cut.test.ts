// The other end of the pipe goes away at any point of the handshake (tetherd or a host killed, or ending): `open` and `connect` reject,
// and nothing else is heard of it. An error of the socket that nobody listens to would take down the app or the CLI.
import assert from 'node:assert/strict'
import { createServer, type Server, type Socket } from 'node:net'
import { after, before, test } from 'node:test'
import { Worker } from 'node:worker_threads'
import { DaemonClient } from '../../src/daemon/client.ts'
import { encode, LineParser } from '../../src/daemon/ndjson.ts'
import { daemonProof, fillKeyFile, hostKeyPath, newNonce, pipeKeyPath, prepareKeyFile, type KeyScope } from '../../src/daemon/pipe-key.ts'
import { PROTOCOL_VERSION } from '../../src/daemon/protocol.ts'
import { HostClient } from '../../src/procd/client.ts'
import { PROCD_PROTOCOL_VERSION } from '../../src/procd/protocol.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const TIMES = 150
/** Where the server leaves: before the client's first write, before it reads anything, once it proved itself, or right after it accepted the client. */
type Cut = 'connected' | 'accepted' | 'proved' | 'welcomed'
const stray: string[] = []
const onStray = (e: unknown): void => { stray.push(String((e as Error)?.message ?? e)) }

let home: string
before(() => {
  home = tempHome()
  process.on('uncaughtException', onStray)
  process.on('unhandledRejection', onStray)
})
after(async () => {
  process.off('uncaughtException', onStray)
  process.off('unhandledRejection', onStray)
  await removeHome(home)
})

/** In a thread of its own: it is gone while this one is still to hear that it connected. */
async function serveApart(pipe: string): Promise<{ close(done: () => void): void }> {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    require('node:net').createServer((s) => { s.on('error', () => {}); s.destroy() }).listen(workerData, () => parentPort.postMessage('up'))
  `, { eval: true, workerData: pipe })
  await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })
  return { close: (done) => { void worker.terminate().then(done) } }
}
const hold = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); }

async function serve(pipe: string, key: Buffer, scope: KeyScope, v: number, cut: Cut): Promise<Server> {
  const server = createServer((s: Socket) => {
    s.on('error', () => {})
    if (cut === 'accepted') { s.destroy(); return }
    const lines = new LineParser()
    s.setEncoding('utf8')
    s.on('data', (chunk: string) => {
      for (const { value } of lines.push(chunk)) {
        if (value?.t === 'auth') {
          const nonce = newNonce()
          s.write(encode({ t: 'ok', id: 0, auth: { nonce, proof: daemonProof(key, String(value.nonce), nonce, scope) } }), () => { if (cut === 'proved') s.destroy() })
        } else s.write(encode({ t: 'ok', id: 0, hello: { v, pid: 1, version: '0' } }), () => { s.destroy() })
      }
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(pipe, resolve) })
  return server
}

const clients = [
  { name: 'DaemonClient.open', scope: 'tetherd', v: PROTOCOL_VERSION, go: (pipe: string) => DaemonClient.open(pipe, 'test', { home }) },
  { name: 'DaemonClient.connect', scope: 'tetherd', v: PROTOCOL_VERSION, go: (pipe: string) => DaemonClient.connect({ home, pipe, client: 'test', spawn: false }) },
  { name: 'HostClient.open', scope: 'tether-host', v: PROCD_PROTOCOL_VERSION, go: (pipe: string) => HostClient.open(pipe, 5_000, { home }) },
] as const

for (const { name, scope, v, go } of clients) for (const cut of ['connected', 'accepted', 'proved', 'welcomed'] as const) {
  test(`${name}, the other end gone once it ${cut}: it only ever rejects`, async () => {
    const pipe = uniquePipe(home)
    const path = scope === 'tetherd' ? pipeKeyPath(home) : hostKeyPath(home, pipe)
    const key = await fillKeyFile(path, await prepareKeyFile(home, path, () => {}))
    const server = cut === 'connected' ? await serveApart(pipe) : await serve(pipe, key, scope, v, cut)
    stray.length = 0
    let rejected = 0
    for (let i = 0; i < TIMES; i++) {
      const going: Promise<DaemonClient | HostClient> = go(pipe)
      if (cut === 'connected') hold(3)
      const client = await going.catch((e: unknown) => { assert.ok(e instanceof Error); rejected++; return undefined })
      if (!client) continue
      // Welcomed: it is a client, whose requests are refused once the pipe closed.
      await client.request({ t: 'list' } as never).then(() => assert.fail('nobody answers'), () => {})
      client.close()
    }
    await new Promise((r) => { setTimeout(r, 50) })
    await new Promise((r) => { server.close(() => r(undefined)) })
    assert.deepEqual([...new Set(stray)], [], `${stray.length} in ${TIMES}`)
    if (cut !== 'welcomed') assert.equal(rejected, TIMES)
  })
}
