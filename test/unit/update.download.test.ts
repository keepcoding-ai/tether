// The download of a manifest asset from a local HTTP server: interrupted and resumed by Range, wrong content, silence.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { downloadAsset, DownloadError, type DownloadOptions } from '../../src/update/download.ts'
import { partPath, trashDir } from '../../src/update/layout.ts'

const BYTES = randomBytes(300_000)
const SHA = createHash('sha256').update(BYTES).digest('hex')
const CUT = 100_000

type Handler = (req: IncomingMessage, res: ServerResponse) => void
let handler: Handler
const ranges: (string | undefined)[] = []
const server = createServer((req, res) => { ranges.push(req.headers.range); handler(req, res) })
let url = ''
const roots: string[] = []

before(async () => {
  await new Promise<void>(resolve => server.listen(0, 'localhost', resolve))
  url = `http://localhost:${(server.address() as AddressInfo).port}/tether.zip`
})
after(() => {
  server.closeAllConnections()
  server.close()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

/** Serves `body`, honouring `Range: bytes=n-`. */
const serve = (body: Buffer): Handler => (req, res) => {
  const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0)
  if (from === 0) res.writeHead(200, { 'content-length': body.length })
  else res.writeHead(206, { 'content-length': body.length - from, 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` })
  res.end(body.subarray(from))
}

function setup(next: Handler, over: Partial<DownloadOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tether-download-'))
  roots.push(root)
  handler = next
  ranges.length = 0
  const options: DownloadOptions = { root, version: '0.2.0', asset: { name: 'tether.zip', url, size: BYTES.length, sha256: SHA }, ...over }
  const part = partPath(root, '0.2.0')
  const seed = (bytes: Buffer): void => { mkdirSync(dirname(part), { recursive: true }); writeFileSync(part, bytes) }
  const trashed = (): number => { try { return readdirSync(trashDir(root)).length } catch { return 0 } }
  return { root, part, options, seed, trashed }
}

const code = (expected: string) => (e: unknown): boolean => e instanceof DownloadError && e.code === expected
/** Sends the first CUT bytes of a whole answer and then `then`. */
const half = (then: (res: ServerResponse) => void): Handler => (_req, res) => {
  res.writeHead(200, { 'content-length': BYTES.length })
  res.write(BYTES.subarray(0, CUT), () => setTimeout(() => then(res), 100))
}

describe('update download', () => {
  test('the asset lands in staging/<v>.part', async () => {
    const t = setup(serve(BYTES))
    assert.equal(await downloadAsset(t.options), t.part)
    assert.deepEqual(readFileSync(t.part), BYTES)
    assert.deepEqual(ranges, [undefined])
    await downloadAsset(t.options)
    assert.equal(ranges.length, 1, 'a complete file is not asked for again')
  })

  test('an interrupted download keeps the .part and resumes from the byte it stopped at', async () => {
    const t = setup(half(res => res.destroy()))
    await assert.rejects(downloadAsset(t.options), code('network'))
    const got = statSync(t.part).size
    assert.ok(got > 0 && got <= CUT, `${got} bytes kept`)
    handler = serve(BYTES)
    await downloadAsset(t.options)
    assert.deepEqual(ranges, [undefined, `bytes=${got}-`])
    assert.deepEqual(readFileSync(t.part), BYTES)
    assert.equal(t.trashed(), 0)
  })

  test('a server that ignores the range sends it all, and the file starts over', async () => {
    const t = setup((_req, res) => res.writeHead(200, { 'content-length': BYTES.length }).end(BYTES))
    t.seed(BYTES.subarray(0, CUT))
    await downloadAsset(t.options)
    assert.deepEqual(readFileSync(t.part), BYTES)
    assert.deepEqual(ranges, [`bytes=${CUT}-`])
  })

  test('a wrong hash is set aside and downloaded once more', async () => {
    const t = setup(serve(BYTES))
    t.seed(randomBytes(CUT))
    await downloadAsset(t.options)
    assert.deepEqual(readFileSync(t.part), BYTES)
    assert.deepEqual(ranges, [`bytes=${CUT}-`, undefined])
    assert.equal(t.trashed(), 1)
  })

  test('a wrong hash twice is an error and leaves no .part to resume', async () => {
    const t = setup(serve(randomBytes(BYTES.length)))
    await assert.rejects(downloadAsset(t.options), code('hash'))
    assert.equal(ranges.length, 2)
    assert.equal(t.trashed(), 2)
    assert.throws(() => statSync(t.part), { code: 'ENOENT' })
  })

  test('a file of another size is refused, whether the server says it or just sends it', async () => {
    for (const next of [serve(BYTES.subarray(1)), ((_req, res) => { res.writeHead(200); res.end(Buffer.concat([BYTES, BYTES])) }) as Handler]) {
      const t = setup(next)
      await assert.rejects(downloadAsset(t.options), code('hash'))
      assert.equal(ranges.length, 2)
    }
  })

  test('a server that goes silent times out and the .part stays', async () => {
    const t = setup(half(() => {}), { idleMs: 400 })
    await assert.rejects(downloadAsset(t.options), code('timeout'))
    assert.ok(statSync(t.part).size > 0)
    server.closeAllConnections()
  })

  test('an HTTP error keeps what was already downloaded', async () => {
    const t = setup((_req, res) => res.writeHead(503).end())
    t.seed(BYTES.subarray(0, CUT))
    await assert.rejects(downloadAsset(t.options), code('http'))
    assert.equal(statSync(t.part).size, CUT)
  })
})
