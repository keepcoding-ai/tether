// The person's word about an issue straight to an agent, and the note a channel's speech gets for the owner of an open question it
// cites (daemon/talk.ts), over the real record in a temporary home and a fake delivery. The hook in the channels' own road is
// proven in ext.channels-fanout.test.ts.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/door/types.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { citedQuestions, digestNote, settleNote, withQuestionNotes } from '../../extensions/issues/daemon/talk.ts'
import { IssueError, issueUrl } from '../../extensions/issues/rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })
const slot = (slotId: string, name: string, over: object = {}): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running', ...over }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia'), slot('d1', 'morta', { status: 'exited' }), slot('s1', 'shell', { kind: 'shell' })]
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }
const refused = (code: string) => (e: unknown): boolean => e instanceof IssueError && e.code === code

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-discuss-'))
  homes.push(home)
  let n = 0
  const sent: { slot: string; msg: DeliveryMessage }[] = []
  const way = { tools: true, receipt: { state: 'inside' } as Partial<DeliveryReceipt> }
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort),
    notifier: { tell: () => {} },
    delivery: { deliver: async (slotId, msg) => { sent.push({ slot: slotId, msg }); return { id: 'r', slotId, at: '', ...way.receipt } as DeliveryReceipt }, hasTools: () => way.tools },
  }
  const { summary: { id } } = await ops.createIssue(ctx, GUGA, { title: 'Deploy', owner: 'ana' })
  await ops.ask(ctx, ANA, { issue: 1, question: 'qual porta?' })
  await ops.ask(ctx, ANA, { issue: 1, question: 'qual nome?' })
  await ops.resolve(ctx, GUGA, { issue: 1, item: 'q2', answer: 'loja' })
  // The ids of an issue come from one count: q1, q2, then the plan's p3.
  await ops.addPlan(ctx, ANA, { issue: 1, outline: 'um' })
  return { ctx, sent, way, id, q1: issueUrl(id, 'q1'), q2: issueUrl(id, 'q2'), p3: issueUrl(id, 'p3') }
}

