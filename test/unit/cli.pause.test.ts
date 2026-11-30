// `tether pause` (src/cli/pause.ts): ack, done and more ask the daemon as the slot of this run and never write the report
// file; nothing is taken as noted without the daemon's word. The daemons here are a fake client over the real verb registry,
// one of them with the verbs as the older daemon had them. The keys are fake.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { slotPauseReportPath } from '../../src/core/paths.ts'
import { cmdPause } from '../../src/cli/pause.ts'
import { verbsHelp } from '../../src/cli/verb.ts'
import { DaemonError, type DaemonClient } from '../../src/daemon/client.ts'
import { DoorError } from '../../src/daemon/door/port.ts'
import { SlotKeys } from '../../src/daemon/door/slot-key.ts'
import type { VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/door/types.ts'
import { VerbRegistry } from '../../src/daemon/door/verbs.ts'
import { newEntry, type PauseBatch } from '../../src/daemon/pause.ts'
import { readPauseFile } from '../../src/daemon/pause-read.ts'
import { writePauseFile } from '../../src/daemon/pause-sync.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

type Connect = () => Promise<DaemonClient | undefined>
const homes: string[] = []
async function run(home: string, args: string[], env: Record<string, string> = {}, connect: Connect = async () => undefined) {
  let out = ''
  let err = ''
  try {
    const code = await cmdPause(args, { out: (t) => { out += t }, err: (t) => { err += t }, env: { TETHER_HOME: home, ...env }, connect })
    return { code, out, err }
  } catch (e) {
    return { code: -1, out, err: (e as Error).message }
  }
}
function home(withBatch: boolean): string {
  const h = mkdtempSync(join(tmpdir(), 'tether-pause-'))
  homes.push(h)
  if (withBatch) {
    const now = new Date().toISOString()
    const batch: PauseBatch = { v: 1, id: 'b1', createdAt: now, state: 'pausing', entries: [newEntry('s1', 'claude', now)] }
    batch.entries[0]!.phrase = 'fechando o teste'
    writePauseFile(h, batch)
  }
  return h
}
after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }) })

/** A daemon with the pause verbs; `exits` is ['mcp'] in the older one. */
function daemon(opts: { exits?: ('mcp' | 'cli')[]; result?: VerbResult } = {}) {
  const keys = new SlotKeys()
  const reg = new VerbRegistry({ keys, stateOf: (slotId) => (slotId === 's1' ? { slotId, kind: 'claude', cwd: '.', folder: '.', status: 'running' } as SlotState : undefined) })
  const calls: { caller: VerbCaller; name: string; args: unknown }[] = []
  for (const name of ['ack', 'done', 'more']) {
    reg.register('pause', {
      ns: 'pause', name, description: name, help: name, input: { type: 'object', properties: {} }, ...(opts.exits ? { exits: opts.exits } : {}),
      run: (caller, args) => { calls.push({ caller, name, args }); return opts.result ?? { text: 'Anotado: pelo serviço.' } },
    } satisfies VerbContribution)
  }
  const refusals: { code: string; message: string }[] = []
  const requests: unknown[] = []
  let closed = 0
  const client = {
    request: async (req: { t: string }) => {
      requests.push(req)
      try {
        return { t: 'ok', ...(await (req.t === 'verb-list' ? reg.handleList : reg.handleRun)(req as never, { client: 'cli' })) }
      } catch (e) {
        const { code, message } = e as DoorError
        refusals.push({ code, message })
        throw new DaemonError(code, message)
      }
    },
    close: () => { closed++ },
  } as unknown as DaemonClient
  return { keys, calls, refusals, requests, client, connect: (async () => client) as Connect, closed: () => closed }
}

const ANSWERS: string[][] = [['ack', 'preparando'], ['done', 'parei no passo 3'], ['more', '5', 'ainda', 'testando']]
const KEY = 'chave-falsa-de-teste'
const ME = { TETHER_SLOT_ID: 's1', TETHER_SLOT_KEY: KEY }

