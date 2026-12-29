// The one table of remote operations is total (RR2.1; fio-spec 7.2 rules 2, 3, 6; plano §2 "Escopos"): every request type
// of the remote protocol has a line with its scope and presence class, every message type of the pipe is classified, and
// the gate decides by the table alone. Totality is checked twice: here at run time, and at compile time by the
// `@ts-expect-error` cases below (`npx tsc --noEmit -p .` fails if a table stops being total-by-type).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  EVT, OP_CODES, OP_TABLE, opByCode, OPS, PRESENCE, RANGE_SCOPES, RES_STATUS, SCOPE_FAMILIES, knownScopes,
  type EvtLine, type OpName, type OpRule, type Req,
} from '../../src/remote/index.ts'
import { EVENTS, RESULTS } from '../../src/remote/projection.ts'
import {
  EXT_READS, EXT_WRITES, extReadOf, extWriteOf, gate, gateEvent, PIPE_REACH,
  type ExtPair, type ExtReadLinesOf, type ExtReadOp, type ExtReadPair, type ExtRequestLinesOf, type ExtWriteLinesOf, type ExtWriteOp,
  type GateContext, type PipeReach, type PipeType,
} from '../../src/remoted/gate.ts'
import { DEFAULT_SCOPES } from '../../src/remoted/house.ts'
import { REMOTE_ACT_ARGS, REMOTE_EXT_PAIRS, REMOTE_INPUT_MAX, REMOTE_OBSERVE_ARGS, remoteMayAct, remoteMayObserve, remoteMayRequest } from '../../src/remoted/reach.ts'
import { isManageOp } from '../../src/remote/manage.ts'
import { ITEMS_READS } from '../../src/remote/afar/items.ts'
import { APP_ACT_FIELDS } from '../../src/remote/app-acts.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

// ---- compile-time totality: each of these lines must be a type error ------------------------------------------------

/** A request type added to the protocol (a name more than OP_CODES has today). */
type MoreOps = OpName | 'channels.archive'
type MorePipe = PipeType | 'new-request'
const { 'device.revoke': _dropped, ...tableWithoutOne } = OP_TABLE
const typeChecks = (): void => {
  // @ts-expect-error a new request type without a line in OP_TABLE does not compile
  const newOp: { readonly [K in MoreOps]: OpRule } = OP_TABLE
  // @ts-expect-error a table that loses the line of one request type does not compile
  const lostLine: { readonly [K in OpName]: OpRule } = tableWithoutOne
  // @ts-expect-error a line without a declared scope does not compile
  const noScope: OpRule = { presence: 'none', mutates: false, gesture: false, pipe: [] }
  // @ts-expect-error a new request type without a projector of its result does not compile
  const noProjector: { readonly [K in MoreOps]: (src: never) => unknown } = RESULTS
  // @ts-expect-error a new message type of the pipe without a classification does not compile
  const newPipe: { readonly [T in MorePipe]: PipeReach } = PIPE_REACH
  void [newOp, lostLine, noScope, noProjector, newPipe, _dropped]
}
void typeChecks

// The class `ext-read` is total both ways by type, for the reads and for the writes.
const { 'channels.page': _pagePair, ...pairsWithoutOne } = EXT_READS
const { 'channels.say': _sayPair, ...writesWithoutOne } = EXT_WRITES
type Line<M extends boolean, G extends boolean, S extends string, P extends string> = {
  readonly mutates: M; readonly gesture: G; readonly scope: S; readonly presence: P; readonly pipe: readonly ['ext-request']
}
/** Lines that emit ext-request and are neither a read nor a write (reach.ts extRequestReadsOrWrites refuses each). */
type GestureNoState = typeof OP_TABLE & { 'channels.ping': Line<false, true, 'channels', 'unlocked'> }
type SessionWrite = typeof OP_TABLE & { 'session.note': Line<true, true, 'session', 'unlocked'> }
type LockedWrite = typeof OP_TABLE & { 'channels.drop': Line<true, false, 'channels', 'none'> }
type AnyLines = { readonly [name: string]: { readonly mutates: boolean; readonly gesture: boolean; readonly scope: string; readonly presence: string; readonly pipe: readonly string[] } }
/** `true` when every line of T that emits ext-request is a read or a write (the guard of reach.ts, on any table). */
type ReadsOrWrites<T extends AnyLines> = [ExtRequestLinesOf<T>] extends [ExtReadLinesOf<T> | ExtWriteLinesOf<T>] ? true : false
const extReachChecks = (): void => {
  const real: ReadsOrWrites<typeof OP_TABLE> = true
  // @ts-expect-error a line that emits ext-request without a pair does not compile
  const lostPair: { readonly [K in ExtReadOp]: ExtReadPair } = pairsWithoutOne
  // @ts-expect-error a pair without a line that emits ext-request (here a line that writes by the table) does not compile
  const strayPair: { readonly [K in ExtReadOp]: ExtReadPair } = { ...EXT_READS, 'device.revoke': { ext: 'remote', name: 'device.revoke' } }
  // @ts-expect-error a write's pair among the reads does not compile: a pair is a read or a write by its line
  const writeAsRead: { readonly [K in ExtReadOp]: ExtReadPair } = { ...EXT_READS, 'channels.say': { ext: 'channels', name: 'say' } }
  // @ts-expect-error a write line without its pair does not compile
  const lostWrite: { readonly [K in ExtWriteOp]: ExtPair } = writesWithoutOne
  // @ts-expect-error a read's pair among the writes does not compile
  const readAsWrite: { readonly [K in ExtWriteOp]: ExtPair } = { ...EXT_WRITES, 'channels.page': { ext: 'channels', name: 'history' } }
  // @ts-expect-error a gesture that changes no state is neither a read nor a write
  const gesture: ReadsOrWrites<GestureNoState> = true
  // @ts-expect-error a write of the session family (what a locked session keeps) is no write line
  const session: ReadsOrWrites<SessionWrite> = true
  // @ts-expect-error a write a locked session could send (presence none) is no write line
  const locked: ReadsOrWrites<LockedWrite> = true
  void [real, lostPair, strayPair, writeAsRead, lostWrite, readAsWrite, gesture, session, locked, _pagePair, _sayPair]
}
void extReachChecks

// ---- run-time totality ---------------------------------------------------------------------------------------------

