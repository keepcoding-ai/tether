// Ratchet: what tether can do, a being of total reach can do through find, describe and run. The commands of the core and of the
// manifests, the verbs, the settings and the requests of the pipe are read from where they are declared, put in a real registry
// and asked for as such a being. What it cannot do is written below, one line each, and each line says which of three it is:
//   covered: <function>, <function>; <note>   another function does it; the test asks the registry for each one named
//   deliberate: <why>                         nothing is missing: it is plumbing, or means something only on the person's screen
//   gap: <what is missing>                    a being cannot do it and could
// A line that no longer applies fails too, so the lists always tell today's gaps. The last test prints them, counted.
//
// No window and no tetherd: the handlers never run, and what a registration asks for is answered by a stand-in.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { extensionsFunctions } from '../../app/main/functions/extensions.ts'
import { SETTING_FUNCTION, settingsFunctions } from '../../app/main/functions/settings.ts'
import { appCommands } from '../../app/renderer/app-commands.ts'
import { commandFromContribution, type Command } from '../../app/renderer/commands.ts'
import { COMMAND_FUNCTION, commandFunction } from '../../app/renderer/window-functions.ts'
import { workspaceCommands } from '../../app/renderer/workspace.ts'
import { CORE_SETTINGS } from '../../app/shared/core-settings.ts'
import type { FunctionInfo, JsonSchema } from '../../app/shared/functions.ts'
import { ConfigurationRegistry } from '../../app/shared/vscode-configuration-registry.ts'
import { registerBoardRequests } from '../../extensions/boards/daemon/requests.ts'
import { registerBoardVerbs } from '../../extensions/boards/daemon/verbs.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { registerVerbs as registerChannelVerbs } from '../../extensions/channels/daemon/verbs.ts'
import { paneCommands } from '../../extensions/channels/renderer/pane-commands.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { registerVerbs as registerAgentVerbs } from '../../extensions/for-agents/daemon/verbs.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { registerIssueRequests } from '../../extensions/issues/daemon/requests.ts'
import { registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { activate as activatePause } from '../../extensions/pause/daemon.ts'
import { ORIGIN } from '../../extensions/remote/rules.ts'
import { CHAT_REQUEST } from '../../extensions/soul/chat-protocol.ts'
import { AskQueue } from '../../src/daemon/ask.ts'
import { ASKER_RULES } from '../../src/daemon/asker-guard.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import type { DoorRequestContext } from '../../src/daemon/door/port.ts'
import { Reach, teachCore } from '../../src/daemon/door/reach.ts'
import { SlotKeys } from '../../src/daemon/door/slot-key.ts'
import type { VerbContribution } from '../../src/daemon/door/types.ts'
import { VerbRegistry } from '../../src/daemon/door/verbs.ts'
import { beingFunctions } from '../../src/daemon/functions/beings.ts'
import { processFunctions } from '../../src/daemon/functions/processes.ts'
import { FunctionRegistry } from '../../src/daemon/functions/registry.ts'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')

// ---- what is missing, and why --------------------------------------------------------------------

/** One reason for many ids. */
type Group = readonly [why: string, ids: string]
const listed = (groups: readonly Group[]): Map<string, string> => {
  const out = new Map<string, string>()
  for (const [why, ids] of groups) for (const id of ids.trim().split(/\s+/)) {
    assert.ok(!out.has(id), `${id} is twice in the list`)
    out.set(id, why)
  }
  return out
}

/** Commands with no input whose act has something to choose (`needsChoice`). An id here may also be of one the test cannot tell by itself. */
const COMMANDS = listed([
  // ----- core: panes and frames -----
  ['covered: command.pane.new', 'pane.new-tab'],
  ['covered: command.pane.new, command.pane.new-at-frame-edge, command.frame.new; an empty place is for the person to fill', `
    pane.split-empty.pane.left pane.split-empty.pane.right pane.split-empty.pane.above pane.split-empty.pane.below
    pane.split-empty.frame.left pane.split-empty.frame.right pane.split-empty.frame.above pane.split-empty.frame.below
    frame.new-empty.left frame.new-empty.right frame.new-empty.above frame.new-empty.below`],
  ['gap: no function brings a pane, by its id, to the front of the person\'s screen', `
    pane.next-tab pane.previous-tab pane.last pane.go.1 pane.go.2 pane.go.3 pane.go.4 pane.go.5 pane.go.6 pane.go.7 pane.go.8 pane.go.9
    frame.focus.left frame.focus.right frame.focus.above frame.focus.below pane.request`],
  ['covered: agents.restart', 'pane.restart'],
  ['gap: only the active pane is kept from being suspended, or allowed again', 'pane.no-suspend pane.allow-suspend'],
  ['gap: only the active pane is marked unread or read', 'pane.mark-unread pane.mark-read'],
  ['gap: the way a pane or a frame shows itself changes only for the active one', `
    pane.details frame.toggle-collapse frame.toggle-maximize group.view-tabs group.view-vertical group.view-horizontal`],
  ['deliberate: it fills the person\'s clipboard; the id and the folder of a pane are in agents.list', 'pane.copy-link pane.copy-folder'],
  ['deliberate: it opens the file manager of the system for the person', 'pane.open-folder'],
  // ----- core: desks, bars, projects, screens -----
  ['covered: command.desk.actions', 'desk.move-left desk.move-right desk.move-first desk.move-last'],
  ['deliberate: the id says which desk; its `when` only asks whether there are that many', `
    desk.next desk.previous desk.go.1 desk.go.2 desk.go.3 desk.go.4 desk.go.5 desk.go.6 desk.go.7 desk.go.8 desk.go.9`],
  ['deliberate: there is one of it, and its `when` only asks whether it is there', 'peek.close sidebar.left.toggle sidebar.right.toggle'],
  ['gap: only the current pad is moved or put back', 'pad.move-to-other-side pad.reset-location'],
  ['gap: only the project of the active pane is unpinned', 'workspace.toggle-pin'],
  ['gap: no function creates, edits or deletes a launch profile', 'profiles.manage'],
  ['covered: command.sessions.search, command.pane.close, command.pane.hibernate, command.pane.asleep, command.pause.start', 'sessions.menu sessions.manage'],
  // ----- extensions -----
  ['deliberate: its argument is the pill\'s own, for opening without closing', 'efforts.open-workbench'],
  ['gap: the path it takes as `arg` is not declared', 'explorer.reveal'],
  ['deliberate: it fills the person\'s clipboard with the row she selected', 'explorer.copy-path explorer.copy-relative-path'],
  ['gap: the pane or desk it takes as `arg` ({ kind, id }) is not declared', `
    for-agents.take for-agents.return for-agents.keep for-agents.pause for-agents.resume for-agents.go-to-owner for-agents.inventory for-agents.direct`],
  ['covered: agents.revoke', 'for-agents.revoke'],
  ['deliberate: it takes every pane the person holds; there is nothing to choose', 'for-agents.return-all'],
  ['gap: only the active note opens its preview or its source', 'markdown.preview markdown.preview.side markdown.source'],
  ['gap: only the active note is saved at once; command.note.write saves what it writes', 'note.save'],
  ['covered: command.note.prefs', `
    note.minimap note.minimap.reset note.line-numbers note.line-numbers.reset note.word-wrap note.word-wrap.reset note.big-headings note.fit-narrow
    note.collapse-frontmatter note.prefs.reset note.outline.dock`],
  ['gap: only the active note changes its mode', 'note.mode.raw note.mode.formatted note.mode.rich note.mode.cycle'],
  ['deliberate: it moves the person inside the editor she is in; command.note.read gives the text', 'note.outline note.find note.find.next note.find.prev'],
  ['covered: command.note.open, command.explorer.new-pane; the box is for the person', 'palette.quick-open quick-actions.open'],
  ['deliberate: how the one Regency panel in view shows itself', 'regency.immersion regency.fold-all regency.unfold-all regency.one-open'],
  ['gap: only the result with the focus is replaced', 'search.replace'],
  ['covered: command.channels.react.last, channels.react', `
    channels.react channels.react.seen channels.react.agree channels.react.done channels.react.disagree channels.react.question`],
])

/** Commands that are registered outside a manifest: the files that do it, and what becomes of those commands. */
const COMMAND_SITES: Readonly<Record<string, string>> = {
  'app/renderer/main.ts': 'the core\'s lists, read here; the toggle of each pad and of each system desk, of the house and with no choice; the port of the extensions',
  'extensions/channels/renderer/local-panes.ts': 'paneCommands, read here',
  'extensions/computer/renderer.ts': 'covered: agents.computer',
  'extensions/note/renderer.ts': 'deliberate: the keys of the editor with the focus; command.note.write changes the text of a note',
  'extensions/sync/renderer.ts': 'the commands of its manifest, each with a `when` of its own',
}

/** Verbs a being of total reach is not offered, by `<ns>.<name>`. */
const VERBS = listed([])

/** Setting keys with no function of their own. */
const SETTINGS = listed([])

/** Requests of the pipe with no function of the same name (`named`). An `ext-request` is `<extension>/<name>`. */
const REQUESTS = listed([
  // ----- the pipe itself -----
  ['deliberate: plumbing, the handshake and the health of the pipe', 'auth hello probe debug-block'],
  ['deliberate: plumbing, the stream of a terminal to the view that shows it', 'attach detach resize typed proc-detach'],
  ['deliberate: plumbing, what the app tells tetherd of its own state', `
    desk-map set-want agent-opened place-for-agent habits habit habits-apply agent-names seen`],
  ['deliberate: plumbing, how the functions and the verbs themselves travel', 'functions-offer function-result verb verb-list ext-request'],
  ['deliberate: plumbing, where an extension keeps its data; its verbs and commands are the acts', 'object-get object-set'],
  ['deliberate: plumbing, the hold while the person answers a box only she can answer', 'decision-hold decision-release'],
  ['deliberate: upkeep of the tether itself, by its own update and its own app', 'handoff agents-reload proc-host proc-host-stop'],
  // ----- panes and sessions -----
  ['covered: agents.list', 'list sessions-summary'],
  ['covered: command.sessions.search', 'sessions-query'],
  ['covered: agents.context', 'context'],
  ['covered: agents.open, command.pane.new', 'create'],
  ['covered: agents.wake', 'start'],
  ['covered: agents.restart', 'restart'],
  ['covered: agents.close, agents.hibernate, agents.suspend', 'stop'],
  ['covered: agents.close', 'forget'],
  ['covered: agents.read-screen', 'read-screen'],
  ['covered: agents.type, agents.keys', 'input'],
  ['covered: command.pane.rename', 'rename-slot'],
  ['covered: agents.label', 'set-slot-labels'],
  ['covered: command.pane.switch-profile', 'set-profile'],
  ['covered: command.daemon.restart, command.app.quit-all', 'shutdown'],
  ['gap: the emblem and the color of a pane', 'set-slot-identity'],
  ['gap: marking a pane unread, by its id', 'unseen'],
  // ----- the house -----
  ['gap: the launch profiles are neither listed nor changed', 'profiles-list profile-save profile-delete'],
  ['gap: a pause under way is not read, left by one pane, cancelled, resumed nor given more time', 'pause-get pause-remove pause-cancel pause-resume pause-more-answer'],
  ['gap: the patrol of a pane is not read, set nor turned off', 'ronda-get ronda-set ronda-off'],
  ['gap: the numbers of the performance ruler; command.perf.show only opens the screen', 'perf'],
  ['gap: the output of a process is not read', 'proc-attach'],
  ['gap: the problems of the processes, and the answer to one', 'proc-problems proc-problem'],
  ['gap: the reserve of deleted processes is not read, given back nor emptied', 'proc-resources proc-reserved proc-restore proc-empty'],
  ['gap: the mark of a process that ended is not cleared', 'proc-seen'],
  // ----- the core's and the extensions' own requests -----
  ['deliberate: the person\'s answer to what was asked of her; given by an agent it would mean nothing', 'core/ask:items core/ask:answer'],
  ['covered: channels.read', 'channels/history'],
  ['covered: agents.interrupt', 'channels/interrupt'],
  ['gap: the star of a channel', 'channels/star'],
  ['gap: the reserved conversation of a channel', 'channels/reserve channels/unreserve'],
  ['gap: sharing speeches of a channel with another', 'channels/share'],
  ['gap: editing and deleting a speech', 'channels/edit channels/delete'],
  ['gap: the pinned speeches of a channel', 'channels/pin channels/unpin channels/pins'],
  ['deliberate: what the person has seen, and what waits for her eyes', 'channels/asks channels/marks channels/seen issues/seen issues/vision-seen'],
  ['deliberate: plumbing, what follows a desk that changed its id, and whose each desk is', 'issues/desk-rehome issues/desk-owners'],
  ['covered: issues.read', 'issues/activity'],
  ['gap: the path of an attachment of an issue on the disk', 'issues/path'],
  ['gap: putting back the vision of an issue as it was', 'issues/vision-restore'],
  ['covered: agents.send', 'issues/discuss'],
  ['gap: deleting a board', 'boards/remove'],
  ['gap: ending or taking back the delivery of a board to an agent', 'boards/hands'],
  ['covered: boards.read, issues.list', 'boards/issues boards/more boards/handstate boards/folders'],
  ['covered: issues.read', 'boards/peek'],
  ['covered: issues.set, issues.close, issues.reopen, issues.resolve, issues.approve, issues.return', 'boards/act'],
  ['deliberate: plumbing, which board is on the screen and what the person chose in it', 'boards/watch boards/unwatch boards/choice'],
  ['deliberate: plumbing, the folders a being\'s file may come from', 'browser/file-reach'],
  ['covered: agents.computer', 'computer/setServe'],
  ['gap: the control of the computer is not read, paused, resumed nor taken from an agent', 'computer/status computer/pause computer/resume computer/stopTurn'],
  ['gap: the sessions of computer use are not read, closed, reopened, deleted nor given back', `
    computer/log computer/shot computer/export computer/resources computer/sessions computer/restore computer/empty computer/release computer/close computer/reopen`],
  ['gap: what fills the context of an agent; agents.context gives only the measure', 'context/head'],
  ['deliberate: plumbing, the app\'s answers and the desk panes that come back', 'for-agents/hibernated for-agents/resume-panes for-agents/touch'],
  ['covered: command.for-agents.take, command.for-agents.return, command.for-agents.keep, agents.revoke; the commands carry their own gap', 'for-agents/gesture'],
  ['deliberate: plumbing, the feed of the Direto to the view that shows it', 'for-agents/direct.open for-agents/direct.close'],
  ['covered: agents.last-answer', 'for-agents/last-answer'],
  ['covered: agents.last-answer, agents.read-screen', 'for-agents/direct.read'],
  ['covered: agents.request', 'for-agents/direct.card'],
  ['covered: agents.send', 'for-agents/direct.send'],
  ['covered: agents.answer', 'for-agents/direct.answer'],
  ['covered: agents.keys', 'for-agents/direct.keys for-agents/direct.reply'],
  ['covered: agents.interrupt', 'for-agents/direct.interrupt'],
  ['gap: the model, the effort and the mode of an open agent; only by typing the command of its engine', 'for-agents/direct.controls for-agents/direct.control'],
  ['covered: command.sessions.search', 'note/list'],
  ['deliberate: plumbing, the app says a note was written on the disk', 'note/saved'],
  ['deliberate: plumbing, the notice of a pause on its way to the agent', 'pause/notice'],
  ['deliberate: plumbing, the folder of this tether', 'processes/home'],
  ['deliberate: plumbing, the tree the app publishes and the acts of a device from afar on their way to the app', `
    regency/tree.publish regency/act.take regency/act.done regency/shot`],
  ['covered: agents.list', 'regency/tree.read'],
  ['gap: reopening and forgetting a closed session by its id; the other acts have functions', 'regency/act'],
  ['gap: the profiles there are to create with', 'regency/create.options'],
  ['gap: the access from afar and its devices; command.remote.devices.show only opens the screen', `
    remote/remote.status remote/remote.on remote/remote.off remote/device.list remote/device.revoke remote/device.scopes remote/session.end`],
  ['deliberate: a device is paired by the person, who compares the code on both screens', 'remote/pair.begin remote/pair.sas remote/pair.cancel remote/pair.state'],
  ['gap: the chats of the Soul', `
    soul/chat.open soul/chat.resume soul/chat.close soul/chat.read soul/chat.conversations soul/chat.send soul/chat.interrupt soul/chat.answer soul/chat.control`],
])

/** Fields that seem to name something of somebody and have no target: `<function> <field>`. */
const FIELDS = listed([
  ['deliberate: the name of a desk that does not exist yet', 'command.regency.create#newDesk'],
  ['deliberate: how hard the model thinks, not a unit of work', 'agents.open#effort'],
  ['deliberate: how far a being reaches, not a desk', 'being.add#desks being.reach#desks'],
  ['deliberate: a name written on the card of a process, which gives no access to who bears it', 'proc.list#owner proc.start#note.owner proc.note#note.owner proc.adopt#note.owner'],
  ['deliberate: a path on the disk, and the pill of the workbench: nothing the reach knows', 'command.explorer.reveal#arg command.efforts.open-workbench#arg'],
  ['gap: a hole in the reach: a being with the house and only its own desks names a pane of others here', 'command.for-agents.go-to-owner#arg'],
])

/** Where a verb asks the reach about a field: by `<ns>#<field>`, the file and a piece of it. */
const PANES_IN_SIGHT = ['extensions/channels/daemon/sight.ts', "sight.sees('pane', id)"] as const
const DESKS_IN_SIGHT = ['extensions/channels/daemon/sight.ts', "sight.sees('desk', d.id)"] as const
const ISSUES_IN_SIGHT = ['extensions/issues/daemon/ops.ts', "ctx.sight.sees('issue', id)"] as const
const ROOMS_IN_SIGHT = ['extensions/issues/daemon/beings.ts', "sight.sees('channel', ch.id)"] as const
const BOARD_ISSUES = ['extensions/boards/daemon/beings.ts', 'door.list(q, (s) => issue(s.id)'] as const
const MEMBERS = ['extensions/channels/daemon/verbs/common.ts', 'export function whoByRef('] as const
const AGENT = ['extensions/channels/daemon/verbs/common.ts', 'export function resolveAgent('] as const
const DESK_OF_DOOR = ['src/daemon/door/desks.ts', "reach.hides('desk', d.id)"] as const
const VERB_CHECKS: Readonly<Record<string, readonly [file: string, piece: string]>> = {
  'channels#canal': ['extensions/channels/daemon/verbs/common.ts', "reached(deps, caller, 'channel', ch.id)"],
  'channels#agent': AGENT, 'channels#members': AGENT, 'channels#to': MEMBERS,
  'channels#target.desks': ['extensions/channels/daemon/fanout.ts', "sees(who, { kind: 'pane', id: a.id })"],
  'efforts#effort': ['extensions/efforts/daemon/beings.ts', "sight.sees('effort', id)"],
  'efforts#efforts': ['extensions/efforts/daemon/beings.ts', "sight.sees('effort', id)"],
  'efforts#owner': PANES_IN_SIGHT, 'efforts#agent': PANES_IN_SIGHT, 'efforts#desk': DESKS_IN_SIGHT,
  'issues#issue': ISSUES_IN_SIGHT, 'issues#back': ISSUES_IN_SIGHT, 'issues#back.issue': ISSUES_IN_SIGHT,
  'issues#hold.wait.issue': ['extensions/issues/daemon/store.ts', '!who.hides!(f.id)'],
  'issues#owner': PANES_IN_SIGHT, 'issues#filter.owner': PANES_IN_SIGHT, 'issues#desk': DESKS_IN_SIGHT,
  'issues#filter.desk': ['extensions/issues/daemon/ops.ts', "!sight.sees('desk', a.desk)"],
  'issues#channel': ROOMS_IN_SIGHT, 'issues#filter.channel': ROOMS_IN_SIGHT,
  'boards#board': ['extensions/boards/daemon/beings.ts', "sight.sees('board', id)"],
  'boards#desk': ['extensions/boards/daemon/beings.ts', "sight.sees('desk', desk)"],
  // A filter is kept as it is written: what a board shows of it is asked issue by issue.
  'boards#filter': BOARD_ISSUES, 'boards#filter.agent': BOARD_ISSUES, 'boards#filter.desk': BOARD_ISSUES, 'boards#ids': BOARD_ISSUES,
  'boards#agent': PANES_IN_SIGHT,
  'agents#guia': ['extensions/for-agents/daemon/verbs/common.ts', 'export function poolOf('],
  'agents#to': ['extensions/for-agents/daemon/verbs/give.ts', 'export function agentNamed('],
  'agents#from': ['extensions/for-agents/daemon/verbs/open.ts', 'deps.store.commandsDesk(caller.slotId, cameFrom)'],
  'agents#desk': DESK_OF_DOOR,
  'desks#desk': ['extensions/for-agents/daemon/verbs/hibernate.ts', 'deps.store.commandsDesk(caller.slotId, d.id)'],
  'pause#pane': ['extensions/pause/daemon.ts', "sees(caller.being.id, { kind: 'pane', id: pane })"],
}

// ---- what there is -------------------------------------------------------------------------------

/** Answers anything with itself: for what a declaration is given and does not use until it runs. */
const standIn = (): never => new Proxy(function () {}, {
  get: (_t, k) => (k === Symbol.toPrimitive ? () => 'x' : k === 'then' || k === Symbol.iterator ? undefined : standIn()),
  apply: () => standIn(), construct: () => standIn(),
}) as never

const never = new Promise<never>(() => {})
const nothing = { dispose() {} }
const verbs: { ext: string; verb: VerbContribution }[] = []
const pairs = new Set<string>()
/** The door as an extension sees it, that keeps the verbs and the requests it is given. */
const doorOf = (ext: string): never => new Proxy({}, {
  get: (_t, k) => (k === 'verbs' ? { register: (verb: VerbContribution) => { verbs.push({ ext, verb }); return nothing }, instructions: () => nothing }
    : k === 'requests' ? { handle: (name: string) => { pairs.add(`${ext}/${name}`); return nothing } } : standIn()),
}) as never

registerChannelVerbs(doorOf('channels'), never)
registerChannelRequests(doorOf('channels'), never)
registerEffortVerbs(doorOf('efforts'), never)
registerEffortRequests(doorOf('efforts'), never)
registerIssueVerbs(doorOf('issues'), never)
registerIssueRequests(doorOf('issues'), never)
registerBoardVerbs(doorOf('boards'), never)
registerBoardRequests(doorOf('boards'), never)
registerAgentVerbs(doorOf('for-agents'), { store: standIn(), gate: standIn() })
activatePause(doorOf('pause'))
new AskQueue(doorOf('core')).register({ add: (d: unknown) => d } as never)

/** The files that register verbs: each one was called above. */
const VERB_SITES = [
  'extensions/boards/daemon/verbs.ts', 'extensions/channels/daemon/verbs.ts', 'extensions/efforts/daemon/verbs.ts', 'extensions/for-agents/daemon/verbs.ts',
  'extensions/issues/daemon/verbs.ts', 'extensions/pause/daemon.ts', 'src/daemon/ask.ts',
]
/** The files that register requests by a name kept in a variable: called above, or the names they go through. */
const REQUEST_LOOPS: Readonly<Record<string, readonly string[]>> = {
  'extensions/boards/daemon/requests.ts': [], 'extensions/channels/daemon/requests.ts': [], 'extensions/efforts/daemon/requests.ts': [], 'extensions/issues/daemon/requests.ts': [],
  'extensions/remote/daemon.ts': Object.keys(ORIGIN), 'extensions/soul/serve/chat-service.ts': Object.values(CHAT_REQUEST),
}

const SKIP = new Set(['node_modules', 'vendor', 'library', 'dist'])
function sourcesUnder(dir: string, out = new Map<string, string>()): Map<string, string> {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) sourcesUnder(`${dir}/${e.name}`, out) }
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.set(`${dir}/${e.name}`, readFileSync(join(ROOT, dir, e.name), 'utf8'))
  }
  return out
}
const EXTENSIONS = sourcesUnder('extensions')
const SOURCES = new Map([...EXTENSIONS, ...sourcesUnder('src'), ...sourcesUnder('app/shared'), ...sourcesUnder('app/renderer')])
const extensionOf = (file: string): string => (file.startsWith('extensions/') ? file.split('/')[1]! : 'core')