describe('the note beside a cited question', () => {
  test('the owner of an open question gets one line under the citation; the rest of the speech stays', async () => {
    const { ctx, q1 } = await bench()
    const note = settleNote(1, 'q1', true)
    assert.match(note, /^\(do tether: .*q1.*issue #1.*issues_resolve.*não peça para a pessoa preencher a caixa\.\)$/)
    assert.equal(note.includes('\n'), false)
    assert.equal(await withQuestionNotes(ctx, 'a1', `${q1}\n\nvai na 8080`, true), `${q1}\n${note}\n\nvai na 8080`)
    assert.equal((await withQuestionNotes(ctx, 'a1', `${q1}\n${q1}`, true)).split(note).length, 2, 'once, cited twice')
  })

  test('without the tools it names the CLI too, with the order the verb takes', async () => {
    const { ctx, q1 } = await bench()
    assert.match(await withQuestionNotes(ctx, 'a1', q1, false), /issues_resolve.* ou node "\$TETHER_CLI" issues resolve 1 q1 "<o combinado>"/)
  })

  test('nobody else and nothing else: another agent, a question resolved, another kind of item, an issue that is not there', async () => {
    const { ctx, q1, q2, p3 } = await bench()
    for (const [agent, body] of [['b1', q1], ['a1', q2], ['a1', p3], ['a1', 'sobre a q1 da issue#1'], ['a1', 'tether://issue/i_zzzzzzz?item=q1'], ['a1', q1.replace('q1', 'q99')]] as const) {
      assert.equal(await withQuestionNotes(ctx, agent, body, true), body, `${agent}: ${body}`)
    }
  })
})

describe('the line of an aggregate notice', () => {
  test('names the open questions of the owner, once each, at most three and the rest as +N; one resolved meanwhile is not cited', async () => {
    const { ctx, id, q1, q2 } = await bench()
    for (const t of ['a', 'b', 'c', 'd']) await ops.ask(ctx, ANA, { issue: 1, question: `mais ${t}?` })
    // The ids come from one count: q1, q2, p3, then q4..q7. Open: q1 and q4..q7; q2 was resolved.
    const cites = [q1, q1, ...['q4', 'q5', 'q6', 'q7', 'q2'].map((i) => issueUrl(id, i))]
    assert.equal(citedQuestions(cites.join('\n')).length, 6, 'q1 once')
    const line = (await digestNote(ctx, 'a1', cites, true))!
    assert.equal(line, 'Nelas há pergunta aberta da sua issue: #1 q1, #1 q4, #1 q5 e +2. Quando combinarem, resolva você com issues_resolve; não peça para a pessoa preencher a caixa.')
    assert.equal(line.includes('q2'), false)
    assert.match((await digestNote(ctx, 'a1', [q1], false))!, /#1 q1\. .*issues_resolve \(ou node "\$TETHER_CLI" issues resolve <issue> <item> "<o combinado>"\);/)
    assert.equal(citedQuestions(`${q1} ${q1}`).length, 1, 'the same question cited twice is kept once')
  })

  test('nothing for another agent, a question resolved, other items, no citation', async () => {
    const { ctx, q1, q2, p3 } = await bench()
    assert.equal(await digestNote(ctx, 'b1', [q1], true), undefined)
    assert.equal(await digestNote(ctx, 'a1', [q2, p3], true), undefined)
    assert.equal(await digestNote(ctx, 'a1', [], true), undefined)
    assert.deepEqual(citedQuestions('sem link nenhum, só issue#1 q1'), [])
  })
})

describe('the person\'s word to an agent', () => {
  const discuss = Object.fromEntries(ISSUE_REQUESTS).discuss!

  test('goes signed by her, with the address under her words; the answer says what became of it', async () => {
    const { ctx, sent, way, id, p3 } = await bench()
    assert.deepEqual(await discuss(ctx, GUGA, { issue: id, item: 'p3', agent: 'b1', text: ' olha isso ' }), { agent: 'b1', name: 'bia', state: 'inside' })
    assert.deepEqual(sent, [{ slot: 'b1', msg: { kind: 'message', from: { name: 'Guga', id: 'user', role: 'user' }, body: `olha isso\n${p3}`, about: { kind: 'issue', id, open: { ns: 'issues', verb: 'read', args: { issue: id, item: 'p3' } } } } }])
    way.receipt = { state: 'typed', unsent: true }
    assert.deepEqual(await discuss(ctx, GUGA, { issue: id, agent: 'bia' }), { agent: 'b1', name: 'bia', state: 'typed', unsent: true })
    assert.equal(sent[1]!.msg.body, `Olha essa issue\n${issueUrl(id)}`)
  })

  test('to the owner, about an open question, it carries the same note', async () => {
    const { ctx, sent, id, q1 } = await bench()
    await discuss(ctx, GUGA, { issue: id, item: 'q1', agent: 'a1' })
    assert.equal(sent[0]!.msg.body, `Olha esse item\n${q1}\n${settleNote(1, 'q1', true)}`)
  })

  test('an agent that is not running, a shell, an item or an attachment that is not there are refused and nothing goes', async () => {
    const { ctx, sent, way, id } = await bench()
    for (const agent of ['d1', 's1', 'ninguém']) await assert.rejects(discuss(ctx, GUGA, { issue: id, agent }), refused('unknown-agent'))
    for (const item of ['p9', 'file:nada.pdf']) await assert.rejects(discuss(ctx, GUGA, { issue: id, agent: 'b1', item }), refused('no-item'))
    assert.deepEqual(sent, [])
    way.receipt = { state: 'dropped' }
    await assert.rejects(discuss(ctx, GUGA, { issue: id, agent: 'b1' }), refused('unknown-agent'))
  })
})