const ALL = new Set<string>(SCOPE_FAMILIES)
const ctx = (o: Partial<GateContext> = {}): GateContext => ({
  scopes: ALL, presence: PRESENCE.unlocked, elevUntilS: 2_000_000_000, freshPair: true, openedMs: 0, nowMs: 1_000, ...o,
})
const req = (op: number, o: Partial<Req> = {}): Req => ({ reqId: 1, op, actId: new Uint8Array(16), body: new Uint8Array(0), ...o })
const status = (v: ReturnType<typeof gate>): number => (v.ok ? RES_STATUS.ok : v.status)

/** The message types of the pipe, read from src/daemon/protocol.ts itself (the Request and Notice unions). */
function pipeTypesInProtocol(): string[] {
  const src = readFileSync(join(ROOT, 'src', 'daemon', 'protocol.ts'), 'utf8')
  const from = src.indexOf('export type Request =')
  const to = src.indexOf('export type ClientMessage')
  assert.ok(from > 0 && to > from, 'the unions of the pipe are where this test reads them')
  const unions = src.slice(from, to).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const members = unions.split('\n').filter(l => /^\s*\|/.test(l))
  const types = members.map(l => /^\s*\|\s*\{\s*t:\s*'([^']+)'/.exec(l)?.[1])
  assert.ok(types.every(t => t !== undefined), `every member of the unions is an object with a literal t: ${members.filter((_, i) => !types[i]).join(' / ')}`)
  return types as string[]
}

describe('the table of remote operations is total', () => {
  test('every request type of the protocol has exactly one line, and every line one projector of its result', () => {
    const names = Object.keys(OP_CODES).sort()
    assert.deepEqual(Object.keys(OP_TABLE).sort(), names)
    assert.deepEqual(Object.keys(RESULTS).sort(), names)
    assert.deepEqual(OPS.map(l => l.name).sort(), names)
    assert.equal(new Set(Object.values(OP_CODES)).size, names.length, 'codes are unique')
    for (const l of OPS) {
      assert.equal(opByCode(l.code), l)
      assert.ok(Number.isInteger(l.code) && l.code > 0 && l.code <= 0xffff, l.name)
      assert.ok(typeof l.scope === 'string' && l.scope.length > 0, `${l.name}: a declared scope`)
      assert.ok(['none', 'unlocked', 'window', 'per-act', 'fresh-pair'].includes(l.presence), `${l.name}: a presence class`)
      assert.ok(RANGE_SCOPES[l.code >>> 8]?.includes(l.scope), `${l.name}: scope ${l.scope} belongs to the range 0x${(l.code >>> 8).toString(16)}`)
      if (l.gesture) assert.equal(l.mutates, true, `${l.name}: a gesture changes state`)
      for (const t of l.pipe) {
        const reach = (PIPE_REACH as Record<string, PipeReach>)[t]
        // RR6 6.2: the terminal's lines (range 0x05) emit the class 'observe', and no other line does.
        // (the one read of an answer, RR6 6.4, is a pair of EXT_READS like any other)
        if (l.code >>> 8 === 0x05) assert.equal(reach, t === 'ext-request' ? 'ext-read' : 'observe', `${l.name} emits ${t}, which must be classified 'observe'`)
        else assert.ok(reach === 'op' || reach === 'ext-read', `${l.name} emits ${t}, which must be classified 'op' (or 'ext-read' for ext-request)`)
      }
    }
  })

  test('the scope families are those of the plan, and a device gets all of them at pairing', () => {
    assert.deepEqual([...SCOPE_FAMILIES], [
      'attention', 'channels', 'regency:read', 'manage:agents', 'manage:desks', 'manage:procs', 'manage:destructive',
      'peek:terminal:read', 'peek:terminal:write', 'peek:browser', 'peek:browser:person', 'chats', 'direct', 'direct:write', 'items', 'items:write',
    ])
    assert.deepEqual([...DEFAULT_SCOPES], [...SCOPE_FAMILIES])
    for (const l of OPS) assert.ok(l.scope === 'session' || ALL.has(l.scope), l.name)
    // The person's own browser tab is a scope no line asks: the portal hands it to tetherd with the photo (peek-browser.test).
    assert.deepEqual(OPS.filter(l => l.scope === 'peek:browser:person'), [])
    assert.ok(RANGE_SCOPES[0x05]!.includes('peek:browser:person'))
    assert.deepEqual(knownScopes(['peek:browser', 'root', 'attention', 7, 'attention']), ['attention', 'peek:browser'])
  })

  test('every event has a line with its scope and presence, and a projector of its body', () => {
    const lines: EvtLine[] = Object.values(EVT)
    assert.deepEqual(Object.keys(EVENTS).sort(), lines.map(l => l.name).sort())
    for (const l of lines) {
      assert.ok(RANGE_SCOPES[l.code >>> 8]?.includes(l.scope), l.name)
      assert.ok(l.presence === 'none' || l.presence === 'unlocked', l.name)
    }
  })

  test('every message type of the pipe is classified; a device reaches the pipe only through the reads of EXT_READS', () => {
    const inProtocol = pipeTypesInProtocol()
    assert.deepEqual(Object.keys(PIPE_REACH).sort(), [...new Set(inProtocol)].sort(), 'PIPE_REACH has one key per type of the pipe')
    const viaOps = Object.entries(PIPE_REACH as Record<string, PipeReach>).filter(([, r]) => r === 'op').map(([t]) => t).sort()
    const viaObserve = Object.entries(PIPE_REACH as Record<string, PipeReach>).filter(([, r]) => r === 'observe').map(([t]) => t).sort()
    assert.deepEqual([...new Set(OPS.flatMap(l => l.pipe))].filter(t => t !== 'ext-request' && !viaObserve.includes(t)).sort(), viaOps, "a type is 'op' exactly when some line emits it")
    assert.deepEqual([...new Set(OPS.filter(l => l.code >>> 8 === 0x05).flatMap(l => l.pipe))].filter(t => t !== 'ext-request').sort(), viaObserve, "a type is 'observe' exactly when a terminal line emits it")
    assert.deepEqual(Object.entries(PIPE_REACH).filter(([, r]) => r === 'ext-read').map(([t]) => t), ['ext-request'], "only ext-request is of the class 'ext-read'")
    for (const tunnel of ['verb', 'object-set', 'desk-map', 'habit', 'verb-list', 'typed', 'shutdown'])
      assert.equal(PIPE_REACH[tunnel as PipeType], 'never', `${tunnel}: no remote path`)
    // The screen afar reads the data one extension keeps on the desks, and only that one's.
    assert.deepEqual(REMOTE_ACT_ARGS['object-get'], { ext: ['for-agents'] })
  })
})