/** Refused: not 0, nothing taken as noted, nothing in the file, no key shown. */
function refused(h: string, r: { code: number; out: string; err: string }, what: string): void {
  assert.notEqual(r.code, 0, what)
  assert.equal(r.out, '', what)
  assert.doesNotMatch(r.err, /Anotado/, what)
  assert.ok(!r.err.includes(KEY), `${what}: no key`)
  assert.equal(existsSync(slotPauseReportPath(h, 's1')), false, `${what}: nothing written`)
}

describe('tether pause: the answers go to the daemon', () => {
  test('each one is a verb of this slot with its key, shows the answer and writes no file', async () => {
    const h = home(true)
    const d = daemon()
    const key = d.keys.issue('s1')
    for (const args of ANSWERS) {
      const r = await run(h, args, { TETHER_SLOT_ID: 's1', TETHER_SLOT_KEY: key }, d.connect)
      assert.deepEqual([r.code, r.out, r.err], [0, 'Anotado: pelo serviço.\n', ''])
    }
    assert.deepEqual(d.calls.map((c) => [c.name, c.args, c.caller.slotId, c.caller.proven]), [
      ['ack', { text: 'preparando' }, 's1', true],
      ['done', { text: 'parei no passo 3' }, 's1', true],
      ['more', { minutes: 5, text: 'ainda testando' }, 's1', true],
    ])
    assert.equal(d.closed(), 3)
    assert.equal(existsSync(slotPauseReportPath(h, 's1')), false)
  })

  test('--slot is a usage error in the three, and nothing is asked', async () => {
    const h = home(true)
    const d = daemon()
    for (const args of ANSWERS) for (const slot of [['--slot', 's2'], ['--slot=s2'], ['--slot']]) {
      const r = await run(h, [...args, ...slot], ME, d.connect)
      assert.equal(r.code, -1)
      assert.match(r.err, /--slot/)
      assert.match(r.err, /própria guia/)
      refused(h, r, `${args[0]} ${slot.join(' ')}`)
    }
    assert.deepEqual(d.requests, [])
  })

  test('without the slot or its key it refuses and says it only answers from inside its own pane', async () => {
    const h = home(true)
    const d = daemon()
    for (const env of [{}, { TETHER_SLOT_ID: 's1' }, { TETHER_SLOT_KEY: KEY }, { TETHER_SLOT_ID: ' ', TETHER_SLOT_KEY: KEY }] as Record<string, string>[]) {
      for (const args of ANSWERS) {
        const r = await run(h, args, env, d.connect)
        refused(h, r, JSON.stringify(Object.keys(env)))
        assert.match(r.err, /dentro da própria guia/)
      }
    }
    assert.deepEqual(d.requests, [])
  })

  test('the daemon down, gone midway, unknown slot or refusing: nothing is taken as noted', async () => {
    const h = home(true)
    const gone = { request: async () => { throw new Error('conexão com o tetherd fechada') }, close: () => {} } as unknown as DaemonClient
    const no = daemon({ result: { text: 'Não há pausa em andamento: nada foi registrado.', isError: true } })
    for (const args of ANSWERS) {
      const down = await run(h, args, ME)
      refused(h, down, 'down')
      assert.match(down.err, /não foi possível responder agora/i)
      const lost = await run(h, args, ME, async () => gone)
      refused(h, lost, 'lost')
      assert.match(lost.err, /não confirmou/)
      refused(h, await run(h, args, { ...ME, TETHER_SLOT_ID: 's9' }, no.connect), 'unknown slot')
      const r = await run(h, args, ME, no.connect)
      refused(h, r, 'refused')
      assert.match(r.err, /Não há pausa em andamento/)
    }
  })

  test('an older daemon, whose verbs are MCP only, answers unknown-verb: the CLI says what to use and when it works again', async () => {
    const h = home(true)
    const old = daemon({ exits: ['mcp'] })
    for (const args of ANSWERS) {
      const r = await run(h, args, ME, old.connect)
      refused(h, r, 'older daemon')
      for (const tool of ['pause_ack', 'pause_done', 'pause_more']) assert.ok(r.err.includes(tool), tool)
      assert.match(r.err, /reiniciar/)
    }
    assert.deepEqual(old.refusals[1], { code: 'unknown-verb', message: 'não há o verbo pause done' })
    assert.deepEqual(old.calls, [])
  })

  test('the verbs do not show twice in the help: `tether pause` is the core command', async () => {
    assert.equal(await verbsHelp(daemon().connect), '')
  })
})

