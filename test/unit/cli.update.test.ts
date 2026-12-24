// `tether update status`: reads <home>/update/state.json and says it in Portuguese (or raw with --json). No request is made.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { USAGE } from '../../src/cli/main.ts'
import { cmdUpdate } from '../../src/cli/update.ts'
import { updateStatePath, writeUpdateState, type UpdateState } from '../../src/update/state.ts'

const homes: string[] = []
after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }) })

async function home(state?: UpdateState): Promise<string> {
  const h = mkdtempSync(join(tmpdir(), 'tether-update-cli-'))
  homes.push(h)
  if (state) await writeUpdateState(updateStatePath(h), state)
  return h
}

async function run(h: string, args: string[]) {
  let out = ''
  const code = await cmdUpdate(args, { out: t => { out += t }, home: h, now: Date.parse('2026-12-23T12:00:00.000Z') })
  return { code, out }
}

const state: UpdateState = {
  v: 1, channel: 'stable', url: 'https://example.invalid/stable.json', current: '0.1.0',
  lastCheck: '2026-12-23T11:00:00.000Z', lastSequence: 4,
  result: { kind: 'available', version: '0.2.0', notes: ['Aviso de versão nova'] },
}

describe('tether update status', () => {
  test('the current and the available version, when it checked and no error', async () => {
    const r = await run(await home(state), ['status'])
    assert.equal(r.code, 0)
    assert.match(r.out, /versão atual:\s+0\.1\.0/)
    assert.match(r.out, /disponível:\s+0\.2\.0/)
    assert.match(r.out, /há 60 min|há 1 h/)
    assert.match(r.out, /último erro:\s+nenhum/)
    assert.match(r.out, /Aviso de versão nova/)
    assert.match(r.out, /linha de instalação/)
  })
  test('the last error and why checks are off', async () => {
    const r = await run(await home({ ...state, result: { kind: 'unknown' }, disabled: 'sem chave', lastError: { code: 'signature', message: 'a assinatura não confere', at: state.lastCheck!, security: true } }), ['status'])
    assert.match(r.out, /desligada \(sem chave\)/)
    assert.match(r.out, /FALHA DE SEGURANÇA: a assinatura não confere/)
    assert.match(r.out, /ainda não se sabe/)
  })
  test('--json is the state as recorded; no state yet is null', async () => {
    assert.deepEqual(JSON.parse((await run(await home(state), ['status', '--json'])).out), state)
    const empty = await home()
    assert.equal(JSON.parse((await run(empty, ['status', '--json'])).out), null)
    assert.match((await run(empty, ['status'])).out, /ainda não checou/)
  })
  test('anything else is a usage error, and the help lists the command', async () => {
    const h = await home()
    await assert.rejects(run(h, []), /tether update status/)
    await assert.rejects(run(h, ['bogus']), /desconhecido/)
    assert.match(USAGE, /update status \[--json\]/)
  })
})