describe("the class 'ext-read': a read of an extension, listed by name", () => {
  const RESULT_OF = RESULTS as Record<string, { name: string }>

  test('the pairs are exactly the lines that emit ext-request: the reads in EXT_READS, the writes in EXT_WRITES, none in both', () => {
    const emitters = OPS.filter(l => l.pipe.includes('ext-request' as never)).map(l => l.name).sort()
    assert.deepEqual([...Object.keys(EXT_READS), ...Object.keys(EXT_WRITES)].sort(), emitters, 'one pair per line that emits ext-request, and no pair without one')
    assert.deepEqual(Object.keys(EXT_READS).filter(k => Object.hasOwn(EXT_WRITES, k)), [])
    assert.deepEqual(Object.keys(EXT_READS).sort(), [
      'boards.issues', 'boards.list', 'boards.more', 'boards.read', 'channels.file', 'channels.marks', 'channels.page', 'chats.list', 'create.options', 'digest.read',
      'direct.card', 'direct.close', 'direct.open', 'direct.read', 'efforts.activity', 'efforts.list', 'efforts.read', 'house.asks', 'house.labels', 'issues.activity', 'issues.list', 'issues.read',
      'notes.list', 'notes.read', 'peek.agent.last-answer', 'peek.browser.shot', 'regency.tree',
      'talk.asks', 'talk.controls', 'talk.list', 'talk.marks', 'talk.members', 'talk.page', 'talk.pins', 'talk.round', 'talk.soul', 'talk.soul-read', ...Object.keys(ITEMS_READS),
    ].sort())
    assert.deepEqual(Object.keys(EXT_WRITES).filter(n => n.startsWith('channels.')).sort(), [
      'channels.close', 'channels.create', 'channels.give', 'channels.join', 'channels.mute', 'channels.poll', 'channels.poll-close', 'channels.react',
      'channels.remove', 'channels.rename', 'channels.reopen', 'channels.say', 'channels.seen', 'channels.star', 'channels.unmute', 'channels.vote',
    ])
    // RR5 5.1: the rest are the gestures the app does, all of them the one pair `regency/act`, and (RR5 5.3) the agent and the
    // terminal tetherd creates alone, the pair `regency/create`.
    assert.deepEqual(Object.keys(EXT_WRITES).filter(n => !/^(channels|direct|talk|issues|boards|efforts|notes|items)\./.test(n)).sort(), [...Object.keys(APP_ACT_FIELDS), 'create.agent', 'create.agent-unrestricted', 'create.terminal', 'house.ask-answer'].sort())
    // Issues, boards and efforts from afar: the person's acts, each the extension's own request of the same name.
    assert.deepEqual(Object.fromEntries(Object.entries(EXT_WRITES).filter(([n]) => /^(issues|boards|efforts|notes)\./.test(n))), {
      'issues.set': { ext: 'issues', name: 'set' },
      'issues.resolve': { ext: 'issues', name: 'resolve' },
      'issues.approve': { ext: 'issues', name: 'approve' },
      'issues.return': { ext: 'issues', name: 'return' },
      'issues.close': { ext: 'issues', name: 'close' },
      'issues.reopen': { ext: 'issues', name: 'reopen' },
      'boards.act': { ext: 'boards', name: 'act' },
      'efforts.answer': { ext: 'efforts', name: 'answer' },
      'notes.write': { ext: 'note', name: 'write' },
    })
    // The Direto from afar: the person's text and her answer, the for-agents extension's own two writes.
    assert.deepEqual([EXT_WRITES['direct.send'], EXT_WRITES['direct.answer']], [{ ext: 'for-agents', name: 'direct.send' }, { ext: 'for-agents', name: 'direct.answer' }])
    assert.deepEqual([EXT_WRITES['create.agent'], EXT_WRITES['create.agent-unrestricted'], EXT_WRITES['create.terminal']], [{ ext: 'regency', name: 'create' }, { ext: 'regency', name: 'create' }, { ext: 'regency', name: 'create' }])
  })

  test('each act of the app changes state, is a gesture, needs an actId, a scope of management, a strict body; what destroys a proof per act', () => {
    for (const name of Object.keys(APP_ACT_FIELDS)) {
      const l = OPS.find(x => x.name === name)!
      assert.deepEqual(EXT_WRITES[name as keyof typeof EXT_WRITES], { ext: 'regency', name: 'act' }, name)
      assert.equal(l.mutates && l.gesture, true, name)
      assert.equal(l.code >>> 8, 0x04, `${name}: in the range of management`)
      assert.deepEqual(l.pipe, ['ext-request'], name)
      const fields = APP_ACT_FIELDS[name as keyof typeof APP_ACT_FIELDS] as { need: object; may?: object }
      assert.deepEqual([...l.body!].sort(), [...Object.keys(fields.need), ...Object.keys(fields.may ?? {})].sort(), `${name}: the body is the act's fields`)
      const destroys = ['desks.close', 'panes.close', 'closed.forget'].includes(name)
      assert.equal(l.scope === 'manage:destructive' && l.presence === 'per-act', destroys, `${name}: destructive only where it destroys`)
      if (name.startsWith('owners.')) assert.equal(l.scope, 'manage:agents', name)
      else if (!destroys) assert.equal(l.scope, 'manage:desks', name)
      // Giving power to an agent is the window (7.3); taking it away only lowers it.
      if (name === 'owners.give' || name === 'owners.return') assert.equal(l.presence, 'window', name)
      else if (!destroys) assert.equal(l.presence, 'unlocked', name)
      assert.notEqual(RESULT_OF[name]!.name, 'unbuilt', `${name}: a projector that can be called`)
    }
  })

  test('each write line changes state, needs an actId, the channels scope unlocked, has a strict body and a projector that builds', () => {
    for (const name of Object.keys(EXT_WRITES).filter(n => n.startsWith('channels.'))) {
      const l = OPS.find(x => x.name === name)!
      assert.equal(l.mutates, true, `${name}: a write`)
      // Closing a channel ends it for every member (RR5, fio-spec 18): destructive, with a proof per act.
      const closes = name === 'channels.close'
      assert.equal(l.scope, closes ? 'manage:destructive' : 'channels', name)
      assert.equal(l.presence, closes ? 'per-act' : 'unlocked', `${name}: fio-spec 7.3, talk needs the session unlocked`)
      assert.equal(l.code >>> 8, 0x02, `${name}: in the range of the channels`)
      assert.deepEqual(l.pipe, ['ext-request'], `${name}: a write emits nothing but its pair`)
      assert.ok(Array.isArray(l.body) && (l.body.includes('channel') || name === 'channels.create'), `${name}: a strict body naming its channel`)
      // Step 4.3: only a speech carries files (indexes of its own uploads, never paths).
      assert.equal(l.body!.includes('files'), name === 'channels.say', `${name}: files on the speech alone`)
      assert.notEqual(RESULT_OF[name]!.name, 'unbuilt', `${name}: a projector that can be called`)
      assert.equal(l.gesture, name !== 'channels.seen', `${name}: a gesture of the person, except the seen the screen sends by itself`)
    }
    assert.deepEqual(Object.fromEntries(Object.keys(EXT_WRITES).filter(n => n.startsWith('channels.')).map(n => [n, OP_CODES[n as OpName]])), {
      'channels.say': 0x0202, 'channels.react': 0x0203, 'channels.vote': 0x0204, 'channels.poll': 0x0205, 'channels.seen': 0x0206,
      'channels.create': 0x020a, 'channels.join': 0x020b, 'channels.remove': 0x020c, 'channels.mute': 0x020d, 'channels.unmute': 0x020e,
      'channels.close': 0x020f, 'channels.reopen': 0x0210, 'channels.poll-close': 0x0211, 'channels.star': 0x0212,
      'channels.rename': 0x0213,
      'channels.give': 0x0214,
    })
  })

  test('the read lines only read', () => {
    for (const name of Object.keys(EXT_READS)) {
      const l = OPS.find(x => x.name === name)!
      assert.equal(l.mutates, false, `${name}: a pair is a read`)
      assert.equal(l.gesture, false, `${name}: a read is no gesture`)
      assert.equal(l.presence, 'unlocked', `${name}: reads need the session unlocked`)
      assert.deepEqual(l.pipe, ['ext-request'], `${name}: a read emits nothing but its pair`)
      assert.ok(Array.isArray(l.body), `${name}: a strict body`)
      assert.notEqual(RESULT_OF[name]!.name, 'unbuilt', `${name}: a projector that can be called`)
    }
  })

  test('the pairs name the read requests of the daemon halves, and no write of theirs', () => {
    assert.deepEqual(EXT_READS, {
      'channels.marks': { ext: 'channels', name: 'marks' },
      'channels.page': { ext: 'channels', name: 'history' },
      'channels.file': { ext: 'channels', name: 'history' },
      'regency.tree': { ext: 'regency', name: 'tree.read' },
      'create.options': { ext: 'regency', name: 'create.options' },
      'peek.agent.last-answer': { ext: 'for-agents', name: 'last-answer' },
      'peek.browser.shot': { ext: 'regency', name: 'shot' },
      'chats.list': { ext: 'channels', name: 'marks' },
      'house.asks': { ext: 'core', name: 'ask:items' },
      'house.labels': { ext: 'regency', name: 'tree.read' },
      'direct.open': { ext: 'for-agents', name: 'direct.open' },
      'direct.close': { ext: 'for-agents', name: 'direct.close' },
      'direct.read': { ext: 'for-agents', name: 'direct.read' },
      'direct.card': { ext: 'for-agents', name: 'direct.card' },
      'issues.list': { ext: 'issues', name: 'list' },
      'issues.read': { ext: 'issues', name: 'read' },
      'issues.activity': { ext: 'issues', name: 'activity' },
      'boards.list': { ext: 'boards', name: 'list' },
      'boards.read': { ext: 'boards', name: 'read' },
      'boards.issues': { ext: 'boards', name: 'issues' },
      'boards.more': { ext: 'boards', name: 'more' },
      'efforts.list': { ext: 'efforts', name: 'list' },
      'efforts.read': { ext: 'efforts', name: 'read' },
      'efforts.activity': { ext: 'efforts', name: 'activity' },
      'notes.list': { ext: 'note', name: 'list' },
      'notes.read': { ext: 'note', name: 'read' },
      'talk.list': { ext: 'channels', name: 'list' },
      'talk.page': { ext: 'channels', name: 'history' },
      'talk.members': { ext: 'channels', name: 'members' },
      'talk.asks': { ext: 'channels', name: 'asks' },
      'talk.pins': { ext: 'channels', name: 'pins' },
      'talk.marks': { ext: 'channels', name: 'marks' },
      'talk.round': { ext: 'channels', name: 'round' },
      'digest.read': { ext: 'channels', name: 'marks' },
      'talk.controls': { ext: 'for-agents', name: 'direct.controls' },
      'talk.soul': { ext: 'soul', name: 'chat.open' },
      'talk.soul-read': { ext: 'soul', name: 'chat.read' },
      ...ITEMS_READS,
    })
    // The writes of the same extensions (the person's speech and gestures, the app's publish): none is a read pair.
    const writes = ['say', 'seen', 'react', 'vote', 'poll', 'poll-close', 'create', 'join', 'remove', 'mute', 'unmute', 'close', 'reopen', 'rename', 'give', 'star', 'tree.publish']
    const named = new Set<string>(Object.values(EXT_READS).map(p => p.name))
    for (const w of writes) assert.equal(named.has(w), false, `${w} writes: never a read pair`)
  })

  test("the write pairs are the person's speech, her managing a channel and the Regency's writes; never leave nor publish", () => {
    const channels = ['say', 'react', 'vote', 'poll', 'seen', 'create', 'join', 'remove', 'mute', 'unmute', 'close', 'reopen', 'poll-close', 'star', 'rename', 'give']
    assert.deepEqual(Object.fromEntries(Object.entries(EXT_WRITES).filter(([n]) => n.startsWith('channels.'))),
      Object.fromEntries(channels.map(n => [`channels.${n}`, { ext: 'channels', name: n }])))
    const named = new Set<string>(Object.values(EXT_WRITES).map(p => `${p.ext} ${p.name}`))
    // `leave` is an agent's own (the person removes), never a pair.
    assert.equal(named.has('channels leave'), false)
    assert.deepEqual([...named].filter(n => n.startsWith('regency ') || n.startsWith('remote ')).sort(), ['regency act', 'regency create'], 'the bridge and the creation, never tree.publish nor a remote request')
  })

  test('a request outside the lists has no pair, whatever its name', () => {
    for (const name of ['say', 'channels.say', 'device.revoke', 'session.info', 'ext-request', '__proto__', 'constructor', 'toString', 'hasOwnProperty', ''])
      assert.equal(extReadOf(name), undefined, name)
    for (const name of ['say', 'channels.marks', 'channels.leave', 'channels.archive', 'device.revoke', '__proto__', 'constructor', 'toString', ''])
      assert.equal(extWriteOf(name), undefined, name)
    for (const [op, pair] of Object.entries(EXT_READS)) assert.equal(extReadOf(op), pair)
    for (const [op, pair] of Object.entries(EXT_WRITES)) assert.equal(extWriteOf(op), pair)
  })
})

