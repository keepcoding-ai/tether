// The workflow of an issue (workflow-rules.ts, daemon/workflows.ts, ops.ts, verbs.ts, read-view.ts): the rules r1, r2… copied
// from a shared model (never followed live), the owner's deviations (always with why), the shared files and their removal (a move,
// never a delete), who is told, and what a read says. The record is real, in a temporary home; slots and delivery are fakes.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createNotifier, type DeliveryPort } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { ARGS, ItemsDoc, Wf } from '../../extensions/issues/schema.ts'
import { diffFromBase, parseRules, parseWf, wfText } from '../../extensions/issues/workflow-rules.ts'
import { openIssuesStore, openWorkflows, TRAVELS } from './issues-record.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]
const ANA = { id: 'a1', name: 'ana' }
const BIA = { id: 'b1', name: 'bia' }
const GUGA = { id: 'user', name: 'Guga' }

function fakeDelivery() {
  const queue = new Map<string, { slot: string; body: string }>()
  let n = 0
  const receipt = (id: string, slotId: string): DeliveryReceipt => ({ id, slotId, state: 'queued', at: '' })
  const port: DeliveryPort = {
    async deliver(slotId, msg: DeliveryMessage) { const id = `r${++n}`; queue.set(id, { slot: slotId, body: msg.body }); return receipt(id, slotId) },
    pending: (slotId) => [...queue].filter(([, w]) => w.slot === slotId).map(([id]) => receipt(id, slotId)),
    cancel: (id) => queue.delete(id),
  }
  return { port, waiting: (slotId: string) => [...queue.values()].filter((w) => w.slot === slotId).map((w) => w.body) }
}

/** A real store and shared folder in `home`; `reads` counts the reads of files of the shared folder. */
async function bench() {
  const dir = await mkdtemp(join(tmpdir(), 'tether-issues-workflow-'))
  homes.push(dir)
  const reads = { workflows: 0, closed: 0 }
  const io: DaemonIo = { ...fsIo, tryReadText: (p) => { if (p.includes('workflows')) reads.workflows++; if (p.endsWith('closed.json')) reads.closed++; return fsIo.tryReadText(p) } }
  let n = 0
  const delivery = fakeDelivery()
  const notifier = createNotifier(delivery.port, () => {})
  const random = (): string => (n++).toString(36).padStart(7, 'a')
  const store = openIssuesStore({ io, home: dir, random })
  const ctx: ops.IssuesCtx = {
    store, notifier, slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), workflows: openWorkflows({ io, home: dir, random }),
  }
  /** An issue of ana's. */
  const open = async (title: string, over: Partial<Parameters<typeof ops.createIssue>[2]> = {}) => (await ops.createIssue(ctx, ANA, { title, ...over })).summary
  const wf = (by: { id: string; name: string }, args: object) => ops.workflowOp(ctx, by, ARGS.workflow.parse(args))
  const doc = async (ref: string | number) => ops.readDocument(ctx, ref)
  const told = async (slotId: string) => { await notifier.settled(); return delivery.waiting(slotId) }
  return { ctx, home: dir, open, wf, doc, told, reads }
}

const DEPLOY = '# Deploy\nComo se faz um deploy aqui.\n- Rodar os testes antes\n- Avisar no canal\n- Conferir o log depois'
const verb = (name: string) => ISSUE_VERBS.find((v) => v.name === name)!

