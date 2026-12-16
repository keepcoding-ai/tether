// The static server of the built client (remote/web/serve.mjs): serves a file with its type and headers, never leaves the folder.
import assert from 'node:assert/strict'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
// @ts-expect-error a plain .mjs module, with no types
import { createWebServer, publishedPath } from '../../remote/web/serve.mjs'

interface Got { status: number; headers: Record<string, string | string[] | undefined>; body: string }

describe('the static server of the built client', () => {
  let base = ''
  let port = 0
  let stop: () => Promise<void> = async () => undefined

  before(async () => {
    base = mkdtempSync(join(tmpdir(), 'tether-web-serve-'))
    const dist = join(base, 'dist')
    mkdirSync(join(dist, 'icons'), { recursive: true })
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>t</title>')
    writeFileSync(join(dist, 'app.js'), 'export {}')
    writeFileSync(join(dist, 'sw.js'), '// worker')
    writeFileSync(join(dist, 'release.json'), '{}')
    writeFileSync(join(dist, 'release.sig'), 'sig')
    writeFileSync(join(dist, 'manifest.webmanifest'), '{}')
    writeFileSync(join(dist, 'icons', 'icon.svg'), '<svg/>')
    writeFileSync(join(dist, 'apple-touch-icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeFileSync(join(dist, 'favicon.ico'), Buffer.from([0, 0, 1, 0]))
    writeFileSync(join(base, 'secret.txt'), 'outside the folder')
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const server = createWebServer(dist) as import('node:http').Server
    await new Promise<void>((r) => server.listen(0, 'localhost', r))
    port = (server.address() as AddressInfo).port
    stop = () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections() })
  })
  after(async () => { await stop(); rmSync(base, { recursive: true, force: true }) })

  // The raw path goes as it is: the client does not tidy `..` away, as a browser would.
  const get = (path: string, method = 'GET'): Promise<Got> => new Promise((resolve, reject) => {
    const req = request({ host: 'localhost', port, path, method }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })

  test('serves a file with its type and the security headers, and the root is index.html', async () => {
    const js = await get('/app.js')
    assert.equal(js.status, 200)
    assert.equal(js.body, 'export {}')
    assert.equal(js.headers['content-type'], 'text/javascript; charset=utf-8')
    assert.equal(js.headers['content-security-policy'], "frame-ancestors 'none'")
    assert.equal(js.headers['x-content-type-options'], 'nosniff')
    assert.equal(js.headers['referrer-policy'], 'no-referrer')
    const root = await get('/?c=c_abc')
    assert.equal(root.status, 200)
    assert.match(root.body, /<title>t<\/title>/)
    assert.equal((await get('/manifest.webmanifest')).headers['content-type'], 'application/manifest+json')
    assert.equal((await get('/icons/icon.svg')).headers['content-type'], 'image/svg+xml')
    // The files iOS and the browsers ask for at the root.
    assert.equal((await get('/apple-touch-icon.png')).headers['content-type'], 'image/png')
    assert.equal((await get('/favicon.ico')).headers['content-type'], 'image/x-icon')
  })

  test('the files whose version is read afresh are no-cache; the others may rest a minute', async () => {
    for (const f of ['/sw.js', '/release.json', '/release.sig', '/index.html', '/']) assert.equal((await get(f)).headers['cache-control'], 'no-cache', f)
    assert.notEqual((await get('/app.js')).headers['cache-control'], 'no-cache')
  })

  test('refuses a way out of the folder, spelled any way', async () => {
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/icons/../../secret.txt', '/..%5csecret.txt', '/%5c..%5csecret.txt', '/%00', '/%zz']) {
      const r = await get(p)
      assert.equal(r.status, 404, p)
      assert.ok(!r.body.includes('outside the folder'), p)
      assert.equal(r.headers['x-content-type-options'], 'nosniff', 'the refusal carries the headers too')
    }
  })

  test('no directory listing, no unknown file, and only GET and HEAD', async () => {
    assert.equal((await get('/icons')).status, 404)
    assert.equal((await get('/icons/')).status, 404)
    assert.equal((await get('/nothing.js')).status, 404)
    const head = await get('/app.js', 'HEAD')
    assert.equal(head.status, 200)
    assert.equal(head.body, '')
    const post = await get('/app.js', 'POST')
    assert.equal(post.status, 405)
  })

  test('the pure path rule', () => {
    assert.equal(publishedPath('/'), 'index.html')
    assert.equal(publishedPath('/icons/icon.svg?x=1#y'), 'icons/icon.svg')
    assert.equal(publishedPath('/a/../b'), undefined)
    assert.equal(publishedPath('app.js'), undefined)
  })
})