describe('the gate decides by the table alone', () => {
  test('every op code without a line is 0x02, whatever the context; every line is found', () => {
    for (let op = 0; op <= 0xffff; op++) {
      const known = opByCode(op)
      const v = gate(req(op), ctx())
      if (!known) assert.equal(status(v), RES_STATUS.unknownOp, `0x${op.toString(16)}`)
      else assert.notEqual(status(v), RES_STATUS.unknownOp, known.name)
    }
  })

  test('with every scope, unlocked, a window and the pairing session: each line passes, except per-act (its proof is step 2.4)', () => {
    for (const l of OPS) {
      const expected = l.presence === 'per-act' ? RES_STATUS.presenceRequired : RES_STATUS.ok
      assert.equal(status(gate(req(l.code), ctx())), expected, l.name)
    }
  })

  test('without the scope of its line, a request is 0x03; the session family needs none', () => {
    for (const l of OPS) {
      const without = new Set([...ALL].filter(s => s !== l.scope))
      assert.equal(status(gate(req(l.code), ctx({ scopes: without }))), l.scope === 'session' ? (l.presence === 'per-act' ? RES_STATUS.presenceRequired : RES_STATUS.ok) : RES_STATUS.noScope, l.name)
    }
  })

  test('the chats (M2): both lines of the chats family, read only, unlocked; refused 0x03 without it, whatever else the device holds', () => {
    for (const n of ['chats.catalog', 'chats.list'] as const) {
      const l = OP_TABLE[n]
      assert.deepEqual([l.scope, l.presence, l.mutates, l.gesture], ['chats', 'unlocked', false, false], n)
      assert.equal(OP_CODES[n] >>> 8, 0x07, `${n}: the chats' range`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx())), RES_STATUS.ok, `${n}: passes with every scope`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set([...ALL].filter(s => s !== 'chats')) }))), RES_STATUS.noScope, `${n}: needs chats`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set(['regency:read', 'channels']) }))), RES_STATUS.noScope, `${n}: the desks' or channels' scope opens nothing`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ presence: PRESENCE.locked }))), RES_STATUS.locked, `${n}: never to a locked session`)
    }
    assert.deepEqual(OP_TABLE['chats.catalog'].pipe, [], 'the catalog comes from the init: nothing reaches the pipe')
    assert.equal(EVT.chatsChanged.scope, 'chats')
  })

  test('the Direto (tether de bolso): its own two families, never opened by chats, regency:read nor the terminals', () => {
    const reads = ['direct.open', 'direct.close', 'direct.read', 'direct.card'] as const
    const writes = ['direct.send', 'direct.answer'] as const
    for (const n of [...reads, ...writes]) {
      const l = OP_TABLE[n]
      assert.equal(OP_CODES[n] >>> 8, 0x07, `${n}: the chats' range`)
      assert.equal(l.presence, 'unlocked', n)
      assert.equal(status(gate(req(OP_CODES[n]), ctx())), RES_STATUS.ok, `${n}: passes with every scope`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set(['chats', 'regency:read', 'peek:terminal:read', 'peek:terminal:write']) }))), RES_STATUS.noScope, `${n}: no other family opens it`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ presence: PRESENCE.locked }))), RES_STATUS.locked, `${n}: never to a locked session`)
    }
    for (const n of reads) assert.deepEqual([OP_TABLE[n].scope, OP_TABLE[n].mutates, OP_TABLE[n].gesture], ['direct', false, false], n)
    for (const n of writes) {
      assert.deepEqual([OP_TABLE[n].scope, OP_TABLE[n].mutates, OP_TABLE[n].gesture], ['direct:write', true, true], n)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set(['direct']) }))), RES_STATUS.noScope, `${n}: reading is not writing`)
    }
    for (const e of [EVT.directEvents, EVT.directCard, EVT.directReset]) assert.deepEqual([e.scope, e.presence, e.code >>> 8], ['direct', 'unlocked', 0x07], e.name)
  })

  test('issues, boards and efforts (tether de bolso, item 5): items reads, items:write acts, range 0x08, no other family opens them', () => {
    const reads = ['issues.list', 'issues.read', 'issues.activity', 'boards.list', 'boards.read', 'boards.issues', 'boards.more', 'efforts.list', 'efforts.read', 'efforts.activity', 'notes.list', 'notes.read'] as const
    const writes = ['issues.set', 'issues.resolve', 'issues.approve', 'issues.return', 'issues.close', 'issues.reopen', 'boards.act', 'efforts.answer', 'notes.write'] as const
    assert.deepEqual(RANGE_SCOPES[0x08], ['items', 'items:write'])
    const all = OPS.filter(l => l.code >>> 8 === 0x08).map(l => l.name).sort()
    assert.deepEqual(all, [...reads, ...writes].sort(), 'the range holds these lines and no other')
    for (const n of [...reads, ...writes]) {
      assert.equal(OP_TABLE[n].presence, 'unlocked', n)
      assert.equal(status(gate(req(OP_CODES[n]), ctx())), RES_STATUS.ok, `${n}: passes with every scope`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set(SCOPE_FAMILIES.filter(f => f !== 'items' && f !== 'items:write')) }))), RES_STATUS.noScope, `${n}: no other family opens it`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ presence: PRESENCE.locked }))), RES_STATUS.locked, `${n}: never to a locked session`)
      assert.ok(Object.hasOwn(EXT_READS, n) !== Object.hasOwn(EXT_WRITES, n), `${n}: exactly one pair`)
    }
    for (const n of reads) assert.deepEqual([OP_TABLE[n].scope, OP_TABLE[n].mutates, OP_TABLE[n].gesture], ['items', false, false], n)
    for (const n of writes) {
      assert.deepEqual([OP_TABLE[n].scope, OP_TABLE[n].mutates, OP_TABLE[n].gesture], ['items:write', true, true], n)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set(['items']) }))), RES_STATUS.noScope, `${n}: reading is not writing`)
    }
    assert.deepEqual([EVT.itemsChanged.name, EVT.itemsChanged.code, EVT.itemsChanged.scope, EVT.itemsChanged.presence], ['items.changed', 0x0800, 'items', 'unlocked'])
  })

  test('issues, boards and efforts: no request that creates, removes, takes or gives a path, or holds the screen is reachable', () => {
    const excluded: Record<string, readonly string[]> = {
      issues: ['attach', 'detach', 'path', 'workflow', 'link', 'plan', 'deliver', 'owner'],
      boards: ['create', 'remove', 'peek', 'hand', 'hands'],
      efforts: ['owner', 'label', 'unlabel', 'attach', 'rename_attachment', 'path', 'detach', 'code_add', 'code_set', 'code_remove', 'code', 'code_probe'],
    }
    for (const [ext, names] of Object.entries(excluded)) for (const name of names) assert.equal(remoteMayRequest(ext, name), false, `${ext}/${name}: never from afar`)
    const reached = REMOTE_EXT_PAIRS.filter(p => p.ext === 'issues' || p.ext === 'boards' || p.ext === 'efforts').map(p => `${p.ext}/${p.name}`).sort()
    assert.deepEqual(reached, [
      'boards/act', 'boards/issues', 'boards/list', 'boards/more', 'boards/read',
      'efforts/activity', 'efforts/answer', 'efforts/list', 'efforts/read',
      'issues/activity', 'issues/approve', 'issues/close', 'issues/list', 'issues/read', 'issues/reopen', 'issues/resolve', 'issues/return', 'issues/set',
      // The same extensions as the screen afar reads and acts on them (src/remote/afar/items.ts).
      'boards/choice', 'boards/folders', 'boards/handstate', 'boards/issues', 'boards/list', 'boards/more', 'boards/read', 'boards/set', 'boards/unwatch', 'boards/watch',
      'efforts/activity', 'efforts/ask', 'efforts/check', 'efforts/close', 'efforts/code_many', 'efforts/create', 'efforts/edit_decision', 'efforts/labels', 'efforts/list', 'efforts/note', 'efforts/read',
      'efforts/reopen', 'efforts/set', 'efforts/tag', 'efforts/unanswer', 'efforts/write',
      'issues/activity', 'issues/ask', 'issues/block', 'issues/channel', 'issues/create', 'issues/desk', 'issues/desk-owners', 'issues/discuss', 'issues/hibernate', 'issues/item', 'issues/list', 'issues/read',
      'issues/resume', 'issues/seen', 'issues/suspend', 'issues/vision-restore', 'issues/vision-seen',
    ].sort())
  })

  test('locked: only the lines of class none or fresh-pair pass; the others answer by their class', () => {
    for (const l of OPS) {
      const v = status(gate(req(l.code), ctx({ presence: PRESENCE.locked })))
      const expected = l.presence === 'none' || l.presence === 'fresh-pair' ? RES_STATUS.ok
        : l.presence === 'unlocked' ? RES_STATUS.locked : RES_STATUS.presenceRequired
      assert.equal(v, expected, l.name)
    }
  })

  test('no credential [E-8]: reads pass, acts outside the session family and every window or per-act line answer 0x05', () => {
    for (const l of OPS) {
      const v = status(gate(req(l.code), ctx({ presence: PRESENCE.noCredential })))
      // E-8: no `peek:*` line passes without a credential, not even the reads of it (gate.ts).
      const refused = l.presence === 'window' || l.presence === 'per-act' || l.scope.startsWith('peek:') || (l.scope !== 'session' && l.mutates && !l.allowedWithoutCredential)
      assert.equal(v, refused ? RES_STATUS.presenceRequired : RES_STATUS.ok, l.name)
    }
  })

  test('the thin notices of the reads go by the scope of their family, never to a locked session', () => {
    assert.deepEqual([EVT.channelsChanged.code, EVT.channelsChanged.scope, EVT.regencyChanged.code, EVT.regencyChanged.scope], [0x0200, 'channels', 0x0300, 'regency:read'])
    for (const line of [EVT.channelsChanged, EVT.regencyChanged]) {
      assert.equal(gateEvent(line, { scopes: ALL, presence: PRESENCE.noCredential }), true, `${line.name}: a device without credential reads`)
      assert.equal(gateEvent(line, { scopes: new Set([...ALL].filter(s => s !== line.scope)), presence: PRESENCE.unlocked }), false, `${line.name}: without its scope`)
      assert.equal(gateEvent(line, { scopes: ALL, presence: PRESENCE.locked }), false, `${line.name}: locked`)
    }
  })

  test('an event goes only with its scope, never to a locked session, and no peek event goes without a credential', () => {
    const line = EVT.attentionChanged
    assert.equal(gateEvent(line, { scopes: ALL, presence: PRESENCE.unlocked }), true)
    assert.equal(gateEvent(line, { scopes: ALL, presence: PRESENCE.noCredential }), true)
    assert.equal(gateEvent(line, { scopes: new Set(), presence: PRESENCE.unlocked }), false)
    assert.equal(gateEvent(line, { scopes: ALL, presence: PRESENCE.locked }), false)
    const peek: EvtLine = { code: 0x0500, name: 'peek.terminal.data', scope: 'peek:terminal:read', presence: 'unlocked' }
    assert.equal(gateEvent(peek, { scopes: ALL, presence: PRESENCE.noCredential }), false)
    assert.equal(gateEvent(peek, { scopes: ALL, presence: PRESENCE.unlocked }), true)
  })

  test('the gate and the house read the table, and keep no table of their own', () => {
    const house = readFileSync(join(ROOT, 'src', 'remoted', 'house.ts'), 'utf8')
    const gateSrc = readFileSync(join(ROOT, 'src', 'remoted', 'gate.ts'), 'utf8')
    assert.equal(/STRICT_KEYS|Record<string, readonly string\[\]>/.test(house), false, 'the strict keys of a body live on its line')
    assert.equal(/'(?:attention|channels|regency:read|manage:\w+|peek:[\w:]+)'/.test(house), false, 'house.ts names no scope')
    assert.match(gateSrc, /opByCode\(req\.op\)/)
  })
})

