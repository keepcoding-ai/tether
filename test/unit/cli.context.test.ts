// `tether context` (src/cli/context.ts) over a fake client: one slot by name, the batch paged to the end, --json.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { cmdContext } from '../../src/cli/context.ts'
import type { ContextAnswer } from '../../src/context/view.ts'

const g = (slotId: string, used?: number): ContextAnswer => ({
  slotId, engine: 'claude', ...(used === undefined ? { freshness: 'unknown' as const } : { usedTokens: used * 2000, windowTokens: 200_000, usedPercent: used, leftPercent: 100 - used, freshness: 'last-response' as const, ageSeconds: 5 }),
  source: 'statusline', rev: 1,
})

function fake(pages: ContextAnswer[][]) {
  const sent: Record<string, unknown>[] = []
  let closed = false
  const client = {
    request: async (body: Record<string, unknown>) => {
      sent.push(body)
      if (body.t === 'list') return { t: 'ok', id: 1, slots: [{ slotId: 'aaa111', name: 'Atrium' }, { slotId: 'bbb222', name: 'Kai' }] }
      if (body.slot) return { t: 'ok', id: 1, context: body.slot === 'aaa111' ? g('aaa111', 23.4) : null }
      const i = body.cursor === undefined ? 0 : Number(String(body.cursor).slice(1))
      return { t: 'ok', id: 1, contexts: { rev: 9, items: pages[i]!, ...(i + 1 < pages.length ? { next: `p${i + 1}` } : {}) } }
    },
    close: () => { closed = true },
  }
  return { client, sent, closed: () => closed }
}

async function run(args: string[], pages: ContextAnswer[][] = [[]]) {
  const f = fake(pages)
  let out = ''
  const code = await cmdContext(args, { out: (t) => { out += t }, connect: async () => f.client as never })
  return { code, out, sent: f.sent, closed: f.closed() }
}

describe('tether context', () => {
  test('one slot by name: the line; --json: the object; the client is closed', async () => {
    const r = await run(['Atrium'])
    assert.equal(r.code, 0)
    assert.match(r.out, /^contexto: 23,4% usado \(46\.800 de 200\.000 tokens\); dado da última resposta, há 5 s\n$/)
    assert.deepEqual(r.sent[1], { t: 'context', slot: 'aaa111' })
    assert.ok(r.closed)
    const j = await run(['aaa', '--json'])
    assert.equal(JSON.parse(j.out).usedPercent, 23.4)
    assert.match((await run(['Kai'])).out, /Kai: sem contexto/)
  })

  test('--all pages until the end and prints a table; --json has rev and every item', async () => {
    const pages = [[g('aaa111', 23.4)], [g('bbb222')]]
    const r = await run(['--all'], pages)
    assert.deepEqual(r.sent.slice(1), [{ t: 'context', all: true }, { t: 'context', all: true, cursor: 'p1' }])
    assert.match(r.out, /GUIA\s+MOTOR\s+MODELO\s+USADO/)
    assert.match(r.out, /Atrium\s+claude\s+-\s+23\.4%\s+-\s+5 s/)
    assert.match(r.out, /Kai\s+claude\s+-\s+-\s+-\s+sem dado/)
    const j = JSON.parse((await run(['--all', '--json'], pages)).out)
    assert.equal(j.rev, 9)
    assert.equal(j.items.length, 2)
  })

  test('no slot and no --all is a usage error; no tetherd is an error', async () => {
    await assert.rejects(run([]), /informe a guia ou --all/)
    await assert.rejects(cmdContext(['x'], { out: () => {}, connect: async () => undefined }), /tetherd parado/)
  })
})