describe('the text of a workflow', () => {
  test('rules are lines; a bullet or a number before is dropped; the title line is not a rule', () => {
    assert.deepEqual(parseRules('# x\n- um\n2. dois\n  três  \n\n'), ['um', 'dois', 'três'])
  })
  test('parseWf reads name, line and rules; wfText gives the same back', () => {
    const w = parseWf(DEPLOY)
    assert.deepEqual(w, { name: 'Deploy', line: 'Como se faz um deploy aqui.', rules: ['Rodar os testes antes', 'Avisar no canal', 'Conferir o log depois'] })
    assert.deepEqual(parseWf(wfText(w)), w)
  })
  test('a text without name, or without rules, is refused with the way to write it', () => {
    assert.throws(() => parseWf('- só regra'), code('bad-workflow', /# nome/))
    assert.throws(() => parseWf('# X\nso a linha'), code('bad-workflow', /começando com "- "/))
  })
  test('the diff against the model counts rules added and taken', () => {
    assert.deepEqual(diffFromBase(['a', 'b', 'c'], ['a', 'c', 'd', 'e']), { more: 2, less: 1 })
    assert.deepEqual(diffFromBase(['a'], ['a']), { more: 0, less: 0 })
  })
})

describe('set: the rules of an issue', () => {
  test('ids come from the issue counter; a rule that stays keeps its id and a new one never reuses an old id', async () => {
    const { open, wf, doc } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a\nb\nc' })
    assert.deepEqual((await doc(s.number)).workflow!.map((r) => `${r.id}=${r.text}`), ['r1=a', 'r2=b', 'r3=c'])
    await wf(ANA, { op: 'set', issue: s.number, text: 'a\nc\nd' })
    assert.deepEqual((await doc(s.number)).workflow!.map((r) => `${r.id}=${r.text}`), ['r1=a', 'r3=c', 'r4=d'], 'r2 left and is not reused')
  })
  test('the same rules again change nothing', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a\nb' })
    const again = await wf(ANA, { op: 'set', issue: s.number, text: 'a\nb' })
    assert.equal(again.act!.acted, false)
  })
  test('a rule too long, and a set without text, are refused naming the field', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await assert.rejects(wf(ANA, { op: 'set', issue: s.number, text: 'x'.repeat(600) }), code('long-text', /regra/))
    await assert.rejects(wf(ANA, { op: 'set', issue: s.number }), code('bad-arg', /text/))
  })
  test('an issue file written before workflows still reads, with no rules', () => {
    const old = { version: 1, rev: 1, next: 2, updated: '2026-12-12T10:00:00.000Z', updatedBy: 'user', updatedByName: 'G', questions: [], plan: [], yours: [], deliverables: [] }
    const r = ItemsDoc.parse(old)
    assert.deepEqual([r.workflow, r.dev], [[], []])
  })
})

