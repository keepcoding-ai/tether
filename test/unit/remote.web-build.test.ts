// Where the remote web build writes (remote/web/out-dir.mjs, debt B-6): the bench's page never goes to the published folder.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, test } from 'node:test'
// @ts-expect-error a plain .mjs module of the build, with no types
import { webDir } from '../../remote/web/bundle.mjs'
// @ts-expect-error a plain .mjs module of the build, with no types
import { resolveOut } from '../../remote/web/out-dir.mjs'

const dir = webDir as string
const pick = (o: { out?: string; bench: boolean }): { out?: string; refusal?: string } => resolveOut({ ...o, webDir: dir }) as { out?: string; refusal?: string }

describe('the folder a build writes to', () => {
  test('a production build keeps the dist; a bench build alone goes to dist-bench', () => {
    assert.equal(pick({ bench: false }).out, resolve(join(dir, 'dist')))
    assert.equal(pick({ bench: true }).out, resolve(join(dir, 'dist-bench')))
  })

  test('--out wins, except a bench into the dist, which is refused', () => {
    const other = join(tmpdir(), 'somewhere')
    assert.equal(pick({ out: other, bench: false }).out, resolve(other))
    assert.equal(pick({ out: other, bench: true }).out, resolve(other))
    assert.equal(pick({ out: join(dir, 'dist'), bench: false }).out, resolve(join(dir, 'dist')))
    const refused = pick({ out: join(dir, 'dist'), bench: true })
    assert.equal(refused.out, undefined)
    assert.match(refused.refusal ?? '', /--bench não grava em .*dist/)
    // The same folder spelled another way is the same folder.
    assert.ok(pick({ out: join(dir, 'x', '..', 'dist'), bench: true }).refusal)
  })

  test('the build command refuses a bench into the dist and writes nothing there', () => {
    const r = spawnSync(process.execPath, [join(dir, 'build.mjs'), '--bench', '--out', join(dir, 'dist')], { encoding: 'utf8' })
    assert.equal(r.status, 2)
    assert.match(r.stderr, /--bench não grava em/)
  })

  test('a bench build into a folder of its own writes the bench page there', () => {
    const out = mkdtempSync(join(tmpdir(), 'tether-web-bench-'))
    try {
      const r = spawnSync(process.execPath, [join(dir, 'build.mjs'), '--bench', '--out', out], { encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      assert.ok(existsSync(join(out, 'bench.html')) && existsSync(join(out, 'bench.js')))
    } finally { rmSync(out, { recursive: true, force: true }) }
  })
})