/** The text a source names: a literal, a constant or a field of a constant, looked for in the same extension first. */
function textNamed(expr: string, file: string): string | undefined {
  const literal = /^'([^']+)'$/.exec(expr)?.[1]
  if (literal !== undefined) return literal
  const [name, field] = expr.split('.') as [string, string | undefined]
  if (!/^[A-Z]\w*$/.test(name)) return undefined
  const real = new RegExp(`\\b(\\w+) as ${name}\\b`).exec(SOURCES.get(file)!)?.[1] ?? name
  const near = `extensions/${extensionOf(file)}/`
  const order = [...SOURCES].sort(([a], [b]) => Number(b.startsWith(near)) - Number(a.startsWith(near)))
  const shape = field === undefined ? new RegExp(`\\bconst ${real} = '([^']+)'`) : new RegExp(`\\bconst ${real} = \\{[^}]*?\\b${field}: '([^']+)'`)
  for (const [, text] of order) { const found = shape.exec(text)?.[1]; if (found !== undefined) return found }
  return undefined
}

for (const [file, text] of SOURCES) {
  if (!file.startsWith('extensions/')) continue
  for (const m of text.matchAll(/\brequests\.handle(?:<[^(]*>)?\(\s*([^,()]+),/g)) {
    if (REQUEST_LOOPS[file]) { for (const n of REQUEST_LOOPS[file]!) pairs.add(`${extensionOf(file)}/${n}`); continue }
    const name = textNamed(m[1]!.trim(), file)
    if (name !== undefined) pairs.add(`${extensionOf(file)}/${name}`)
    else throw new Error(`${file} registers the request ${m[1]!.trim()}, whose name the test cannot read: write it as a constant, or add the file to REQUEST_LOOPS`)
  }
}

const commands: Command[] = [
  ...appCommands(standIn()), ...workspaceCommands(standIn()), ...paneCommands(standIn(), () => undefined, () => []),
  ...manifests.flatMap((m) => (m.contributes?.commands ?? []).map((c) => commandFromContribution(c, () => undefined))),
]

/** The commands whose handler reads the argument it gets though no input tells of it, by what the source of each says. */
const readsArg = new Set<string>()
for (const [file, text] of EXTENSIONS) {
  for (const m of text.matchAll(/\bregisterCommand\(([^,()]+), (?:async )?\(\w+(?:: \w+)?, ([A-Za-z]\w*)/g)) {
    const id = textNamed(m[1]!.trim(), file)
    if (id !== undefined) readsArg.add(id)
    // A name in a variable: every command this file names by its id, or by the last word of it, goes through that handler.
    else for (const c of commands) if (c.id.startsWith(`${extensionOf(file)}.`) && [c.id, c.id.split('.').at(-1)!].some((s) => text.includes(`'${s}'`))) readsArg.add(c.id)
  }
}

/**
 * Whether a command with no input has something to choose. It has none when it is of the house (it acts on nothing of a desk),
 * its title does not end in "…" (the mark of one that opens a box), it has no `when` (which asks about what is on the screen) and
 * its handler reads no argument.
 */
const needsChoice = (c: Command): boolean => c.scope !== 'house' || c.title.endsWith('…') || c.when !== undefined || readsArg.has(c.id)

const settings = new ConfigurationRegistry()
settings.registerConfiguration(CORE_SETTINGS)
for (const m of manifests) if (m.contributes?.settings) settings.registerConfiguration({ id: m.id, title: m.displayName, properties: m.contributes.settings })
/** Stands for the value of every secret: no answer may hold it. */
const HIDDEN = 'the value of a secret'
const mainFunctions = [
  ...settingsFunctions({
    list: () => ({ errors: [], entries: settings.properties().map((p) => ({ key: p.key, node: p.node, nodeTitle: p.node, schema: p.schema, value: p.schema.secret ? HIDDEN : p.schema.default, configured: false })) }),
    write: () => ({ ok: true }), saved: async () => true,
  }),
  ...extensionsFunctions(standIn()),
]

const ME = { id: 'being-test', name: 'test' }
const caller = beingFunctionCaller(ME)
const reach = new Reach()
teachCore(reach, {
  recordOf: () => ({ desks: 'all', house: 'yes' }), deskExists: () => true, paneExists: () => true,
  ownerOf: () => undefined, paneOwnerOf: () => undefined, deskOf: () => undefined, openerOf: () => undefined,
})
const verbRegistry = new VerbRegistry({ keys: new SlotKeys(), stateOf: () => undefined, reach })
for (const { ext, verb } of verbs) verbRegistry.register(ext, verb)
const registry = new FunctionRegistry({ verbs: verbRegistry, reach, log: () => {} })
const coreFunctions = [...processFunctions(async () => ({})), ...beingFunctions({ registry: () => undefined, home: ROOT, total: () => true, log: () => {} })]
registry.declare(coreFunctions)
const refused = (['main', 'window'] as const).flatMap((host) => {
  const functions: FunctionInfo[] = host === 'window' ? commands.map(commandFunction) : mainFunctions.map(({ run: _run, ...f }) => ({ ...f, host }))
  const ctx = { client: 'app', conn: 1, send: () => {} } as unknown as DoorRequestContext
  return (registry.handleOffer({ t: 'functions-offer', id: 1, host, functions }, ctx) as { refused?: { id: string; why: string }[] }).refused ?? []
})
/** The function as a being of total reach reads it. */
const offered = (id: string): FunctionInfo | undefined => registry.describe(caller, id)

/** The function a request has by its name alone: `proc-stop` is `proc.stop`, `channels/say` is `channels.say` or the command `channels.say`. */
function named(request: string): string | undefined {
  const [ns, ...rest] = request.replace('/', '-').split('-')
  const name = request.includes('/') ? request.slice(request.indexOf('/') + 1) : rest.join('-')
  const id = `${request.includes('/') ? extensionOfPair(request) : ns}.${name.replaceAll('_', '-')}`
  return [id, `${COMMAND_FUNCTION}${id}`].find((f) => { const info = offered(f); return info !== undefined && !info.undeclaredInput })
}
const extensionOfPair = (pair: string): string => pair.slice(0, pair.indexOf('/'))

interface Field { path: string; name: string; schema: JsonSchema }
/** Every field of an input, the ones inside objects, lists and alternatives too. */
function fieldsOf(schema: unknown, at = ''): Field[] {
  const s = (schema ?? {}) as { properties?: Record<string, JsonSchema>; items?: unknown; anyOf?: unknown[] }
  return [
    ...Object.entries(s.properties ?? {}).flatMap(([name, sub]) => [{ path: at + name, name, schema: sub }, ...fieldsOf(sub, `${at}${name}.`)]),
    ...(s.items ? fieldsOf(s.items, at) : []), ...(s.anyOf ?? []).flatMap((x) => fieldsOf(x, at)),
  ]
}
const THING_WORD = /^(panes?|guias?|desks?|mesas?|channels?|canal|canais|rooms?|issues?|boards?|efforts?|agents?|members?|owner|voters)$/
const THING_TOLD = /\b(slot ids?|(pane|desk|channel|issue|board|effort) ids?|ids? of (the |a |an |any |each |one )?([a-z']+ ){0,3}(pane|desk|channel|issue|board|effort|agent)s?|(pane|desk|channel|issue|board|effort|agent)s?:? (its|\(its?|\(slot|\(id|by )|member names?)/i
const namesThing = ({ name, schema }: Field): boolean =>
  name.split(/(?=[A-Z])|[_-]/).some((w) => THING_WORD.test(w.toLowerCase())) || THING_TOLD.test(typeof schema.description === 'string' ? schema.description : '')

// ---- the checks ----------------------------------------------------------------------------------

const KIND = /^(covered|deliberate|gap): \S/
/** What is wrong with a list: a line with no kind, a function it names and is not there, an id that no longer needs a line. */
function badLines(list: ReadonlyMap<string, string>, applies: (id: string) => boolean): string[] {
  return [...list].flatMap(([id, why]) => {
    if (!KIND.test(why)) return [`${id}: begin its reason with "covered: ", "deliberate: " or "gap: "`]
    if (!applies(id)) return [`${id}: take its line out of the list, it no longer applies`]
    const by = /^covered: ([^;]+)/.exec(why)?.[1]!.split(',').map((f) => f.trim()) ?? []
    return by.filter((f) => !offered(f)).map((f) => `${id}: name another function in its line, a being is not offered ${f}`)
  })
}
const none = (problems: readonly string[], what: string): void => assert.deepEqual(problems, [], `${what}:\n${problems.join('\n')}`)
/** The files with a match, by their path from the root. */
const filesWith = (shape: RegExp): string[] => [...SOURCES].filter(([, text]) => shape.test(text)).map(([file]) => file).sort()

test('the registry takes every function that is offered', () => {
  none(refused.map((r) => `${r.id}: declare it as the registry takes it (${r.why})`), 'functions left out of the registry')
})

test('every command declares its input, has nothing to choose, or is in the list', () => {
  const open = new Set(commands.filter((c) => !c.input).map((c) => c.id))
  none(commands.filter((c) => !c.input && needsChoice(c) && !COMMANDS.has(c.id)).map((c) => `${c.id}: declare its input (an empty one says there is nothing to choose), or add it to COMMANDS with a reason`), 'commands a being cannot fully run')
  none(commands.filter((c) => !offered(COMMAND_FUNCTION + c.id)).map((c) => `${c.id}: make it a function a being of total reach is offered`), 'commands that are no function')
  none(badLines(COMMANDS, (id) => open.has(id)), 'lines of COMMANDS')
  none(filesWith(/(?<!\w)commands\.register\(/).filter((f) => !Object.hasOwn(COMMAND_SITES, f)).map((f) => `${f}: declare its commands in the manifest, or add the file to COMMAND_SITES`), 'commands registered outside a manifest')
  none(Object.keys(COMMAND_SITES).filter((f) => !/(?<!\w)commands\.register\(/.test(SOURCES.get(f) ?? '')).map((f) => `${f}: take it out of COMMAND_SITES, it registers no command`), 'lines of COMMAND_SITES')
})

test('every verb is offered to a being of total reach, or is in the list', () => {
  const missing = new Set(verbs.map(({ verb }) => `${verb.ns}.${verb.name}`).filter((id) => !offered(id)))
  none([...missing].filter((id) => !VERBS.has(id)).map((id) => `${id}: offer it with \`beings: true\` or \`'total'\` and the exit mcp, or add it to VERBS with a reason`), 'verbs a being has not')
  none(badLines(VERBS, (id) => missing.has(id)), 'lines of VERBS')
  const sites = filesWith(/\bverbs\.register\(/).filter((f) => f !== 'src/daemon/door/host.ts')
  assert.deepEqual(sites, [...VERB_SITES].sort(), 'call the registration of each file that registers verbs, and name the file in VERB_SITES')
})

test('every setting has its function, and the value of a secret is written and never read', async () => {
  const missing = new Set(settings.properties().map((p) => p.key).filter((key) => !offered(SETTING_FUNCTION + key)))
  none([...missing].filter((key) => !SETTINGS.has(key)).map((key) => `${key}: offer ${SETTING_FUNCTION}${key}, or add it to SETTINGS with a reason`), 'settings a being cannot reach')
  none(badLines(SETTINGS, (key) => missing.has(key)), 'lines of SETTINGS')
  const secrets = settings.properties().filter((p) => p.schema.secret)
  assert.ok(secrets.length > 0, 'no secret setting was read')
  for (const { key } of secrets) {
    const own = mainFunctions.find((f) => f.id === SETTING_FUNCTION + key)!
    assert.equal(offered(own.id)?.secret, true, `${key}: mark its function secret`)
    assert.ok(Object.hasOwn(own.input.properties as object, 'value'), `${key}: let its function write it`)
    assert.ok(!JSON.stringify(await own.run({})).includes(HIDDEN), `${key}: its function answers the value; answer only whether it is filled`)
  }
})

test('every request of the pipe has a function, or is in the list', () => {
  const all = [...Object.keys(ASKER_RULES), ...pairs]
  const without = new Set(all.filter((r) => named(r) === undefined))
  none([...without].filter((r) => !REQUESTS.has(r)).map((r) => `${r}: make it a function, or add it to REQUESTS with the function that covers it or a reason`), 'requests a being cannot make')
  none(badLines(REQUESTS, (r) => without.has(r)), 'lines of REQUESTS')
})

/** The fields that name something and have no declared target, as `<function>#<field>`. */
function undeclared(): { id: string; check?: string }[] {
  const told = (id: string, input: unknown, targets?: Readonly<Record<string, string>>) =>
    fieldsOf(input).filter((f) => namesThing(f) && !Object.hasOwn(targets ?? {}, f.path)).map((f) => ({ id: `${id}#${f.path}` }))
  return [
    ...commands.flatMap((c) => told(COMMAND_FUNCTION + c.id, c.input, c.targets)),
    // A generic input is refused to a being of less reach only where the scope is `desk`; `person` is not there for it.
    ...commands.filter((c) => !c.input && c.scope === 'house' && readsArg.has(c.id)).map((c) => ({ id: `${COMMAND_FUNCTION}${c.id}#arg` })),
    ...coreFunctions.flatMap(({ info }) => told(info.id, info.input, info.targets)),
    ...mainFunctions.flatMap((f) => told(f.id, f.input, f.targets)),
    ...verbs.flatMap(({ verb }) => told(`${verb.ns}.${verb.name}`, verb.input).map(({ id }) => ({ id, check: `${verb.ns}${id.slice(id.indexOf('#'))}` }))),
  ]
}

test('every field that names a pane, a desk, a channel, an issue, a board or an effort is asked of the reach, or is in the list', () => {
  const fields = undeclared()
  const checked = (f: { check?: string }): boolean => f.check !== undefined && Object.hasOwn(VERB_CHECKS, f.check)
  none(fields.filter((f) => !checked(f) && !FIELDS.has(f.id)).map((f) => (f.check
    ? `${f.id}: ask the reach about it in the verb and say where in VERB_CHECKS, or add it to FIELDS with a reason`
    : `${f.id}: declare it in \`targets\`, or add it to FIELDS with a reason`)), 'fields nobody asks the reach about')
  const open = new Set(fields.filter((f) => !checked(f)).map((f) => f.id))
  none(badLines(FIELDS, (id) => open.has(id)), 'lines of FIELDS')
  const used = new Set(fields.map((f) => f.check))
  none(Object.entries(VERB_CHECKS).flatMap(([key, [file, piece]]) => [
    ...(used.has(key) ? [] : [`${key}: take it out of VERB_CHECKS, no verb has the field`]),
    ...(existsSync(join(ROOT, file)) && readFileSync(join(ROOT, file), 'utf8').includes(piece) ? [] : [`${key}: say in VERB_CHECKS where the verb asks the reach now, ${file} has no ${piece}`]),
  ]), 'lines of VERB_CHECKS')
})

test('the checker accuses what is new, what is stale and what is badly written', () => {
  const bare = commandFromContribution({ command: 'x.y', title: 'Fazer', category: 'X', icon: 'x' }, () => undefined)
  assert.equal(needsChoice(bare), true) // of a desk, on what is active
  assert.equal(needsChoice({ ...bare, scope: 'house' }), false)
  assert.equal(needsChoice({ ...bare, scope: 'house', title: 'Fazer…' }), true)
  assert.equal(needsChoice({ ...bare, scope: 'house', when: () => true }), true)
  assert.ok(readsArg.has('explorer.reveal') && readsArg.has('for-agents.go-to-owner') && !readsArg.has('explorer.focus'))
  assert.equal(named('proc-stop'), 'proc.stop')
  assert.equal(named('efforts/edit_decision'), 'efforts.edit-decision')
  assert.equal(named('channels/deafen'), 'command.channels.deafen')
  assert.equal(named('proc-problems'), undefined)
  assert.ok(namesThing({ path: 'a', name: 'browserFor', schema: { description: 'The id of the pane of the agent.' } }))
  assert.ok(!namesThing({ path: 'a', name: 'text', schema: { description: 'What to write.' } }))
  const lines = listed([['because', 'a'], ['gap: x', 'b'], ['covered: proc.stop, no.such; note', 'c']])
  assert.deepEqual(badLines(lines, (id) => id !== 'b').map((l) => l.slice(0, 1)), ['a', 'b', 'c'])
})

test('the totals', (t) => {
  const plain = (all: number, list: ReadonlyMap<string, string>, name: string): void => {
    const of = (kind: string): string[] => [...list].filter(([, why]) => why.startsWith(kind)).map(([id]) => id)
    const [covered, deliberate, gaps] = [of('covered'), of('deliberate'), of('gap')] as const
    t.diagnostic(`${name}: ${all - deliberate.length - gaps.length} covered (${covered.length} by another function), ${deliberate.length} deliberate, ${gaps.length} gaps${gaps.length ? `: ${gaps.join(' ')}` : ''}`)
  }
  plain(commands.length, COMMANDS, 'commands')
  plain(verbs.length, VERBS, 'verbs')
  plain(settings.properties().length, SETTINGS, 'settings')
  plain(Object.keys(ASKER_RULES).length + pairs.size, REQUESTS, 'requests')
  const declared = commands.reduce((n, c) => n + Object.keys(c.targets ?? {}).length, 0)
  plain(declared + undeclared().length, FIELDS, 'fields')
})