describe('who is told', () => {
  test('the person changing the rules tells the owner once, with the line "releia o workflow"; the owner changing them wakes nobody', async () => {
    const { open, wf, told } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a' })
    assert.deepEqual(await told('a1'), [], 'its own edit does not wake it')
    await wf(GUGA, { op: 'set', issue: s.number, text: 'a\nb' })
    const lines = await told('a1')
    assert.equal(lines.length, 1)
    assert.match(lines[0]!, /#1 "Deploy".*Guga mudou o workflow; releia o workflow/)
  })
  test('applying or saving from the issue by the person tells the owner too', async () => {
    const { open, wf, told } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(GUGA, { op: 'apply', issue: s.number, shared: 'deploy' })
    assert.equal((await told('a1')).length, 1)
    await wf(GUGA, { op: 'save', issue: s.number, name: 'Deploy 2' })
    const after = await told('a1')
    assert.ok(after.some((l) => /releia o workflow/.test(l)))
  })
})

describe('shared workflows', () => {
  test('save from text creates, then the same name (case and accents folded) updates; another id with the name is refused', async () => {
    const { wf } = await bench()
    const a = await wf(ANA, { op: 'save', text: DEPLOY })
    assert.equal(a.data.created, true)
    const b = await wf(ANA, { op: 'save', text: '# DEPLOY\nnova linha\n- só uma' })
    assert.equal(b.data.created, false)
    assert.equal((b.data.workflow as { id: string }).id, (a.data.workflow as { id: string }).id)
    await wf(ANA, { op: 'save', text: '# Café\n- x' })
    await assert.rejects(wf(ANA, { op: 'save', shared: (a.data.workflow as { id: string }).id, text: '# cafe\n- y' }), code('name-taken', /outro nome/))
  })
  test('list and read answer short lines, and read gives the text form and the link', async () => {
    const { wf } = await bench()
    const a = await wf(ANA, { op: 'save', text: DEPLOY })
    const list = await wf(ANA, { op: 'list' })
    assert.match(list.text!, /^Deploy \(w_\w+\) · Como se faz um deploy aqui\. · 3 regras$/)
    const read = await wf(ANA, { op: 'read', shared: 'deploy' })
    assert.match(read.text!, /^# Deploy\nComo se faz/)
    assert.match(read.text!, new RegExp(`tether://workflow/${(a.data.workflow as { id: string }).id}`))
    await assert.rejects(wf(ANA, { op: 'read', shared: 'nao existe' }), code('no-workflow', /op list/))
  })
  test('remove moves the file to .removed, never deletes; the issue keeps its rules and the read says the model is gone', async () => {
    const { open, wf, doc, ctx, home } = await bench()
    const s = await open('Deploy')
    const saved = await wf(ANA, { op: 'save', text: DEPLOY })
    const id = (saved.data.workflow as { id: string }).id
    await wf(ANA, { op: 'apply', issue: s.number, shared: id })
    await wf(ANA, { op: 'remove', shared: 'Deploy' })
    if (!TRAVELS) {
      assert.equal(await fsIo.exists(join(home, 'issues', 'workflows', `${id}.json`)), false)
      const removed = await fsIo.readdir(join(home, 'issues', 'workflows', '.removed'))
      assert.equal(removed.length, 1)
    }
    assert.equal((await wf(ANA, { op: 'list' })).text, '(nenhum workflow compartilhado)')
    const d = await doc(s.number)
    assert.equal(d.workflow!.length, 3)
    assert.match((await ops.readExtras(ctx, d.summary, d)).model!, /modelo Deploy, já apagado/)
  })
  test('list filters by the shared workflow an issue follows, open and closed; the closed ones are read only when asked', async () => {
    const { open, wf, ctx, reads } = await bench()
    const id = (await wf(ANA, { op: 'save', text: DEPLOY })).data.workflow as { id: string }
    const a = await open('segue aberta')
    const b = await open('segue fechada')
    await open('sem fluxo')
    await wf(ANA, { op: 'apply', issue: a.number, shared: id.id })
    await wf(ANA, { op: 'apply', issue: b.number, shared: id.id })
    await ops.close(ctx, GUGA, { issue: b.number })
    const numbers = (p: { issues: { number: number }[] }): number[] => p.issues.map((s) => s.number).sort()
    reads.closed = 0
    assert.deepEqual(numbers(await ops.listIssues(ctx, ARGS.list.parse({ workflow: id.id }))), [a.number], 'open only by default')
    assert.deepEqual(numbers(await ops.listIssues(ctx, ARGS.list.parse({ workflow: id.id, closed: true }))), [a.number, b.number].sort())
    assert.deepEqual(numbers(await ops.listIssues(ctx, ARGS.list.parse({ workflow: id.id, stage: ['closed'] }))), [b.number])
    assert.deepEqual(numbers(await ops.listIssues(ctx, ARGS.list.parse({ workflow: 'nenhum', closed: true }))), [])
  })
  test('one event per write: a save (create or update) emits one, a remove emits one with removed', async () => {
    const events: object[] = []
    const dir = await mkdtemp(join(tmpdir(), 'tether-issues-workflow-'))
    homes.push(dir)
    const w = openWorkflows({ io: fsIo, home: dir, onChange: (e) => { events.push(e) } })
    const a = await w.save({ name: 'Deploy', line: '', rules: ['x'] }, { id: 'u', name: 'ana' } as never)
    assert.deepEqual(events, [{ workflow: a.workflow.id }])
    await w.save({ id: a.workflow.id, name: 'Deploy', line: 'l', rules: ['y'] }, { id: 'u', name: 'ana' } as never)
    assert.equal(events.length, 2)
    await w.remove(a.workflow.id)
    assert.deepEqual(events.slice(2), [{ workflow: a.workflow.id, removed: true }])
    await w.list()
    await assert.rejects(w.get('nao existe'))
    assert.equal(events.length, 3, 'reads and refusals emit nothing')
  })
  test('nothing of the shared folder is read until a workflow op asks (creating and reading issues, none)', async () => {
    const { open, doc, reads } = await bench()
    const s = await open('Deploy')
    await doc(s.number)
    assert.equal(reads.workflows, 0)
  })
})

describe('apply with merge (Juntar)', () => {
  const OTHER = '# Revisão\n- Avisar no canal\n- Pedir revisão'
  test('adds only the missing rules, keeps the old ones, lists both origins and says how many it added', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(ANA, { op: 'save', text: OTHER })
    await wf(ANA, { op: 'set', issue: s.number, text: 'minha regra' })
    await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy', merge: true })
    const r = await wf(ANA, { op: 'apply', issue: s.number, shared: 'Revisão', merge: true })
    assert.equal(r.data.added, 1)
    const d = await doc(s.number)
    assert.deepEqual(d.workflow!.map((x) => x.text), ['minha regra', 'Rodar os testes antes', 'Avisar no canal', 'Conferir o log depois', 'Pedir revisão'])
    assert.deepEqual(d.wf!.fromName, ['Deploy', 'Revisão'])
    assert.equal(d.wf!.from!.length, 2)
    assert.match((await ops.readExtras(ctx, d.summary, d)).model!, /^modelo Deploy e Revisão\. Mudou aqui: 1 a mais, 0 a menos$/)
    const text = (await verb('workflow').run(ctx, ANA, { op: 'apply', issue: s.number, shared: 'Revisão', merge: true } as never)).text
    assert.match(text, /já tem essas regras/)
  })
  test('the verb answer says how many were added', async () => {
    const { open, wf, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    const text = (await verb('workflow').run(ctx, ANA, { op: 'apply', issue: s.number, shared: 'deploy', merge: true } as never)).text
    assert.match(text, /Juntou 3 regras/)
  })
  test('an issue that already has the rules answers so and changes nothing (rev kept)', async () => {
    const { open, wf, doc } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy' })
    const rev = (await doc(s.number)).rev
    for (const merge of [false, true]) {
      const r = await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy', merge })
      assert.equal(r.act, undefined)
      assert.match(r.text!, /a issue já tem essas regras/)
    }
    assert.equal((await doc(s.number)).rev, rev)
  })
  test('merge outside apply is refused naming the cause', async () => {
    const { wf } = await bench()
    await assert.rejects(wf(ANA, { op: 'list', merge: true }), code('bad-arg', /merge só vale em apply/))
  })
  test('a file written with one string as origin still reads as a one-item list', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy' })
    const old = { from: 'w_xxxxxxx', fromName: 'Antigo', base: ['a'] }
    assert.equal(Wf.parse(old).from, 'w_xxxxxxx')
    const d = await doc(s.number)
    const words = (await ops.readExtras(ctx, d.summary, { wf: old as never, workflow: [{ text: 'a' }] })).model
    // A workflow that travels and is not here may still come.
    assert.match(words!, TRAVELS ? /^modelo Antigo \(ainda não chegou nesta máquina\)\. igual ao modelo$/ : /^modelo Antigo, já apagado\. igual ao modelo$/)
  })
})

describe('apply: a copy, not a link', () => {
  test('copies the rules with their origin; changing the shared one afterwards does not touch the issue', async () => {
    const { open, wf, doc } = await bench()
    const s = await open('Deploy')
    const saved = await wf(ANA, { op: 'save', text: DEPLOY })
    const r = await wf(ANA, { op: 'apply', issue: s.number, shared: 'Deploy' })
    assert.equal(r.data.replaced, 0)
    const d = await doc(s.number)
    assert.deepEqual(d.workflow!.map((x) => x.text), ['Rodar os testes antes', 'Avisar no canal', 'Conferir o log depois'])
    assert.deepEqual(d.wf!.fromName, ['Deploy'])
    assert.deepEqual(d.wf!.from, [(saved.data.workflow as { id: string }).id])
    await wf(ANA, { op: 'save', text: '# Deploy\n- outra regra' })
    assert.equal((await doc(s.number)).workflow!.length, 3, 'the issue kept its copy')
  })
  test('on an issue that already has rules the answer says it replaced them', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'velha 1\nvelha 2' })
    await wf(ANA, { op: 'save', text: DEPLOY })
    const r = await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy' })
    assert.equal(r.data.replaced, 2)
    assert.match(r.act!.entries[0]!.text, /no lugar das 2 regras/)
  })
  test('the read says the model, and "Mudou aqui: N a mais, M a menos" from base against the rules now', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy' })
    await wf(ANA, { op: 'set', issue: s.number, text: 'Rodar os testes antes\nAvisar no canal\nPedir revisão\nFechar o chamado' })
    const d = await doc(s.number)
    const model = (await ops.readExtras(ctx, d.summary, d)).model
    assert.equal(model, 'modelo Deploy. Mudou aqui: 2 a mais, 1 a menos')
    const text = (await verb('read').run(ctx, ANA, { issue: s.number } as never)).text
    assert.match(text, /Workflow: 4 regras, 0 desvios · modelo Deploy\. Mudou aqui: 2 a mais, 1 a menos\n  r1 Rodar os testes antes/)
  })
  test('an unknown name is refused naming the cause and the next step', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await assert.rejects(wf(ANA, { op: 'apply', issue: s.number, shared: 'fantasma' }), code('no-workflow', /fantasma.*op list/))
  })
})

