// The issues extension in tetherd: the record opened once tetherd owns its pipe (the CLI and Electron main activate this only to
// read the manifests and never open it), the verbs of the agents and the requests of the screen over one layer of operations
// (daemon/ops.ts), the notices to the agents (daemon/notify.ts), and the event the screen draws from: `issue` (the store's
// change, in the contract's shape) at each act. Nothing here runs when the module loads.
import { homedir } from 'node:os'
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { readExtensionsSettings, settingReaderOf } from '../../app/shared/vscode-configuration-registry.ts'
import type { DaemonSynced, TetherDaemon } from '../../src/daemon/ext-api.ts'
import { channelsReady } from '../channels/daemon.ts'
import { tellArrived } from './daemon/arrived.ts'
import { createCleaner } from './daemon/clean-run.ts'
import { wireDeskOwners } from './daemon/desk-owners.ts'
import { createHoldClock, type HoldClock } from './daemon/hold-clock.ts'
import { createNotifier, type Notifier } from './daemon/notify.ts'
import * as ops from './daemon/ops.ts'
import { wireMigration } from './daemon/migration-requests.ts'
import type { IssuesCtx, RecordUse } from './daemon/ops.ts'
import { registerIssueRequests } from './daemon/requests.ts'
import { guarded, refuseSecrets } from './daemon/secret-guard.ts'
import { openIssuesStore, type IssuesStore, type ListPage, type ListQuery } from './daemon/store.ts'
import { withOriginal } from './daemon/synced/migrate-lost.ts'
import { openBlockNumbers } from './daemon/synced/numbers.ts'
import { openSyncedIssuesStore } from './daemon/synced/store.ts'
import type { PlaceNames } from './daemon/synced/view.ts'
import { openSyncedWorkflows } from './daemon/synced/workflows.ts'
import { citedQuestions, digestNote, withQuestionNotes } from './daemon/talk.ts'
import { carriedBefore, clockPath, inTime, openTravel, type OpenRecord, type Travel } from './daemon/travel.ts'
import { registerIssueVerbs } from './daemon/verbs.ts'
import { openWorkflows } from './daemon/workflows.ts'
import { manifest, TRAVEL_KEY } from './manifest.ts'
import { USER } from './rules.ts'
import { readArgs, type ArgsName, type ArgsOf, type IssueEvent, type WorkflowEvent } from './schema.ts'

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
  list(q?: ListQuery): Promise<ListPage>
  /** The store's change, in the shape of the event `issue`; returns the unsubscribe. */
  onChange(listener: (e: IssueEvent) => void): () => void
  /** A record opened after this door was given: what was refused with `moving`, or read from the record of before, is read again. Absent when the record never changes. */
  onOpen?(listener: () => void): () => void
  /** The whole issue (questions, deliverables...), as the screen's `read`; an issue by number, id or link. */
  read(issue: string | number): ReturnType<typeof ops.readDocument>
  /** Answers a question (`answer`), or opens it again (`reopen`). */
  resolve(a: ArgsOf<'resolve'>): Promise<ops.ActOutcome>
  /** Approves deliverables. */
  approve(a: ArgsOf<'approve'>): Promise<ops.ActOutcome>
  /** Gives a deliverable back, with the note of what is missing. */
  returnItem(a: ArgsOf<'return'>): Promise<ops.ActOutcome>
  /** The issue's own properties: who directs (`owner`) and the tags. */
  set(a: ArgsOf<'set'>): Promise<ops.ActOutcome>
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
  const read = <N extends ArgsName>(act: N, a: unknown): ArgsOf<N> => { const args = readArgs(act, a); ctx.refuse?.(act, args); return args }
  return {
    list: (q) => ctx.store.list(q),
    onChange: (l) => ctx.store.onChange(l),
    read: (issue) => ops.readDocument(ctx, issue),
    resolve: async (a) => ops.resolve(ctx, await by(), read('resolve', a)),
    approve: async (a) => ops.approveItems(ctx, await by(), read('approve', a)),
    returnItem: async (a) => ops.returnItem(ctx, await by(), read('return', a)),
    set: async (a) => ops.setProperties(ctx, await by(), read('set', a)),
    close: async (a) => ops.close(ctx, await by(), read('close', a)),
    reopen: async (a) => ops.reopen(ctx, await by(), read('reopen', a)),
    desk: async (ref, desk) => ops.linkDesk(ctx, await by(), read('desk', { issue: ref, desk })),
    suspend: async (a) => ops.pauseIssues(ctx, await by(), 'suspended', read('suspend', a)),
    resume: async (a) => ops.resumeIssues(ctx, await by(), read('resume', a)),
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

/** The record that is open, with what lives on it: the notices, the clock of the impediments, the channels' speech. `synced`: the one that travels; without it, today's. */
function openRecord(api: TetherDaemon, synced?: { api: DaemonSynced; names: PlaceNames }): OpenRecord {
  const log = (m: string): void => api.log(m)
  const { io, home } = api
  let closed = false
  let unhook: (() => void) | undefined
  const ask = (...a: Parameters<HoldClock['ask']>): ReturnType<HoldClock['ask']> => clock.ask(...a)
  const onChange = (e: WorkflowEvent): void => { api.events.emit('workflow', e) }
  const store: IssuesStore = synced
    ? guarded(openSyncedIssuesStore({ io, home, log, ask, synced: synced.api, names: synced.names, numbers: openBlockNumbers({ io, synced: synced.api, home, log }), tell: (facts) => tellArrived({ notifier, clock })(facts) }))
    : openIssuesStore({ io, home, log, ask })
  const notifier: Notifier = createNotifier(api.delivery, log)
  // What makes every impediment be reviewed: it starts by itself once the record opened, and catches up with what is overdue.
  const clock: HoldClock = createHoldClock({ store, slots: api.slots, desks: api.desks, notifier, io, home, log, author: ops.TETHER_AUTHOR, ...(synced ? { bornPath: clockPath(home) } : {}) })
  const travelling = synced && openSyncedWorkflows({ synced: synced.api, io, log, onChange })
  const ctx: IssuesCtx = {
    store, slots: api.slots, channels: channelsReady, notifier, clock, delivery: api.delivery, desks: api.desks, cleaner: createCleaner({ home: homedir(), tetherHome: home, log }),
    workflows: travelling ?? openWorkflows({ io, home, onChange }), ...(synced ? { refuse: refuseSecrets } : {}),
  }
  const stop = emitChanges(api, store)
  // A channel's speech that cites an open question tells the issue's owner, on its way, that closing it is its own act.
  store.ready.then(() => channelsReady()).then((c) => { if (!closed) unhook = hookSpeech(c, ctx) }, () => undefined)
  return {
    ctx,
    // The clock reads its one small file while the record opens: the first list already says when each owner is asked.
    ready: Promise.all([store.ready, clock.ready]).then(() => undefined),
    // What is pending is told, then the index is written: the next start reads only what differs from it.
    async close() {
      closed = true
      stop()
      unhook?.()
      travelling?.dispose()
      await clock.dispose()
      await notifier.settled()
      await store.dispose()
    },
  }
}

/** What the rooms and the desks of this machine are called: their names go with an issue to the machines that do not have them. */
async function placeNames(api: TetherDaemon): Promise<PlaceNames> {
  const channels = await inTime(channelsReady())
  // The last map is read from the disk while tetherd starts.
  for (let i = 0; i < 30 && api.desks.map() === undefined; i++) await new Promise((r) => { setTimeout(r, 100).unref() })
  return {
    // Without the channels nobody can say that a room is of another machine.
    ...(channels ? { channel: (id: string) => channels.store.get(id)?.name } : {}),
    desk: (id) => api.desks.map()?.desks.find((d) => d.id === id)?.name ?? ops.DRAWER_NAMES.get(id),
  }
}

/** The setting that makes the issues travel, as settings.json has it now (the daemon hears no change of it). */
const travelOn = (api: TetherDaemon): boolean =>
  settingReaderOf(manifest.contributes!.settings!, readExtensionsSettings((api as Partial<TetherDaemon>).settings?.get<unknown>('extensions')).values[manifest.id]).get(TRAVEL_KEY) === true

/** The door when the open record may change under it: each call goes to the one there is, waits for it, or is refused in words. */
function doorThrough({ use, onChange, onOpen }: Pick<Travel, 'use' | 'onChange' | 'onOpen'>): IssuesDoor {
  return {
    onChange, onOpen,
    list: (q) => use((c) => doorOver(c).list(q)), read: (issue) => use((c) => doorOver(c).read(issue)), resolve: (a) => use((c) => doorOver(c).resolve(a)),
    approve: (a) => use((c) => doorOver(c).approve(a)), returnItem: (a) => use((c) => doorOver(c).returnItem(a)), set: (a) => use((c) => doorOver(c).set(a)),
    close: (a) => use((c) => doorOver(c).close(a)), desk: (ref, desk) => use((c) => doorOver(c).desk(ref, desk)), reopen: (a) => use((c) => doorOver(c).reopen(a)),
    suspend: (a) => use((c) => doorOver(c).suspend(a)), resume: (a) => use((c) => doorOver(c).resume(a)),
  }
}

export function activate(api: TetherDaemon): IDisposable[] {
  let resolveUse!: (u: RecordUse) => void
  let resolveDoor!: (d: IssuesDoor) => void
  const useReady = new Promise<RecordUse>((r) => { resolveUse = r })
  const door = new Promise<IssuesDoor>((r) => { resolveDoor = r })
  ready = door
  const use: RecordUse = (run) => useReady.then((u) => u(run))
  let travel: Travel | undefined
  let close: (() => Promise<void>) | undefined
  let disposed = false

  function openToday(): void {
    const { ctx, ready: opened, close: end } = openRecord(api)
    close = end
    opened.then(() => { resolveUse((run) => run(ctx)); resolveDoor(doorOver(ctx)) }, (e: unknown) => api.log(`o registro das issues não abriu: ${(e as Error).message}`))
  }
  function openTravelling(own: DaemonSynced): void {
    const synced = withOriginal(own, api)
    travel = openTravel({
      api, synced: own, on: () => travelOn(api), names: () => placeNames(api),
      open: (which, names) => openRecord(api, which === 'new' ? { api: synced, names } : undefined),
    })
    close = travel.dispose
    resolveUse(travel.use)
    resolveDoor(doorThrough(travel))
    travel.start()
  }

  return [
    api.onStarted(() => {
      if (disposed) return
      const synced = (api as Partial<TetherDaemon>).synced
      const on = travelOn(api)
      if (!synced) {
        if (on) api.log('as issues não viajam: este tether não tem a pasta sincronizada das extensões; segue o registro de hoje')
        openToday()
      } else if (on) openTravelling(synced)
      // Turned off after they left, the record they are in stays the one in use: what was done since is only there.
      else carriedBefore(api.io, api.home).catch((e: unknown) => { api.log(`issues: não deu para ver se elas já viajam (${(e as Error).message}); abre o registro de hoje`); return false })
        .then((carried) => { if (!disposed) { if (carried) openTravelling(synced); else openToday() } })
    }),
    ...registerIssueVerbs(api, use),
    ...registerIssueRequests(api, use),
    ...wireMigration(api, () => travel, () => travelOn(api)),
    ...wireDeskOwners(api),
    toDisposable(() => {
      disposed = true
      if (ready === door) ready = undefined
      // The disposal is synchronous: the flush starts here and is left to finish; a cut one costs one reread at the next start.
      close?.().catch((e: unknown) => api.log(`issues: o fim da gravação falhou: ${(e as Error).message}`))
    }),
  ]
}
