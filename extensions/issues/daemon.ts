// The issues extension in tetherd: the record opened once tetherd owns its pipe (the CLI and Electron main activate this only to
// read the manifests and never open it), the verbs of the agents and the requests of the screen over one layer of operations
// (daemon/ops.ts), the notices to the agents (daemon/notify.ts), and the event the screen draws from: `issue` (the store's
// change, in the contract's shape) at each act. Nothing here runs when the module loads.
import { homedir } from 'node:os'
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { channelsReady } from '../channels/daemon.ts'
import { slotsWithBeings } from '../channels/daemon/sight.ts'
import { teachIssues } from './daemon/beings.ts'
import { createCleaner } from './daemon/clean-run.ts'
import { wireDeskOwners } from './daemon/desk-owners.ts'
import { createHoldClock, type HoldClock } from './daemon/hold-clock.ts'
import { createNotifier, type Notifier } from './daemon/notify.ts'
import * as ops from './daemon/ops.ts'
import type { IssuesCtx } from './daemon/ops.ts'
import { registerIssueRequests } from './daemon/requests.ts'
import { openIssuesStore, type IssuesStore, type ListPage, type ListQuery } from './daemon/store.ts'
import { citedQuestions, digestNote, withQuestionNotes } from './daemon/talk.ts'
import { registerIssueVerbs } from './daemon/verbs.ts'
import { openWorkflows } from './daemon/workflows.ts'
import { USER, type Who } from './rules.ts'
import { readArgs, type ArgsOf, type IssueEvent } from './schema.ts'

export { manifest } from './manifest.ts'

/** Wires the store's changes to the screen's event `issue`. */
export function emitChanges(api: Pick<TetherDaemon, 'events'>, store: Pick<IssuesStore, 'onChange'>): () => void {
  return store.onChange((e: IssueEvent) => { api.events.emit('issue', e) })
}

/**
 * What another daemon extension may do with the issues: read them, hear their changes, and do the PERSON's own acts (the ones the
 * screen's requests do, signed by her, through the same operations of daemon/ops.ts, so the tether line to the owner goes once, from
 * there). Whoever holds the door calls an act only for a gesture of the person; the agents' acts are not here, they have the verbs.
 */
export interface IssuesDoor {
  /** The store's list: the same filters, paging and summaries as the screen and the verb `list`. */
  list(q?: ListQuery, sees?: Parameters<IssuesStore['list']>[1]): Promise<ListPage>
  /** The store's change, in the shape of the event `issue`; returns the unsubscribe. */
  onChange(listener: (e: IssueEvent) => void): () => void
  /** The whole issue (questions, deliverables...), as the screen's `read`; an issue by number, id or link. */
  read(issue: string | number): ReturnType<typeof ops.readDocument>
  /** Answers a question (`answer`), or opens it again (`reopen`). */
  resolve(a: ArgsOf<'resolve'>): Promise<ops.ActOutcome>
  /** Approves deliverables. */
  approve(a: ArgsOf<'approve'>): Promise<ops.ActOutcome>
  /** Gives a deliverable back, with the note of what is missing. */
  returnItem(a: ArgsOf<'return'>): Promise<ops.ActOutcome>
  /** The issue's own properties: who directs (`owner`) and the tags. `by`: a being that does it, which signs it. */
  set(a: ArgsOf<'set'>, by?: Who): Promise<ops.ActOutcome>
  close(a: ArgsOf<'close'>): ReturnType<typeof ops.close>
  /** Puts the issue in a desk, moves it, or takes it out (`desk: ""`); an id no desk has is refused with `no-desk`. */
  desk(ref: string, desk: string): Promise<ops.ActOutcome>
  reopen(a: ArgsOf<'reopen'>): Promise<ops.ActOutcome>
  /** Suspends one issue (or all a filter matches, as one batch); the person may say nothing of why. */
  suspend(a: ArgsOf<'suspend'>): Promise<ops.PauseOutcome>
  /** Takes the pause off one issue, all a filter matches, or all still paused in a batch. */
  resume(a: ArgsOf<'resume'>): Promise<ops.PauseOutcome>
}

