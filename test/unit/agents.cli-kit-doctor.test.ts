// Agent CLI kit, doctor: install through the resolver, `--version` answered, and whether the tether hears the CLI's turns,
// with injected facts (no CLI is run).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkCliInstall, checkCliTurnReport, cliDoctor, type CliDoctorSpec } from '../../src/agents/cli-kit/doctor.ts'
import type { CliCommand } from '../../src/agents/cli-kit/index.ts'

const spec: CliDoctorSpec = { name: 'codewhale', label: 'CodeWhale', install: 'npm i -g codewhale', turnReport: { via: 'screen' } }
const found: CliCommand = { command: 'C:/n/node.exe', prefix: ['C:/n/node_modules/codewhale/bin/cw.js'], found: true, via: 'npm-shim' }
const missing: CliCommand = { command: 'codewhale', prefix: [], found: false, via: 'none' }

test('missing: AVISO when optional (default), ERRO when required', () => {
  const opt = checkCliInstall(spec, missing, undefined)
  assert.deepEqual([opt.level, opt.name], ['AVISO', 'CodeWhale'])
  assert.match(opt.hint!, /npm i -g codewhale/)
  assert.equal(checkCliInstall({ ...spec, optional: false }, missing, undefined).level, 'ERRO')
})

test('found: OK with the version and the script shown; no version is ERRO', () => {
  const ok = checkCliInstall(spec, found, 'codewhale 0.4.2\n')
  assert.deepEqual([ok.level, ok.detail], ['OK', '0.4.2 (C:/n/node_modules/codewhale/bin/cw.js)'])
  const bad = checkCliInstall(spec, found, 'error: boom')
  assert.equal(bad.level, 'ERRO')
  assert.match(bad.hint!, /--version/)
  assert.equal(checkCliInstall({ ...spec, parseVersion: (o) => /v(\d+)/.exec(o)?.[1] }, found, 'v7').detail, '7 (C:/n/node_modules/codewhale/bin/cw.js)')
})

test('turn report: the screen alone is an AVISO; a hook is OK', () => {
  assert.equal(checkCliTurnReport(spec).level, 'AVISO')
  const hooked = checkCliTurnReport({ ...spec, turnReport: { via: 'hooks', detail: 'Stop pelo config isolado' } })
  assert.deepEqual([hooked.level, hooked.detail], ['OK', 'hooks: Stop pelo config isolado'])
})

test('cliDoctor: resolves, runs the version through the command and its prefix, and only when found', async () => {
  const runs: string[][] = []
  const run = (c: string, a: string[]) => { runs.push([c, ...a]); return '1.2.3' }
  const [install, turn] = cliDoctor(spec, { resolve: async () => found, run })
  assert.equal((await install!()).level, 'OK')
  assert.deepEqual(runs, [['C:/n/node.exe', 'C:/n/node_modules/codewhale/bin/cw.js', '--version']])
  assert.equal((await turn!()).level, 'AVISO')
  const [gone] = cliDoctor(spec, { resolve: async () => missing, run })
  assert.equal((await gone!()).level, 'AVISO')
  assert.equal(runs.length, 1)
})