describe('save from an issue', () => {
  test('the rules become a shared workflow and the issue follows it (from = the new id)', async () => {
    const { open, wf, doc } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a\nb' })
    const r = await wf(ANA, { op: 'save', issue: s.number, name: 'Meu fluxo', line: 'para o que eu faço' })
    assert.equal(r.data.created, true)
    const d = await doc(s.number)
    assert.deepEqual(d.wf!.from, [r.data.workflow])
    assert.deepEqual(d.wf!.base, ['a', 'b'])
    assert.equal((await wf(ANA, { op: 'read', shared: 'meu fluxo' })).text!.split('\n')[1], 'para o que eu faço')
  })
  test('an issue with no rules cannot be saved, and the refusal says what to do', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await assert.rejects(wf(ANA, { op: 'save', issue: s.number, name: 'x' }), code('bad-workflow', /op set/))
  })
})

describe('deviations', () => {
  test('the owner records it with why; it is counted in the read and never changes the rules', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'testar antes\navisar' })
    const r = await wf(ANA, { op: 'deviate', issue: s.number, rule: 'r1', text: 'testei depois', why: 'o ambiente caiu' })
    assert.equal(r.act!.items[0]!.id, 'dev3')
    assert.match(r.act!.entries[0]!.text, /fez diferente de r1: "testei depois", porque: o ambiente caiu/)
    const d = await doc(s.number)
    assert.equal(d.workflow!.length, 2)
    assert.equal(d.dev!.length, 1)
    assert.match((await verb('read').run(ctx, ANA, { issue: s.number } as never)).text, /Workflow: 2 regras, 1 desvio/)
  })
  test('without why, for a rule that does not exist, or by who is not the owner: refused with the cause', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'testar antes' })
    await assert.rejects(wf(ANA, { op: 'deviate', issue: s.number, text: 'x' }), code('bad-arg', /why/))
    await assert.rejects(wf(ANA, { op: 'deviate', issue: s.number, rule: 'r9', text: 'x', why: 'y' }), code('no-item', /r9.*r1/))
    await assert.rejects(wf(BIA, { op: 'deviate', issue: s.number, text: 'x', why: 'y' }), code('not-owner', /ana/))
    await assert.rejects(wf(GUGA, { op: 'deviate', issue: s.number, text: 'x', why: 'y' }), code('not-owner'))
  })
})