/** The door over an open record: each act is the screen's own, with the person as the author (`authorOf(ctx, USER)`, as requests.ts does). */
export function doorOver(ctx: IssuesCtx): IssuesDoor {
  const by = (): ReturnType<typeof ops.authorOf> => ops.authorOf(ctx, USER)
  return {
    list: (q, sees) => ctx.store.list(q, sees),
    onChange: (l) => ctx.store.onChange(l),
    read: (issue) => ops.readDocument(ctx, issue),
    resolve: async (a) => ops.resolve(ctx, await by(), readArgs('resolve', a)),
    approve: async (a) => ops.approveItems(ctx, await by(), readArgs('approve', a)),
    returnItem: async (a) => ops.returnItem(ctx, await by(), readArgs('return', a)),
    set: async (a, who) => ops.setProperties(ctx, who ?? await by(), readArgs('set', a)),
    close: async (a) => ops.close(ctx, await by(), readArgs('close', a)),
    reopen: async (a) => ops.reopen(ctx, await by(), readArgs('reopen', a)),
    desk: async (ref, desk) => ops.linkDesk(ctx, await by(), readArgs('desk', { issue: ref, desk })),
    suspend: async (a) => ops.pauseIssues(ctx, await by(), 'suspended', readArgs('suspend', a)),
    resume: async (a) => ops.resumeIssues(ctx, await by(), readArgs('resume', a)),
  }
}

let ready: Promise<IssuesDoor> | undefined

/**
 * The door for another daemon extension (one that `requires` issues, so it activates after): the door once the
 * record opened; undefined while issues did not activate in this process.
 */
export function issuesReady(): Promise<IssuesDoor> | undefined {
  return ready
}

/** The two ways a channel's speech tells the owner of a cited open question that closing it is its own act: under the link, and in the notice that joins speeches. */
function hookSpeech(c: Awaited<ReturnType<typeof channelsReady>>, ctx: IssuesCtx): (() => void) | undefined {
  if (!c) return undefined
  const offOut = c.onSpeechOut(({ agent, body, tools }) => withQuestionNotes(ctx, agent, body, tools))
  const offDigest = c.onDigest({ find: citedQuestions, note: ({ agent, cites, tools }) => digestNote(ctx, agent, cites, tools) })
  return () => { offOut(); offDigest() }
}

export function activate(api: TetherDaemon): IDisposable[] {
  let resolve!: (c: IssuesCtx) => void
  let resolveDoor!: (d: IssuesDoor) => void
  const ctxReady = new Promise<IssuesCtx>((r) => { resolve = r })
  const door = new Promise<IssuesDoor>((r) => { resolveDoor = r })
  ready = door
  let stop: (() => void) | undefined
  let closing: (() => Promise<void>) | undefined
  let unhook: (() => void) | undefined
  let disposed = false
  let record: IssuesStore | undefined
  let rooms: Awaited<ReturnType<typeof channelsReady>>
  const slots = slotsWithBeings(api.slots, api, (id) => rooms?.nameOf(id))
  return [
    api.onStarted(() => {
      if (disposed) return
      const store = record = openIssuesStore({ io: api.io, home: api.home, log: (m) => api.log(m), ask: (issue, stopped) => clock.ask(issue, stopped) })
      const notifier: Notifier = createNotifier(api.delivery, (m) => api.log(m))
      // What makes every impediment be reviewed: it starts by itself once the record opened, and catches up with what is overdue.
      const clock: HoldClock = createHoldClock({ store, slots, desks: api.desks, notifier, io: api.io, home: api.home, log: (m) => api.log(m), author: ops.TETHER_AUTHOR })
      const ctx: IssuesCtx = { store, slots, channels: channelsReady, notifier, clock, delivery: api.delivery, desks: api.desks, cleaner: createCleaner({ home: homedir(), tetherHome: api.home, log: (m) => api.log(m) }), workflows: openWorkflows({ io: api.io, home: api.home, onChange: (e) => { api.events.emit('workflow', e) } }) }
      stop = emitChanges(api, store)
      // What is pending is told, then the index is written: the next start reads only what differs from it.
      closing = async () => { await clock.dispose(); await notifier.settled(); await store.dispose() }
      // A channel's speech that cites an open question tells the issue's owner, on its way, that closing it is its own act.
      store.ready.then(() => channelsReady()).then((c) => { rooms = c; if (!disposed) unhook = hookSpeech(c, ctx) }, () => undefined)
      // The clock reads its one small file while the record opens: the first list already says when each owner is asked.
      Promise.all([store.ready, clock.ready]).then(() => { resolve(ctx); resolveDoor(doorOver(ctx)) }, (e: unknown) => api.log(`o registro das issues não abriu: ${(e as Error).message}`))
    }),
    ...registerIssueVerbs(api, ctxReady),
    ...teachIssues(api, () => record),
    ...registerIssueRequests(api, ctxReady),
    ...wireDeskOwners(api),
    toDisposable(() => {
      disposed = true
      if (ready === door) ready = undefined
      stop?.()
      unhook?.()
      // The disposal is synchronous: the flush starts here and is left to finish; a cut one costs one reread at the next start.
      closing?.().catch((e: unknown) => api.log(`issues: o fim da gravação falhou: ${(e as Error).message}`))
    }),
  ]
}