describe('tether pause: usage and status', () => {
  test('empty text, bad minutes and no reason are usage errors', async () => {
    const h = home(true)
    const d = daemon()
    const note = await run(h, ['done', '  '], ME, d.connect)
    assert.equal(note.code, -1)
    assert.match(note.err, /nota/)
    for (const m of ['0', '-1', '2.5', 'abc']) {
      const r = await run(h, ['more', m, 'x'], ME, d.connect)
      assert.equal(r.code, -1, m)
      assert.match(r.err, /minutos/)
    }
    const e = await run(h, ['more', '5', '  '], ME, d.connect)
    assert.equal(e.code, -1)
    assert.match(e.err, /motivo/)
    assert.deepEqual(d.requests, [])
    assert.doesNotMatch((await run(h, ['outra'], ME)).err, /--slot/)
  })
  test('status lists entries, json too', async () => {
    const h = home(true)
    const r = await run(h, ['status'])
    assert.equal(r.code, 0)
    assert.match(r.out, /s1/)
    assert.match(r.out, /Na fila/)
    assert.match(r.out, /fechando o teste/)
    const j = await run(h, ['status', '--json'])
    assert.equal(JSON.parse(j.out).id, 'b1')
    assert.match((await run(home(false), ['status'])).out, /Nenhuma pausa/)
  })
  test('status shows the deadline and extra time', async () => {
    const h = home(true)
    const at = new Date(2030, 0, 1, 9, 7).toISOString()
    const b = readPauseFile(h)!
    b.entries[0]!.state = 'preparing'
    b.entries[0]!.deadlineAt = at
    b.entries[0]!.more = { minutes: 5, at }
    writePauseFile(h, b)
    const r = await run(h, ['status'])
    assert.match(r.out, /prazo: 09:07/)
    assert.match(r.out, /mais tempo: 5 min/)
  })
  test('status says what is not confirmed, and apart from it whether there is a note', async () => {
    const h = home(true)
    const b = readPauseFile(h)!
    Object.assign(b.entries[0]!, { state: 'stopped-silent', unconfirmed: 'background', phrase: undefined })
    writePauseFile(h, b)
    const silent = (await run(h, ['status'])).out
    assert.match(silent, /Não deu para confirmar: não dá para saber se ainda há agentes ou comandos de fundo\n/)
    assert.match(silent, /Sem nota registrada\. Veja a conversa na guia\.\n/)
    Object.assign(b.entries[0]!, { state: 'stopped', unconfirmed: 'turn', note: 'parei no passo 3' })
    writePauseFile(h, b)
    const noted = (await run(h, ['status'])).out
    assert.match(noted, /Não deu para confirmar: a nota chegou, mas o fim do turno ainda não\n/)
    assert.match(noted, /nota: parei no passo 3/)
    assert.doesNotMatch(noted, /Sem nota/)
  })
  test('status of one that left the pause says why, and whether there is a note, as the screen does', async () => {
    const h = home(true)
    const b = readPauseFile(h)!
    Object.assign(b.entries[0]!, { state: 'resume-skipped', skipReason: 'Está dormindo. Acorde na própria guia.', phrase: undefined, note: undefined })
    writePauseFile(h, b)
    const bare = (await run(h, ['status'])).out
    assert.match(bare, /motivo: Está dormindo\. Acorde na própria guia\. Não está mais na pausa\.\n/)
    assert.match(bare, /Sem nota registrada\. Veja a conversa na guia\.\n/)
    Object.assign(b.entries[0]!, { note: 'parei no passo 3', skipReason: 'Retome na própria guia' })
    writePauseFile(h, b)
    const noted = (await run(h, ['status'])).out
    assert.match(noted, /motivo: Retome na própria guia\. Não está mais na pausa\.\n/)
    assert.match(noted, /nota: parei no passo 3/)
    assert.doesNotMatch(noted, /Sem nota/)
  })
})