describe('block on a rule and on a deviation', () => {
  test('the verb block works on r1 and dev2 like on a plan item, and read of the item brings it', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'testar antes' })
    await wf(ANA, { op: 'deviate', issue: s.number, rule: 'r1', text: 'testei depois', why: 'caiu' })
    await ops.setBlock(ctx, ANA, { issue: s.number, item: 'r1', text: '## Como\npasso a passo' })
    await ops.setBlock(ctx, ANA, { issue: s.number, item: 'dev2', text: 'o log' })
    const d = await doc(s.number)
    assert.equal(d.workflow![0]!.block, true)
    assert.equal(d.dev![0]!.block, true)
    assert.equal(await ops.blockOf(ctx, d, 'r1'), '## Como\npasso a passo')
    const text = (await verb('read').run(ctx, ANA, { issue: s.number, item: 'r1' } as never)).text
    assert.match(text, /r1 \[bloco\] testar antes/)
    assert.match(text, /Bloco de r1:\n## Como/)
    await ops.setBlock(ctx, ANA, { issue: s.number, item: 'r1', text: '' })
    assert.equal((await doc(s.number)).workflow![0]!.block, undefined)
  })
  test('the verb item refuses an r id and points to workflow', async () => {
    const { open, wf, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a' })
    await assert.rejects(ops.changeItems(ctx, ANA, { issue: s.number, ids: ['r1'], text: 'b' }), code('bad-arg', /verbo `workflow`/))
  })
})