describe("the class 'op' (RR5 5.2): the management acts, each type with its closed fields", () => {
  test('the rules are exactly the types of the class, and every management line emits only types of it (and proc-info for a board)', () => {
    const ops = Object.entries(PIPE_REACH as Record<string, PipeReach>).filter(([, r]) => r === 'op').map(([t]) => t).sort()
    assert.deepEqual(Object.keys(REMOTE_ACT_ARGS).sort(), ops)
    for (const l of OPS.filter(l => isManageOp(l.name))) {
      assert.ok(l.pipe.length >= 1 && l.pipe.every(t => ops.includes(t)), l.name)
      assert.ok(l.body !== undefined, `${l.name}: a strict body`)
    }
    for (const kept of ['create', 'set-want', 'set-profile', 'proc-adopt', 'proc-host-stop', 'object-set', 'verb', 'typed'])
      assert.equal(PIPE_REACH[kept as PipeType], 'never', `${kept}: still no remote path`)
    assert.equal(Object.hasOwn(REMOTE_ACT_ARGS, 'input'), false, 'typing is no management act: it passes only by the rule of the class observe')
    assert.equal(remoteMayAct({ t: 'input', slotId: 's1', data: 'x' }), false)
  })

  test("a user's card is only read from afar: by its id alone, with the scope and the presence of a channel's page", () => {
    const card = OPS.find(l => l.name === 'users.card')!
    const page = OPS.find(l => l.name === 'channels.page')!
    assert.deepEqual([card.scope, card.presence, card.mutates, card.gesture, card.body, card.pipe], [page.scope, page.presence, false, false, ['user'], ['user-card']])
    assert.equal(PIPE_REACH['user-card-set'], 'never')
    assert.deepEqual([remoteMayAct({ t: 'user-card' }), remoteMayAct({ t: 'user-card', id: 1, user: 'voo-soul' })], [true, true])
    for (const m of [{ t: 'user-card', user: 7 }, { t: 'user-card', user: 'x', card: {} }, { t: 'user-card', seat: 'user' }, { t: 'user-card-set', card: {} }])
      assert.equal(remoteMayAct(m as Record<string, unknown>), false, JSON.stringify(m))
  })

  test('a message passes only with the fields and values of its rule: never by, a recipe, a wait or another why', () => {
    assert.equal(remoteMayAct({ t: 'stop', id: 1, slotId: 's1', why: 'end' }), true)
    assert.equal(remoteMayAct({ t: 'proc-stop', id: 1, name: 'web', force: 'porque' }), true)
    assert.equal(remoteMayAct({ t: 'ronda-off', slotId: 's1', force: true }), true)
    for (const m of [
      { t: 'stop', slotId: 's1', why: 'hibernate' }, { t: 'proc-stop', name: 'web', by: { slotId: 's2' } }, { t: 'proc-stop', name: 'web', waitMs: 1000 },
      { t: 'proc-start', name: 'web', recipe: { command: 'x', args: [], cwd: '.' } }, { t: 'proc-start', name: 'web', force: true },
      { t: 'ronda-off', slotId: 's1', force: false }, { t: 'rename-slot', slotId: 's1', name: 7 }, { t: 'create', kind: 'claude', cwd: '.' },
      { t: 'ext-request', ext: 'channels', name: 'say' }, { t: 'proc-use', name: 'web', purpose: 'x', constructor: 'x' }, { t: 7 },
    ]) assert.equal(remoteMayAct(m as Record<string, unknown>), false, JSON.stringify(m))
  })
})

