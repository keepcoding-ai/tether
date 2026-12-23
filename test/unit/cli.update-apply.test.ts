// `tether update apply|rollback` only hands the app a link; `status` says where an apply is, from the state.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { cmdUpdate, formatUpdateStatus } from '../../src/cli/update.ts'
import { readUpdateState, updateStatePath, type UpdateState } from '../../src/update/state.ts'

const home = mkdtempSync(join(tmpdir(), 'tether-update-cli-apply-'))
after(() => rmSync(home, { recursive: true, force: true }))

test('apply and rollback open their link, write nothing and say the click is what applies', async () => {
  const links: string[] = []
  let out = ''
  const io = { home, out: (t: string) => { out += t }, openLink: async (u: string) => { links.push(u) } }
  assert.equal(await cmdUpdate(['apply'], io), 0)
  assert.equal(await cmdUpdate(['rollback'], io), 0)
  assert.deepEqual(links, ['tether://update/apply', 'tether://update/rollback'])
  assert.match(out, /seu clique/)
  assert.equal(await readUpdateState(updateStatePath(home)), undefined)
  await assert.rejects(cmdUpdate(['apply', '--now'], io), /a mais/)
  assert.equal(links.length, 2)
})

test('status says where the apply is', () => {
  const state: UpdateState = {
    v: 1, channel: 'stable', url: 'u', current: '0.1.0', result: { kind: 'available', version: '0.2.0' },
    apply: { root: 'R', from: '0.1.0', version: '0.2.0', mode: 'when-idle', step: 'waiting', waiting: ['Nina'], at: 't' },
  }
  assert.match(formatUpdateStatus(state), /aplicação:\s+0\.2\.0: aguardando Nina/)
  assert.match(formatUpdateStatus({ ...state, apply: { ...state.apply!, step: 'failed', error: { code: 'reverted', message: 'voltei' } } }), /revertida \(voltei\)/)
})