describe('the pad: uses, bring, rename, duplicate', () => {
  const idOf = (r: { data: Record<string, unknown> }): string => (r.data.workflow as { id: string }).id
  type Use = { number: number; add: string[]; cut: string[]; owner?: string; froms: number; by?: string }

  test('list says how many open issues follow each model; no closed issue is read for it', async () => {
    const { open, wf, ctx, reads } = await bench()
    const m = idOf(await wf(ANA, { op: 'save', text: DEPLOY }))
    await wf(ANA, { op: 'save', text: '# Outro\n- x' })
    const a = await open('A'); const b = await open('B'); const c = await open('C')
    for (const s of [a, b, c]) await wf(ANA, { op: 'apply', issue: s.number, shared: m })
    await ops.close(ctx, GUGA, { issue: c.number })
    await ctx.store.flush()
    const before = reads.closed
    const r = await wf(ANA, { op: 'list' })
    assert.deepEqual((r.data.workflows as { name: string; uses: number }[]).map((w) => [w.name, w.uses]), [['Deploy', 2], ['Outro', 0]])
    assert.match(r.text!, /Deploy .* · 2 em uso/)
    assert.equal(reads.closed, before, 'list of workflows did not touch closed.json')
  })
  test('uses: the open ones with what each copy added and took, and the count of closed ones read from disk only now', async () => {
    const { open, wf, ctx, reads } = await bench()
    const m = idOf(await wf(ANA, { op: 'save', text: DEPLOY }))
    const a = await open('A'); const b = await open('B'); const c = await open('C')
    for (const s of [a, b, c]) await wf(ANA, { op: 'apply', issue: s.number, shared: m })
    await wf(ANA, { op: 'set', issue: a.number, text: 'Rodar os testes antes\nAvisar no canal\nPedir revisão' })
    await ops.close(ctx, GUGA, { issue: c.number })
    const before = reads.closed
    const r = await wf(ANA, { op: 'uses', shared: 'deploy' })
    if (!TRAVELS) assert.ok(reads.closed > before, 'the closed ones were read for this request')
    const open2 = r.data.open as Use[]
    assert.deepEqual(open2.map((u) => u.number).sort(), [a.number, b.number])
    const ua = open2.find((u) => u.number === a.number)!
    assert.deepEqual([ua.add, ua.cut, ua.owner], [['Pedir revisão'], ['Conferir o log depois'], 'a1'])
    assert.deepEqual(open2.find((u) => u.number === b.number)!.add, [])
    assert.equal(r.data.closed, 1)
    // The screen says who made the copy and whether "Trazer" can act (one model only): both come with each use.
    assert.deepEqual(open2.map((u) => [u.froms, u.by]), [[1, 'a1'], [1, 'a1']])
    await assert.rejects(wf(ANA, { op: 'uses' }), code('bad-arg', /shared/))
  })
  test('bring: the copy changes go to the model, the model is saved (one event) and the copy counts as equal; what entered the model meanwhile stays', async () => {
    const { open, wf, doc, ctx } = await bench()
    const m = idOf(await wf(ANA, { op: 'save', text: DEPLOY }))
    const s = await open('A')
    await wf(ANA, { op: 'apply', issue: s.number, shared: m })
    await wf(ANA, { op: 'set', issue: s.number, text: 'Rodar os testes antes\nPedir revisão\nAvisar no canal' })
    await wf(ANA, { op: 'save', text: '# Deploy\n- Rodar os testes antes\n- Avisar no canal\n- Conferir o log depois\n- Regra nova do modelo' })
    const r = await wf(ANA, { op: 'bring', issue: s.number })
    assert.deepEqual([r.data.added, r.data.removed], [1, 1])
    assert.deepEqual((await ctx.workflows!.get(m)).rules, ['Rodar os testes antes', 'Pedir revisão', 'Avisar no canal', 'Regra nova do modelo'])
    const d = await doc(s.number)
    assert.deepEqual(d.wf!.base, d.workflow!.map((x) => x.text))
    assert.deepEqual(d.wf!.from, [m])
    assert.match(r.act!.entries[0]!.text, /trouxe a mudança para o modelo "Deploy": pôs 1 regra e tirou 1 regra/)
    await assert.rejects(wf(ANA, { op: 'bring', issue: s.number }), code('bad-workflow', /não mudou nada.*workflow op set/))
  })
  test('bring is refused with cause and next step: no model, two models, model gone, closed issue', async () => {
    const { open, wf, ctx } = await bench()
    const m = idOf(await wf(ANA, { op: 'save', text: DEPLOY }))
    const o = idOf(await wf(ANA, { op: 'save', text: '# Outro\n- x' }))
    const none = await open('sem')
    await assert.rejects(wf(ANA, { op: 'bring', issue: none.number }), code('bad-workflow', /não segue nenhum modelo.*op save/))
    const two = await open('dois')
    await wf(ANA, { op: 'apply', issue: two.number, shared: m })
    await wf(ANA, { op: 'apply', issue: two.number, shared: o, merge: true })
    await wf(ANA, { op: 'set', issue: two.number, text: 'só uma' })
    await assert.rejects(wf(ANA, { op: 'bring', issue: two.number }), code('bad-workflow', /segue 2 modelos/))
    const gone = await open('sumiu')
    await wf(ANA, { op: 'apply', issue: gone.number, shared: o })
    await wf(ANA, { op: 'set', issue: gone.number, text: 'y' })
    await wf(ANA, { op: 'remove', shared: o })
    await assert.rejects(wf(ANA, { op: 'bring', issue: gone.number }), code('bad-workflow', /não existe mais.*op save/))
    const shut = await open('fechada')
    await wf(ANA, { op: 'apply', issue: shut.number, shared: m })
    await wf(ANA, { op: 'set', issue: shut.number, text: 'z' })
    await ops.close(ctx, GUGA, { issue: shut.number })
    await assert.rejects(wf(ANA, { op: 'bring', issue: shut.number }), code('bad-workflow', /fechada.*reopen/))
  })
  test('rename keeps the id and the rules; a name in use is refused', async () => {
    const { wf } = await bench()
    const m = idOf(await wf(ANA, { op: 'save', text: DEPLOY }))
    await wf(ANA, { op: 'save', text: '# Outro\n- x' })
    const r = await wf(ANA, { op: 'rename', shared: 'deploy', name: 'Deploy do site' })
    assert.equal(idOf(r), m)
    const read = await wf(ANA, { op: 'read', shared: m })
    assert.match(read.text!, /^# Deploy do site\n/)
    assert.equal((read.data.workflow as { rules: string[] }).rules.length, 3)
    await assert.rejects(wf(ANA, { op: 'rename', shared: m, name: 'outro' }), code('name-taken', /outro.*escolha outro nome/))
    await assert.rejects(wf(ANA, { op: 'rename', shared: m }), code('bad-arg', /name/))
  })
  test('duplicate makes a new id with "<name> (cópia)", numbered when taken, or with the given name', async () => {
    const { wf } = await bench()
    const m = idOf(await wf(ANA, { op: 'save', text: DEPLOY }))
    const c1 = await wf(ANA, { op: 'duplicate', shared: m })
    assert.notEqual(idOf(c1), m)
    assert.equal((c1.data.workflow as { name: string; rules: string[] }).name, 'Deploy (cópia)')
    assert.equal((c1.data.workflow as { rules: string[] }).rules.length, 3)
    assert.equal((await wf(ANA, { op: 'duplicate', shared: m })).data.workflow !== undefined, true)
    const names = ((await wf(ANA, { op: 'list' })).data.workflows as { name: string }[]).map((w) => w.name)
    assert.deepEqual(names, ['Deploy', 'Deploy (cópia 2)', 'Deploy (cópia)'].sort((a, b) => a.localeCompare(b)))
    assert.equal(((await wf(ANA, { op: 'duplicate', shared: m, name: 'Meu' })).data.workflow as { name: string }).name, 'Meu')
    await assert.rejects(wf(ANA, { op: 'duplicate', shared: m, name: 'meu' }), code('name-taken'))
  })
})

describe('the summary carries what the list of the pad needs', () => {
  test('askSince is the oldest thing waiting for the person; absent when nothing waits', async () => {
    const { open, ctx } = await bench()
    const s = await open('A')
    assert.equal(s.askSince, undefined)
    const q = await ops.ask(ctx, ANA, { issue: s.number, question: 'qual?' })
    assert.equal(q.summary.askSince, q.entries[0]!.at)
    await ops.ask(ctx, ANA, { issue: s.number, question: 'e agora?' })
    const listed = (await ops.listIssues(ctx, ARGS.list.parse({}))).issues[0]!
    assert.equal(listed.askSince, q.entries[0]!.at, 'the first question, not the last')
    assert.equal(listed.questions, 2)
  })
  test('a closed issue carries closedAt and the first line of the note as outcome; reopening drops it', async () => {
    const { open, ctx } = await bench()
    const s = await open('A')
    const c = await ops.close(ctx, GUGA, { issue: s.number, note: 'Aprovada por Guga\ncom ressalvas' })
    assert.equal(c.summary.outcome, 'Aprovada por Guga')
    assert.ok(c.summary.closedAt)
    const listed = (await ops.listIssues(ctx, ARGS.list.parse({ closed: true }))).issues[0]!
    assert.deepEqual([listed.outcome, listed.askSince], ['Aprovada por Guga', undefined])
    assert.equal((await ops.reopen(ctx, GUGA, { issue: s.number })).summary.outcome, undefined)
    const silent = await ops.close(ctx, GUGA, { issue: s.number })
    assert.equal(silent.summary.outcome, undefined)
  })
  test('wfFrom lists the models the rules came from; tags and updated were already there', async () => {
    const { open, wf, doc } = await bench()
    const m = ((await wf(ANA, { op: 'save', text: DEPLOY })).data.workflow as { id: string }).id
    const s = await open('A', { tags: ['x'] })
    assert.equal(s.wfFrom, undefined)
    await wf(ANA, { op: 'apply', issue: s.number, shared: m })
    const d = await doc(s.number)
    assert.deepEqual([d.summary.wfFrom, d.summary.tags], [[m], ['x']])
  })
})

describe('create with a workflow', () => {
  test('applies the shared one by name, in the same write as the creation', async () => {
    const { wf, open, doc } = await bench()
    await wf(ANA, { op: 'save', text: DEPLOY })
    const s = await open('Subir o site', { workflow: 'deploy' })
    const d = await doc(s.number)
    assert.equal(d.rev, 1)
    assert.equal(d.workflow!.length, 3)
    assert.deepEqual(d.wf!.fromName, ['Deploy'])
  })
  test('a name that is none refuses the creation and leaves no issue behind', async () => {
    const { open, ctx } = await bench()
    await assert.rejects(open('Subir', { workflow: 'fantasma' }), code('no-workflow'))
    assert.equal((await ops.listIssues(ctx, ARGS.list.parse({}))).total, 0)
  })
})