describe("the class 'observe' (RR6 6.1, 6.2): peeking at a terminal without setting its size, and typing in the one peeked at", () => {
  test('the rules are exactly the types of the class: attach, detach and input (and a process record\'s two); resizing and reading the screen stay without a path', () => {
    const observe = Object.entries(PIPE_REACH as Record<string, PipeReach>).filter(([, r]) => r === 'observe').map(([t]) => t).sort()
    assert.deepEqual(observe, ['attach', 'detach', 'input', 'proc-attach', 'proc-detach'])
    assert.deepEqual(Object.keys(REMOTE_OBSERVE_ARGS).sort(), observe)
    for (const kept of ['typed', 'resize', 'read-screen']) assert.equal(PIPE_REACH[kept as PipeType], 'never', `${kept}: still no remote path`)
  })

  test('an input passes only with the slot and 1 to REMOTE_INPUT_MAX units of keys: never a probe, a size nor another field', () => {
    assert.equal(remoteMayObserve({ t: 'input', slotId: 's1', data: 'ls\r' }), true)
    assert.equal(remoteMayObserve({ t: 'input', slotId: 's1', data: 'x'.repeat(REMOTE_INPUT_MAX) }), true)
    for (const m of [
      { t: 'input', slotId: 's1' }, { t: 'input', data: 'x' }, { t: 'input', slotId: 's1', data: '' }, { t: 'input', slotId: 's1', data: 7 },
      { t: 'input', slotId: 's1', data: 'x'.repeat(REMOTE_INPUT_MAX + 1) }, { t: 'input', slotId: 's1', data: 'x', probe: { seq: 1, t: [1] } },
      { t: 'input', slotId: 's1', data: 'x', cols: 80 }, { t: 'input', slotId: 7, data: 'x' }, { t: 'typed', slotId: 's1', data: 'x' },
    ]) assert.equal(remoteMayObserve(m as Record<string, unknown>), false, JSON.stringify(m).slice(0, 80))
  })

  test('the terminal lines (fio-spec 19): seeing is of the read scope, unlocked; typing of the write scope, under the window; all with an actId', () => {
    const line = (n: OpName) => OPS.find(l => l.name === n)!
    assert.deepEqual(OPS.filter(l => l.code >>> 8 === 0x05).map(l => [l.name, l.code]), [
      ['peek.terminal.open', 0x0500], ['peek.terminal.close', 0x0501], ['peek.terminal.input', 0x0502],
      ['peek.proc.open', 0x0510], ['peek.proc.close', 0x0511], ['peek.agent.last-answer', 0x0520],
      ['peek.browser.shot', 0x0530], ['peek.browser.part', 0x0531],
    ])
    // RR6 (fio-spec 21): a photo of a browser tab is a read of its own scope, unlocked, no gesture, and its chunks reach no pipe.
    for (const n of ['peek.browser.shot', 'peek.browser.part'] as const) {
      assert.deepEqual([line(n).scope, line(n).presence, line(n).mutates, line(n).gesture], ['peek:browser', 'unlocked', false, false], n)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set([...ALL].filter(s => s !== 'peek:browser')) }))), RES_STATUS.noScope, `${n}: needs peek:browser`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set(['peek:browser']) }))), RES_STATUS.ok, `${n}: peek:browser is enough`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set(['peek:browser:person']) }))), RES_STATUS.noScope, `${n}: the person's tab alone opens nothing`)
    }
    assert.deepEqual([line('peek.browser.shot').body, line('peek.browser.shot').pipe, line('peek.browser.part').body, line('peek.browser.part').pipe], [['deskId', 'paneId'], ['ext-request'], ['shot', 'offset'], []])
    for (const n of ['peek.terminal.open', 'peek.terminal.close'] as const) {
      assert.deepEqual([line(n).scope, line(n).presence, line(n).mutates, line(n).gesture], ['peek:terminal:read', 'unlocked', true, true], n)
    }
    assert.deepEqual([line('peek.terminal.open').body, line('peek.terminal.open').pipe], [['slotId'], ['attach']])
    assert.deepEqual([line('peek.terminal.close').body, line('peek.terminal.close').pipe], [['stream'], ['detach']])
    const input = line('peek.terminal.input')
    assert.deepEqual([input.scope, input.presence, input.mutates, input.gesture, input.body, input.pipe], ['peek:terminal:write', 'window', true, true, ['stream', 'seq', 'data', 'pad'], ['input']])
    // RR6 6.4 (fio-spec 20): a process's record and an agent's last answer are READ lines: the read scope, no write scope, no
    // window, and no line of them emits `input` (the only line that does is the terminal's).
    for (const n of ['peek.proc.open', 'peek.proc.close', 'peek.agent.last-answer'] as const) {
      assert.deepEqual([line(n).scope, line(n).presence], ['peek:terminal:read', 'unlocked'], n)
      assert.equal((line(n).pipe as readonly string[]).includes('input'), false, `${n}: takes no keys`)
      assert.equal(status(gate(req(OP_CODES[n]), ctx({ scopes: new Set([...ALL].filter(s => s !== 'peek:terminal:write')) }))), RES_STATUS.ok, `${n}: the read scope is enough`)
    }
    assert.deepEqual([line('peek.proc.open').body, line('peek.proc.open').pipe, line('peek.proc.close').body, line('peek.proc.close').pipe], [['name'], ['proc-attach'], ['stream'], ['proc-detach']])
    assert.deepEqual([line('peek.agent.last-answer').body, line('peek.agent.last-answer').pipe, line('peek.agent.last-answer').mutates], [['slotId'], ['ext-request'], false])
    assert.deepEqual(OPS.filter(l => (l.pipe as readonly string[]).includes('input')).map(l => l.name), ['peek.terminal.input'])
    // No line of the table sets a size or reads the screen whole: the PTY's size is never the device's.
    assert.equal(OPS.some(l => (l.pipe as readonly string[]).includes('resize') || (l.pipe as readonly string[]).includes('read-screen')), false)
    // The gate, by the table alone: the read scope does not type; a locked or window-less session does not type; a device
    // without a credential neither sees nor types (E-8).
    const reqOf = (n: OpName): Req => req(OP_CODES[n])
    const readOnly = new Set([...ALL].filter(s => s !== 'peek:terminal:write'))
    assert.equal(status(gate(reqOf('peek.terminal.input'), ctx({ scopes: readOnly }))), RES_STATUS.noScope)
    assert.equal(status(gate(reqOf('peek.terminal.open'), ctx({ scopes: readOnly }))), RES_STATUS.ok)
    assert.equal(status(gate(reqOf('peek.terminal.input'), ctx({ elevUntilS: 0 }))), RES_STATUS.presenceRequired, 'no window')
    assert.equal(status(gate(reqOf('peek.terminal.input'), ctx({ elevUntilS: 1 }))), RES_STATUS.presenceRequired, 'a window that ended')
    assert.equal(status(gate(reqOf('peek.terminal.input'), ctx({ presence: PRESENCE.locked }))), RES_STATUS.presenceRequired, 'locked, whatever the window said')
    assert.equal(status(gate(reqOf('peek.terminal.open'), ctx({ presence: PRESENCE.locked }))), RES_STATUS.locked)
    for (const n of ['peek.terminal.open', 'peek.terminal.close', 'peek.terminal.input'] as const) {
      assert.equal(status(gate(reqOf(n), ctx({ presence: PRESENCE.noCredential }))), RES_STATUS.presenceRequired, `${n}: no credential`)
      assert.equal(status(gate({ reqId: 1, op: OP_CODES[n], body: new Uint8Array(0) }, ctx())), RES_STATUS.badRequest, `${n}: an actId`)
      assert.notEqual((RESULTS as Record<string, { name: string }>)[n]!.name, 'unbuilt', `${n}: a projector that can be called`)
    }
  })

  test('the terminal events: the screen only to an unlocked session with the read scope; the close also to one that just locked', () => {
    assert.deepEqual([EVT.peekScreen.code, EVT.peekScreen.scope, EVT.peekScreen.presence], [0x0500, 'peek:terminal:read', 'unlocked'])
    assert.deepEqual([EVT.peekClosed.code, EVT.peekClosed.scope, EVT.peekClosed.presence], [0x0501, 'peek:terminal:read', 'none'])
    const without = new Set([...ALL].filter(s => s !== 'peek:terminal:read'))
    for (const line of [EVT.peekScreen, EVT.peekClosed]) {
      assert.equal(gateEvent(line, { scopes: ALL, presence: PRESENCE.unlocked }), true, line.name)
      assert.equal(gateEvent(line, { scopes: without, presence: PRESENCE.unlocked }), false, `${line.name}: without the scope`)
      assert.equal(gateEvent(line, { scopes: ALL, presence: PRESENCE.noCredential }), false, `${line.name}: no credential`)
    }
    assert.equal(gateEvent(EVT.peekScreen, { scopes: ALL, presence: PRESENCE.locked }), false)
    assert.equal(gateEvent(EVT.peekClosed, { scopes: ALL, presence: PRESENCE.locked }), true)
  })

  test('an attach passes only as an observer and with nothing but the slot; a detach with the slot', () => {
    assert.equal(remoteMayObserve({ t: 'attach', id: 1, slotId: 's1', observe: true }), true)
    assert.equal(remoteMayObserve({ t: 'detach', id: 2, slotId: 's1' }), true)
    for (const m of [
      { t: 'attach', slotId: 's1' }, { t: 'attach', slotId: 's1', observe: false }, { t: 'attach', slotId: 's1', observe: 1 },
      { t: 'attach', slotId: 's1', observe: true, cols: 80, rows: 24 }, { t: 'attach', slotId: 's1', cols: 80, rows: 24 },
      { t: 'attach', slotId: 7, observe: true }, { t: 'detach', slotId: 's1', observe: true }, { t: 'resize', slotId: 's1', cols: 80, rows: 24 }, { t: 7 },
    ]) assert.equal(remoteMayObserve(m as Record<string, unknown>), false, JSON.stringify(m))
  })
})
