// The one table of remote operations (fio-spec 7.2, plano §2 "Escopos"): every request type of the remote protocol, with the
// scope a device needs, its presence class (7.3), whether it changes state, whether it is a gesture (E-11), the strict keys
// of its body and the pipe messages it may emit. The portal's gate decides by this table alone, by the 16-bit `op`, before
// the body is parsed. An `op` without a line is refused (0x02).
//
// Totality is a compile error, not a convention: OP_CODES is the protocol (the codes the wire carries) and OP_TABLE must
// have a line for each of its names (`satisfies` a mapped type), so a code added without a line, or a line without a
// declared scope, does not compile; test/unit/remote.scopes.test.ts checks the same at run time. The events (house →
// device) have their own table under the same rule. Pure: no node:*, no DOM.

import { AFAR_CODES, AFAR_EVT, AFAR_LINES, AFAR_RANGES } from './afar/index.ts'

/** The scope families a device may hold (plano §2). All on at pairing, adjustable on the machine. */
export const SCOPE_FAMILIES = [
  'attention', 'channels', 'regency:read', 'manage:agents', 'manage:desks', 'manage:procs', 'manage:destructive',
  'peek:terminal:read', 'peek:terminal:write', 'peek:browser',
  // No line asks it: a photo needs `peek:browser` at the gate, and the portal tells tetherd whether the device also holds
  // this one (the person's own browser tab, the "Você" tab); the app, which alone knows whose tab it is, refuses that tab
  // without it (src/remote/peek-browser.ts ShotRequest).
  'peek:browser:person',
  // The pocket app's chats (M2 "catálogo remoto"): what the house contributes to a remote screen and the live conversations,
  // read from tetherd's own state (the slots, the channels' marks), never from the Regency's tree. Last, so the earlier
  // families keep their bits (extensions/remote/rules.ts scopeBits).
  'chats',
  // The Direto from afar (tether de bolso): an agent's conversation as the for-agents extension reads it from its transcript
  // (extensions/for-agents/daemon/direct.ts). A family of its own, never bundled with `regency:read` nor `chats`: reading the
  // conversation is `direct`; writing to the agent and answering what it asks is `direct:write`. Last, so the bits above keep.
  'direct', 'direct:write',
  // Issues, boards and efforts from afar (tether de bolso, item 5): read them (`items`), and the person's small set of acts on
  // them (`items:write`: an issue's fields, an answer, an approval, a return, a close or a reopen; a card's move on a board;
  // an answer to an effort's decision; afar/items.ts adds the rest of the screen afar's, a new issue or effort among them). Never removing, never a path of the machine. Last, so the bits above keep.
  'items', 'items:write',
] as const
export type ScopeFamily = (typeof SCOPE_FAMILIES)[number]
/** The scope the portal reads to say `person` in a photo's request (src/remote/peek-browser.ts ShotRequest). */
export const PERSON_TAB_SCOPE: ScopeFamily = 'peek:browser:person'
/** The scopes a device needs to read a photo of a tab (and its chunks): losing either ends the kept photo. */
export const TAB_PHOTO_SCOPES: readonly ScopeFamily[] = ['peek:browser', PERSON_TAB_SCOPE]

/** The scope of a line. `session` is the family every session has: what remains when the session is locked. */
export type OpScope = 'session' | ScopeFamily

/** Presence classes (spec 7.3). `fresh-pair`: only in the session that concluded the pairing (7.4 point 1). */
export type PresenceClass = 'none' | 'unlocked' | 'window' | 'per-act' | 'fresh-pair'

/** The scopes each range of `op` may use (spec 7.2): 0x00 session, 0x01 attention, 0x02 channels, 0x03 regency, 0x04 management, 0x05 peek, 0x06 devices. */
export const RANGE_SCOPES: Readonly<Record<number, readonly OpScope[]>> = {
  0x00: ['session'],
  0x01: ['attention'],
  // Closing a channel from afar destroys (RR5): it reuses manage:destructive, as the devices' range does.
  0x02: ['channels', 'manage:destructive'],
  0x03: ['regency:read'],
  0x04: ['manage:agents', 'manage:desks', 'manage:procs', 'manage:destructive'],
  0x05: ['peek:terminal:read', 'peek:terminal:write', 'peek:browser', 'peek:browser:person'],
  // The devices reuse manage:destructive (spec 7.2): the wire fixes the code and the presence class, not this scope.
  0x06: ['manage:destructive'],
  0x07: ['chats', 'direct', 'direct:write'],
  0x08: ['items', 'items:write'],
  // The app's own screen, afar: a range per family, each in a file of its own (./afar/).
  ...AFAR_RANGES,
}

/** The request types of the remote protocol: name → 16-bit `op`. A name here needs a line in OP_TABLE to compile. */
export const OP_CODES = {
  'session.info': 0x0001,
  'admit.renew': 0x0002,
  'uv.challenge': 0x0003,
  'uv.assert': 0x0004,
  'uv.register': 0x0005,
  'device.revoke-self': 0x0006,
  'session.lock': 0x0007,
  'house.key-rotate.ack': 0x0008,
  'session.visible': 0x0009,
  'uv.ways': 0x000a,
  'attention.list': 0x0100,
  'attention.watch': 0x0101,
  'attention.push-key': 0x0102,
  'attention.push-on': 0x0103,
  'attention.push-off': 0x0104,
  'channels.marks': 0x0200,
  'channels.page': 0x0201,
  'channels.say': 0x0202,
  'channels.react': 0x0203,
  'channels.vote': 0x0204,
  'channels.poll': 0x0205,
  'channels.seen': 0x0206,
  'channels.file': 0x0207,
  'channels.upload': 0x0208,
  'channels.upload-cancel': 0x0209,
  // Managing a channel from afar (RR5, fio-spec 18): the person as she manages it in the app.
  'channels.create': 0x020a,
  'channels.join': 0x020b,
  'channels.remove': 0x020c,
  'channels.mute': 0x020d,
  'channels.unmute': 0x020e,
  'channels.close': 0x020f,
  'channels.reopen': 0x0210,
  'channels.poll-close': 0x0211,
  // The person's star on a channel: a preference of hers, with no effect on the members.
  'channels.star': 0x0212,
  'channels.rename': 0x0213,
  'channels.give': 0x0214,
  // The card of a user of the rooms, read only: a card is written on the machine (`user-card-set` has no line).
  'users.card': 0x0215,
  'regency.tree': 0x0300,
  // Management (RR5 5.2, fio-spec 16): direct acts on tetherd, each one pipe message of its own.
  'agents.stop': 0x0400,
  'agents.start': 0x0401,
  'agents.restart': 0x0402,
  'agents.rename': 0x0403,
  'agents.forget': 0x0404,
  'ronda.get': 0x0410,
  'ronda.set': 0x0411,
  'ronda.off': 0x0412,
  'procs.list': 0x0420,
  'procs.info': 0x0421,
  'procs.start': 0x0422,
  'procs.stop': 0x0423,
  'procs.stop-force': 0x0424,
  'procs.restart': 0x0425,
  'procs.restart-force': 0x0426,
  'procs.use': 0x0427,
  'procs.release': 0x0428,
  'procs.forget': 0x0429,
  'procs.forget-force': 0x042a,
  // "Novo processo" from afar (RR5 5.5, fio-spec 18): a recipe of the person's, its env by name and value, never echoed.
  'procs.new': 0x042b,
  // The gestures only the app knows (RR5 5.1, fio-spec 17): through tetherd to the app's bridge, `regency/act`.
  'desks.hibernate': 0x0430,
  'desks.wake': 0x0431,
  'desks.create': 0x0432,
  'desks.rename': 0x0433,
  'desks.color': 0x0434,
  'desks.close': 0x0435,
  'panes.hibernate': 0x0440,
  'panes.wake': 0x0441,
  'panes.suspend': 0x0442,
  'panes.move': 0x0443,
  'panes.close': 0x0444,
  'panes.label': 0x0445,
  'closed.reopen': 0x0448,
  'closed.forget': 0x0449,
  'owners.give': 0x0450,
  'owners.revoke': 0x0451,
  'owners.take': 0x0452,
  'owners.return': 0x0453,
  // "+ Novo" from afar (RR5 5.3, fio-spec 18): the choices, then an agent or a terminal (tetherd alone), a note or a tab (the app).
  'create.options': 0x0460,
  'create.agent': 0x0461,
  'create.terminal': 0x0462,
  'create.note': 0x0463,
  'create.browser': 0x0464,
  // RR5 M-3: an agent with a profile "sem restrições", with a proof of the act (tetherd refuses one by `create.agent`).
  'create.agent-unrestricted': 0x0465,
  // Peeking at a terminal (RR6 6.2, fio-spec 19): a stream of a pane's output, and the person's keys into it.
  'peek.terminal.open': 0x0500,
  'peek.terminal.close': 0x0501,
  'peek.terminal.input': 0x0502,
  // A process's record and an agent's last answer, read only (RR6 6.4, fio-spec 20).
  'peek.proc.open': 0x0510,
  'peek.proc.close': 0x0511,
  'peek.agent.last-answer': 0x0520,
  // A photo of a browser tab, only an image (RR6, fio-spec 21).
  'peek.browser.shot': 0x0530,
  'peek.browser.part': 0x0531,
  'device.list': 0x0600,
  'device.revoke': 0x0601,
  // The pocket app (M2): the catalog of what reaches a remote screen, and the list of chats.
  'chats.catalog': 0x0700,
  'chats.list': 0x0701,
  // The Direto from afar: open its feed, leave it, a page, the card on the screen; the person's text and her answer.
  'direct.open': 0x0710,
  'direct.close': 0x0711,
  'direct.read': 0x0712,
  'direct.card': 0x0713,
  'direct.send': 0x0714,
  'direct.answer': 0x0715,
  // Issues, boards and efforts from afar (tether de bolso, item 5): the issues at 0x080x, the boards at 0x081x, the efforts at
  // 0x082x; each line reaches the ONE request of its extension that src/remoted/reach.ts names.
  'issues.list': 0x0800,
  'issues.read': 0x0801,
  'issues.activity': 0x0802,
  'issues.set': 0x0803,
  'issues.resolve': 0x0804,
  'issues.approve': 0x0805,
  'issues.return': 0x0806,
  'issues.close': 0x0807,
  'issues.reopen': 0x0808,
  'boards.list': 0x0810,
  'boards.read': 0x0811,
  'boards.issues': 0x0812,
  'boards.more': 0x0813,
  'boards.act': 0x0814,
  'efforts.list': 0x0820,
  'efforts.read': 0x0821,
  'efforts.activity': 0x0822,
  'efforts.answer': 0x0823,
  // The notes and previews open in a pane (tether de bolso, item 6) at 0x083x: by the pane's id, never by the file's path.
  'notes.list': 0x0830,
  'notes.read': 0x0831,
  'notes.write': 0x0832,
  ...AFAR_CODES,
} as const
export type OpName = keyof typeof OP_CODES

export interface OpRule {
  /** Required: a line without a declared scope does not compile. */
  readonly scope: OpScope
  /** A second scope the device must hold too: the line does what that one is for (its words reach an agent). */
  readonly also?: ScopeFamily
  readonly presence: PresenceClass
  /** A line that changes state must come with an `actId` (rule 7). */
  readonly mutates: boolean
  /** Only a line triggered by the person's input resets the idle clock (rule 8, E-11). Decided here, not by the PWA. */
  readonly gesture: boolean
  /** Declared exception to E-8 (Q19): allowed to a device without a presence credential although it changes state. */
  readonly allowedWithoutCredential?: boolean
  /** The strict keys of the body: any other key is refused (0x01). Absent while the op has no handler (answered `not-implemented`). */
  readonly body?: readonly string[]
  /** The request types of the pipe this op may send to tetherd (rule 2). The portal never forwards a pipe object whole. */
  readonly pipe: readonly string[]
}

/** The table. Read it with `opByCode`; OPS is the same table as rows. */
export const OP_TABLE = {
  'session.info': { scope: 'session', presence: 'none', mutates: false, gesture: false, body: [], pipe: [] },
  'admit.renew': { scope: 'session', presence: 'none', mutates: true, gesture: false, body: ['pubA'], pipe: [] },
  'uv.challenge': { scope: 'session', presence: 'none', mutates: false, gesture: false, body: ['purpose', 'op'], pipe: [] },
  // Which ways this device may use to prove presence, and which are ready (ways.ts). Read only: the choice is made on the machine.
  'uv.ways': { scope: 'session', presence: 'none', mutates: false, gesture: false, body: [], pipe: [] },
  'uv.assert': { scope: 'session', presence: 'none', mutates: true, gesture: true, body: [], pipe: [] },
  'uv.register': { scope: 'session', presence: 'fresh-pair', mutates: true, gesture: true, body: ['clientDataJSON', 'attestationObject'], pipe: [] },
  'device.revoke-self': { scope: 'session', presence: 'none', mutates: true, gesture: true, body: [], pipe: [] },
  'session.lock': { scope: 'session', presence: 'none', mutates: true, gesture: true, body: [], pipe: [] },
  'house.key-rotate.ack': { scope: 'session', presence: 'unlocked', mutates: true, gesture: false, allowedWithoutCredential: true, pipe: [] },
  'attention.list': { scope: 'attention', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: [] },
  'attention.watch': { scope: 'attention', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: [] },
  // Web Push (step 4.4, fio-spec 15). Whether the page is on the person's screen now: the portal does not push to a device
  // that has a session live and visible. A hint kept in the session's memory only (like attention.watch), so no state of
  // the house changes and no actId; any session may say it, the locked one too (the person is in front of it all the same).
  'session.visible': { scope: 'session', presence: 'none', mutates: false, gesture: false, body: ['visible'], pipe: [] },
  // The house's VAPID public key (K_V, RFC 8292), which the browser needs to subscribe, and whether this device is subscribed.
  'attention.push-key': { scope: 'attention', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: [] },
  // The device's subscription (PushSubscription.toJSON): kept by the registry's writer, one per device. The endpoint comes
  // from outside: the portal takes only a public push service of the list (src/remote/webpush.ts pushEndpointCheck, M-11).
  'attention.push-on': { scope: 'attention', presence: 'unlocked', mutates: true, gesture: true, body: ['endpoint', 'p256dh', 'auth'], pipe: [] },
  // The device turns its notices off: the subscription goes.
  'attention.push-off': { scope: 'attention', presence: 'unlocked', mutates: true, gesture: true, body: [], pipe: [] },
  // The three reads of an extension (step 3.4a): each reaches the pipe as the ONE `ext-request` its pair names in
  // src/remoted/reach.ts EXT_READS (a closed list by op), never as a request the device spells.
  // The channels' marks as tetherd computes them (ext `channels`, `marks`).
  'channels.marks': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['ext-request'] },
  // One page of a channel, the latest or the one before a cursor (ext `channels`, `history`).
  'channels.page': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['channel', 'before', 'limit'], pipe: ['ext-request'] },
  // The person talks from afar (step 4.2a): each line reaches the pipe as the ONE `ext-request` its pair names in
  // src/remoted/reach.ts EXT_WRITES, the person as moderator (extensions/channels/daemon/requests.ts gate `person`). Class
  // `unlocked` (fio-spec 7.3: "ler, conversar, reagir, votar"), so a device without a presence credential gets 0x05 (E-8).
  // The bodies are checked field by field by src/remote/talk.ts before the pipe. A speech's `files` are the indexes of
  // the files uploaded under its own actId (`channels.upload`, step 4.3): the portal gives tetherd their paths, never the device.
  // A speech, to every member of the channel (`to`: the names it is addressed to, an address, not a filter).
  'channels.say': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'text', 'to', 'files', 'reply', 'audRev'], pipe: ['ext-request'] },
  // A reaction on one message, added or (`remove: true`) taken back: explicit, so a repeat changes nothing.
  'channels.react': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'seq', 'reaction', 'remove'], pipe: ['ext-request'] },
  // The person's vote on a poll that calls her, by the option's number.
  'channels.vote': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'poll', 'vote', 'reason'], pipe: ['ext-request'] },
  // A poll the person opens.
  'channels.poll': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'question', 'options', 'to', 'timeoutMs'], pipe: ['ext-request'] },
  // The person saw a channel up to `seq`. It changes state (her marks, on every screen), so it needs an actId and a
  // credential; it is NO gesture: the screen sends it on its own when lines come into view, and a phone left open on a
  // channel that keeps talking must still lock when idle (E-11).
  'channels.seen': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: false, body: ['channel', 'seq'], pipe: ['ext-request'] },
  // The files of a speech from afar (step 4.3; src/remote/files.ts, src/remoted/files.ts). A device names a file by the line
  // and its index on it, never by a path: the portal finds the path on the line tetherd keeps (EXT_READS `history`) and gives
  // only a file that lives inside that channel's folder. One chunk per request; the chunk ops count against the device's
  // bytes of files a minute, not its requests.
  'channels.file': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['channel', 'seq', 'file', 'offset'], pipe: ['ext-request'] },
  // One chunk of a file of a speech still to be said, under that speech's actId (`act`). The portal writes it to a temporary
  // file in the channel's folder; nothing reaches tetherd until the speech (`channels.say` with `files`). No gesture: the
  // speech is.
  'channels.upload': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: false, body: ['channel', 'act', 'file', 'name', 'size', 'offset', 'data'], pipe: [] },
  // The person gives up a file (or all) of a speech still to be said: its temporary files go.
  'channels.upload-cancel': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['act', 'file'], pipe: [] },
  // Managing a channel from afar (RR5, fio-spec 18): each line reaches the pipe as the ONE `ext-request` its pair names in
  // EXT_WRITES, the person managing (extensions/channels/daemon/requests.ts gate `manager`, which takes `app` and `remote`),
  // and from afar the system line that says who did it carries the mark "(de longe)". The light acts are of the channels'
  // scope, unlocked; closing a channel ends it for every member, so it is `manage:destructive` with a proof per act.
  // Reopening only gives back what closing took, as `owners.revoke` only lowers: unlocked. Agents and the channel by id.
  'channels.create': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['name'], pipe: ['ext-request'] },
  'channels.join': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'agent'], pipe: ['ext-request'] },
  'channels.remove': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'agent'], pipe: ['ext-request'] },
  'channels.mute': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'agent'], pipe: ['ext-request'] },
  'channels.unmute': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'agent'], pipe: ['ext-request'] },
  'channels.close': { scope: 'manage:destructive', presence: 'per-act', mutates: true, gesture: true, body: ['channel'], pipe: ['ext-request'] },
  'channels.reopen': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel'], pipe: ['ext-request'] },
  'channels.rename': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'name'], pipe: ['ext-request'] },
  'channels.give': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'to'], pipe: ['ext-request'] },
  // The card of a user (`user`: the id of its identity; absent, the person): what whoever reads the rooms may read.
  'users.card': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['user'], pipe: ['user-card'] },
  'channels.poll-close': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'poll'], pipe: ['ext-request'] },
  // The person's star, put or taken by its final state (`on`), so a repeat changes nothing: no line, no notice to the
  // members. Her own touch, so a gesture (unlike `seen`): it counts against the gestures' rate, with no proof per act.
  'channels.star': { scope: 'channels', presence: 'unlocked', mutates: true, gesture: true, body: ['channel', 'on'], pipe: ['ext-request'] },
  // The Regency's tree as tetherd keeps it (ext `regency`, `tree.read`).
  'regency.tree': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['ext-request'] },
  // Management from afar (RR5 5.2, fio-spec 16). Each line sends tetherd the ONE pipe message of its `pipe`, built by
  // src/remote/manage.ts from the checked body, and tetherd takes from a `remote` client only the keys and values
  // src/remoted/reach.ts REMOTE_ACT_ARGS lists for that type (never `by`, a recipe or a wait). The target is named by its
  // real id (a slot's, a process's) and resolved by tetherd; a stale id is 0x06. What destroys (forgetting a slot or a
  // process) is `manage:destructive` with a proof per act; forcing over another's use is an op of its own, with a reason.
  // A slot: stop (its intent becomes `ended`), start or resume, restart in place, rename; forget is destructive.
  'agents.stop': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId'], pipe: ['stop'] },
  'agents.start': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'choice'], pipe: ['start'] },
  'agents.restart': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId'], pipe: ['restart'] },
  'agents.rename': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'name'], pipe: ['rename-slot'] },
  'agents.forget': { scope: 'manage:destructive', presence: 'per-act', mutates: true, gesture: true, body: ['slotId'], pipe: ['forget'] },
  // A slot's ronda: see it, switch it on or reassemble it, switch it off (always forced, as the app does).
  'ronda.get': { scope: 'manage:agents', presence: 'unlocked', mutates: false, gesture: false, body: ['slotId'], pipe: ['ronda-get'] },
  'ronda.set': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'interval', 'nudge', 'criterion'], pipe: ['ronda-set'] },
  'ronda.off': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId'], pipe: ['ronda-off'] },
  // The background processes: list and see (src/remote/projection.ts remoteProc: env by names only), start the stored recipe
  // (a new recipe is step 5.5), stop, restart, hold and let go; refused "in use" comes back with who, until when and what
  // for, and going ahead anyway is the `-force` op with a reason. Forgetting is destructive.
  'procs.list': { scope: 'manage:procs', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['proc-list'] },
  'procs.info': { scope: 'manage:procs', presence: 'unlocked', mutates: false, gesture: false, body: ['name'], pipe: ['proc-info'] },
  'procs.start': { scope: 'manage:procs', presence: 'unlocked', mutates: true, gesture: true, body: ['name'], pipe: ['proc-start'] },
  'procs.stop': { scope: 'manage:procs', presence: 'unlocked', mutates: true, gesture: true, body: ['name', 'reason'], pipe: ['proc-stop', 'proc-info'] },
  'procs.stop-force': { scope: 'manage:procs', presence: 'unlocked', mutates: true, gesture: true, body: ['name', 'reason'], pipe: ['proc-stop'] },
  'procs.restart': { scope: 'manage:procs', presence: 'unlocked', mutates: true, gesture: true, body: ['name', 'reason'], pipe: ['proc-restart', 'proc-info'] },
  'procs.restart-force': { scope: 'manage:procs', presence: 'unlocked', mutates: true, gesture: true, body: ['name', 'reason'], pipe: ['proc-restart'] },
  'procs.use': { scope: 'manage:procs', presence: 'unlocked', mutates: true, gesture: true, body: ['name', 'duration', 'purpose'], pipe: ['proc-use'] },
  'procs.release': { scope: 'manage:procs', presence: 'unlocked', mutates: true, gesture: true, body: ['name'], pipe: ['proc-release'] },
  'procs.forget': { scope: 'manage:destructive', presence: 'per-act', mutates: true, gesture: true, body: ['name'], pipe: ['proc-forget', 'proc-info'] },
  'procs.forget-force': { scope: 'manage:destructive', presence: 'per-act', mutates: true, gesture: true, body: ['name', 'reason'], pipe: ['proc-forget'] },
  // "Novo processo" (RR5 5.5; src/remote/procs-new.ts): the command as the person types it, a folder of the known list by its
  // id (resolved by the portal from tetherd's `create.options`, never a path from the device), ports, a description and
  // variables. It runs a command on the machine: a proof per act. A name or a value that looks like a secret, or a command
  // that carries one, is refused (no "anyway" from afar); a value never comes back, nor goes to the audit, a log or the
  // actId's cache. Only a name no process has (`proc-info` first): from afar a recipe never replaces another.
  'procs.new': { scope: 'manage:procs', presence: 'per-act', mutates: true, gesture: true, body: ['name', 'command', 'folder', 'ports', 'description', 'env'], pipe: ['proc-info', 'proc-start'] },
  // The gestures only the app knows how to do (RR5 5.1, fio-spec 17). Each reaches tetherd as the ONE `ext-request` of
  // EXT_WRITES (`regency/act`) with its act's name and fields (src/remote/app-acts.ts, the closed list tetherd takes field by
  // field); tetherd confers what it can alone (the desk, the pane in that desk, the slot, the person typing there), refuses
  // `no-app` at once when no app holds the tree's lease, and hands the act to the app, which does it as its own gesture with
  // no dialog and without changing the desk in view. Targets by their real ids; the pane with the desk the device saw it in.
  // A desk: hibernate and wake, create (a name, a colour), rename, recolour; closing it is destructive (its panes go to the
  // neighbour, or stop and close).
  'desks.hibernate': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId'], pipe: ['ext-request'] },
  'desks.wake': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId'], pipe: ['ext-request'] },
  'desks.create': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['name', 'color'], pipe: ['ext-request'] },
  'desks.rename': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'name'], pipe: ['ext-request'] },
  'desks.color': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'color'], pipe: ['ext-request'] },
  'desks.close': { scope: 'manage:destructive', presence: 'per-act', mutates: true, gesture: true, body: ['deskId', 'seen', 'panes'], pipe: ['ext-request'] },
  // A pane: hibernate, wake (the slot's start, which tetherd does alone), suspend, move to another desk; closing it is
  // destructive (the agent keeps running without a pane, or stops).
  'panes.hibernate': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'paneId'], pipe: ['ext-request'] },
  'panes.wake': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'paneId'], pipe: ['ext-request'] },
  'panes.suspend': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'paneId'], pipe: ['ext-request'] },
  'panes.move': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'paneId', 'to'], pipe: ['ext-request'] },
  'panes.label': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'paneId', 'name', 'mode', 'color', 'icon'], pipe: ['ext-request'] },
  'panes.close': { scope: 'manage:destructive', presence: 'per-act', mutates: true, gesture: true, body: ['deskId', 'seen', 'paneId', 'process'], pipe: ['ext-request'] },
  // "Fechadas": a closed session reopened on a desk; forgetting it is destructive.
  'closed.reopen': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'deskId'], pipe: ['ext-request'] },
  'closed.forget': { scope: 'manage:destructive', presence: 'per-act', mutates: true, gesture: true, body: ['slotId'], pipe: ['ext-request'] },
  // The agents' ownership, the app's own writes (for-agents' gestures, never `object-set` from the portal). Giving a desk or a
  // pane to an agent, and giving the command back, widen an agent's power: the elevation window (7.3). Taking it away
  // ("Tirar a mesa de <nome>") and "Assumir o comando" only lower it: unlocked.
  'owners.give': { scope: 'manage:agents', presence: 'window', mutates: true, gesture: true, body: ['deskId', 'seen', 'paneId', 'to'], pipe: ['ext-request'] },
  'owners.revoke': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'seen', 'paneId'], pipe: ['ext-request'] },
  'owners.take': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'seen', 'paneId'], pipe: ['ext-request'] },
  'owners.return': { scope: 'manage:agents', presence: 'window', mutates: true, gesture: true, body: ['deskId', 'seen', 'paneId'], pipe: ['ext-request'] },
  // "+ Novo" from afar (RR5 5.3; src/remote/create.ts). The choices: engines, profiles by name (never their env), queue desks
  // and the known folders by id and label (ext `regency`, `create.options`). An agent or a terminal born in a desk, which
  // tetherd creates alone (ext `regency`, `create`: it resolves the folder id, the profile's name and the desk itself); a note
  // in a known folder and a browser tab of the person's, which only the app makes (the bridge of acts, `regency/act`, with
  // `no-app`). The agent is of `manage:agents`, the rest of `manage:desks`.
  'create.options': { scope: 'manage:desks', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['ext-request'] },
  'create.agent': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['engine', 'profile', 'deskId', 'folder', 'name'], pipe: ['ext-request'] },
  'create.terminal': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['profile', 'deskId', 'folder', 'name'], pipe: ['ext-request'] },
  'create.note': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId', 'folder'], pipe: ['ext-request'] },
  'create.browser': { scope: 'manage:desks', presence: 'unlocked', mutates: true, gesture: true, body: ['deskId'], pipe: ['ext-request'] },
  // RR5 M-3: the agent born "sem restrições" (its profile skips the permission prompts) runs commands without asking anyone:
  // a proof of this very act, as `procs.new`. The same body and pair as `create.agent`; the act says `unrestricted`, and
  // tetherd refuses an unsafe profile on any act without it (`unsafe-profile`).
  'create.agent-unrestricted': { scope: 'manage:agents', presence: 'per-act', mutates: true, gesture: true, body: ['engine', 'profile', 'deskId', 'folder', 'name'], pipe: ['ext-request'] },
  // Peeking at a terminal from afar (RR6 6.2, fio-spec 19; src/remote/peek.ts, src/remoted/terminal.ts). The portal observes
  // the pane on the pipe (`attach` with `observe`, which never sets the PTY's size) and writes its output to the device as
  // BIN frames on the stream the open gives, under a window the device's acknowledgements move. Opening is a gesture and
  // changes what the house holds for the device (a stream, an observer at tetherd), so it carries an actId: that actId IS the
  // terminal session's id, and opening it again (a reconnection) replaces the stream and keeps the count of the keys taken.
  // E-8: no `peek:*` line passes for a device without a presence credential (the gate refuses by the scope's family).
  'peek.terminal.open': { scope: 'peek:terminal:read', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId'], pipe: ['attach'] },
  'peek.terminal.close': { scope: 'peek:terminal:read', presence: 'unlocked', mutates: true, gesture: true, body: ['stream'], pipe: ['detach'] },
  // The person's keys into the pane she is peeking at: a scope of its own and the elevation window (7.3, "digitar em
  // terminal"), checked on EVERY message (rule 6). Numbered in the terminal session (`seq`): a repeat types nothing, a gap is
  // refused, so a reconnection neither repeats nor reorders keys. Its own rate (limits.ts), never the gestures' 30 a minute.
  'peek.terminal.input': { scope: 'peek:terminal:write', presence: 'window', mutates: true, gesture: true, body: ['stream', 'seq', 'data', 'pad'], pipe: ['input'] },
  // A background process's record, read only (RR6 6.4; src/remote/peek.ts): the same flow as a terminal's, from tetherd's
  // `proc-attach`. The scope is the READ one and no line of the process's source takes keys, so a device that cannot type
  // still sees it and none types into it. The open's actId is the session's id, as `peek.terminal.open`.
  'peek.proc.open': { scope: 'peek:terminal:read', presence: 'unlocked', mutates: true, gesture: true, body: ['name'], pipe: ['proc-attach'] },
  'peek.proc.close': { scope: 'peek:terminal:read', presence: 'unlocked', mutates: true, gesture: true, body: ['stream'], pipe: ['proc-detach'] },
  // The text of an agent's last answer, one read of the `for-agents` extension (`last-answer`): no state, no gesture, no audit.
  'peek.agent.last-answer': { scope: 'peek:terminal:read', presence: 'unlocked', mutates: false, gesture: false, body: ['slotId'], pipe: ['ext-request'] },
  // A photo of a browser tab as it is drawn on the machine (RR6, fio-spec 21; src/remote/peek-browser.ts): only an image,
  // never the page's text, address or cookies, and nothing to click or type. A read of its own scope: tetherd hands it to the
  // app (ext `regency`, `shot`, the bridge of acts), which captures only a live tab and never wakes one. Its own pace (one
  // every 2 s, 30 a minute per device) and its own audit line (who, which tab, how many bytes), never the image. The rest of
  // a photo larger than one chunk comes by `part`, from the portal's memory (nothing reaches the pipe).
  'peek.browser.shot': { scope: 'peek:browser', presence: 'unlocked', mutates: false, gesture: false, body: ['deskId', 'paneId'], pipe: ['ext-request'] },
  'peek.browser.part': { scope: 'peek:browser', presence: 'unlocked', mutates: false, gesture: false, body: ['shot', 'offset'], pipe: [] },
  'device.list': { scope: 'manage:destructive', presence: 'unlocked', mutates: false, gesture: false, pipe: [] },
  'device.revoke': { scope: 'manage:destructive', presence: 'per-act', mutates: true, gesture: true, body: ['deviceId'], pipe: [] },
  // The pocket app (M2). The catalog (app/shared/remote-catalog.ts remoteCatalog over the manifests tetherd activated, the
  // entries that reach a remote screen): the extension sends it to the portal at start, so nothing reaches the pipe.
  'chats.catalog': { scope: 'chats', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: [] },
  // The chats: the live sessions of an engine the catalog marks `direct`, from the slots the portal already keeps (the `list`
  // reply and the `state` / `removed` events), and, to a device that also holds `channels`, the channels and broadcasts of the
  // marks the portal already shares (EXT_READS `channels/marks`, one answer for every device).
  'chats.list': { scope: 'chats', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['ext-request'] },
  // The Direto from afar (tether de bolso): each line reaches the pipe as the ONE `ext-request` its pair names in
  // src/remoted/reach.ts (the for-agents extension's `direct.*`, whose gate takes `app` and `remote`). Opening joins the
  // feed: the portal holds ONE open at tetherd per (device, slot) and lets it go when the device closes it, its last session
  // ends, it locks, loses `direct` or is revoked (src/remoted/direct.ts). The events of a slot go only to the devices that
  // hold it open. Reads change nothing of the house's and are no gesture; the text and the answer are the person's gestures.
  'direct.open': { scope: 'direct', presence: 'unlocked', mutates: false, gesture: false, body: ['slotId'], pipe: ['ext-request'] },
  'direct.close': { scope: 'direct', presence: 'unlocked', mutates: false, gesture: false, body: ['slotId'], pipe: ['ext-request'] },
  // A page, newest first; `cursor` (the one the last page gave) walks back.
  'direct.read': { scope: 'direct', presence: 'unlocked', mutates: false, gesture: false, body: ['slotId', 'cursor', 'limit'], pipe: ['ext-request'] },
  // What the screen asks now, as the engine's conductor reads it.
  'direct.card': { scope: 'direct', presence: 'unlocked', mutates: false, gesture: false, body: ['slotId'], pipe: ['ext-request'] },
  // The person's text, typed as she would type it, never over what she is typing on the machine (`with-user`); the
  // extension's refusals come back as the result (`{ ok: false, reason }`), unchanged.
  'direct.send': { scope: 'direct:write', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'text'], pipe: ['ext-request'] },
  // Her answer to the question `id` (`no-request` with none on the screen now, `changed` with another).
  'direct.answer': { scope: 'direct:write', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'choice', 'id'], pipe: ['ext-request'] },
  // Issues, boards and efforts from afar (tether de bolso, item 5). Each line reaches the pipe as the ONE `ext-request` its
  // pair names in src/remoted/reach.ts (the extensions' own requests, whose gate takes `app` and `remote`); the arguments are
  // rebuilt field by field by src/remote/items.ts and the answers projected field by field (projection.ts), the machine's
  // paths out. The reads change nothing and are no gesture; each act is the person's gesture. Creating, removing, the
  // attachments and every request that takes or gives a path stay without a line.
  'issues.list': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['stage', 'text', 'withYou', 'closed', 'limit', 'cursor'], pipe: ['ext-request'] },
  'issues.read': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['issue', 'item'], pipe: ['ext-request'] },
  'issues.activity': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['issue', 'limit', 'before'], pipe: ['ext-request'] },
  // An issue's own fields: its title, its description, its tags (who owns it and whom it is for stay on the machine).
  'issues.set': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['issue', 'title', 'vision', 'description', 'tags'], pipe: ['ext-request'] },
  // The person's answer to a question of the issue.
  'issues.resolve': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['issue', 'item', 'answer', 'reopen'], pipe: ['ext-request'] },
  'issues.approve': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['issue', 'items', 'said'], pipe: ['ext-request'] },
  'issues.return': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['issue', 'item', 'note', 'said'], pipe: ['ext-request'] },
  'issues.close': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['issue', 'note'], pipe: ['ext-request'] },
  'issues.reopen': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['issue', 'note'], pipe: ['ext-request'] },
  'boards.list': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['ext-request'] },
  'boards.read': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['board'], pipe: ['ext-request'] },
  // The first page of each stage of the board, and the next page of one stage (`after`: the cursor the last page gave).
  'boards.issues': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['board', 'per'], pipe: ['ext-request'] },
  'boards.more': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['board', 'stage', 'after', 'per'], pipe: ['ext-request'] },
  // The person's act on an issue of a board: what moves its card between stages (close, reopen, an answer, an approval, a
  // return) and its tags. The boards' daemon refuses every other `do` to a `remote` client (extensions/boards/daemon/requests.ts).
  'boards.act': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['issue', 'do', 'item', 'text', 'tags'], pipe: ['ext-request'] },
  'efforts.list': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['status', 'limit', 'cursor'], pipe: ['ext-request'] },
  'efforts.read': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['effort'], pipe: ['ext-request'] },
  'efforts.activity': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['effort', 'limit', 'before'], pipe: ['ext-request'] },
  // The person's answer to a decision the effort waits for (`rev`: the edit of the question she saw, so a stale answer is refused).
  'efforts.answer': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['effort', 'decision', 'answer', 'choice', 'rev'], pipe: ['ext-request'] },
  // The notes and previews open in a pane (tether de bolso, item 6): the note extension's daemon half reaches only the file of
  // a pane the app's desk map names, by the pane's id; the path stays in tetherd. `notes.read` gives the text (an image as
  // bytes) and its `base`; `notes.write` replaces a note's text only when the file is still the one of that `base`
  // (`conflict` otherwise). The previews are read only.
  'notes.list': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['ext-request'] },
  'notes.read': { scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body: ['paneId'], pipe: ['ext-request'] },
  'notes.write': { scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body: ['paneId', 'text', 'base'], pipe: ['ext-request'] },
  ...AFAR_LINES,
} as const satisfies { readonly [K in OpName]: OpRule }

/** One row of the table: its code, its name and its rule. */
export type OpLine = OpRule & { readonly code: number; readonly name: OpName }

const OP_NAMES = Object.keys(OP_CODES) as OpName[]

/** The table as rows, in code order. */
export const OPS: readonly OpLine[] = OP_NAMES.map((name): OpLine => ({ code: OP_CODES[name], name, ...OP_TABLE[name] }))

const BY_CODE = new Map<number, OpLine>(OPS.map(l => [l.code, l]))
const BY_NAME = new Map<string, OpLine>(OPS.map(l => [l.name, l]))

/** The line of an `op`, or undefined: an `op` without a line is answered with status 0x02 (rule 3). */
export const opByCode = (code: number): OpLine | undefined => BY_CODE.get(code)
export const opByName = (name: string): OpLine | undefined => BY_NAME.get(name)

/** An event (house → device, rule 6): like an operation, it has a line with the scope and the presence a device needs to get it. */
export interface EvtLine {
  readonly code: number
  readonly name: string
  readonly scope: OpScope
  /** The presence the session must have for the event to go: a locked session keeps only the session family (7.3). */
  readonly presence: 'none' | 'unlocked'
}

/** Events fixed in this version. The portal emits one only to a session whose device has its scope and presence. */
export const EVT = {
  attentionChanged: { code: 0x0100, name: 'attention.changed', scope: 'attention', presence: 'unlocked' },
  // Thin notices (step 3.4a): which channels changed, and that the Regency's tree changed. No content: the device reads again.
  channelsChanged: { code: 0x0200, name: 'channels.changed', scope: 'channels', presence: 'unlocked' },
  regencyChanged: { code: 0x0300, name: 'regency.changed', scope: 'regency:read', presence: 'unlocked' },
  // The pocket app (M2): the list of chats changed (a direct came, went or changed its name, desk or state; a channel's
  // marks moved). Thin: which part changed, no content; the device reads `chats.list` again.
  chatsChanged: { code: 0x0700, name: 'chats.changed', scope: 'chats', presence: 'unlocked' },
  // The Direto's feed (tether de bolso), to the devices that hold that slot's Direto open, as the for-agents extension sends
  // it to the app: what the transcript grew by (an event whose id was sent replaces it), the card changed, the transcript
  // changed file (read the page again).
  directEvents: { code: 0x0710, name: 'direct.events', scope: 'direct', presence: 'unlocked' },
  directCard: { code: 0x0711, name: 'direct.card', scope: 'direct', presence: 'unlocked' },
  directReset: { code: 0x0712, name: 'direct.reset', scope: 'direct', presence: 'unlocked' },
  // Issues, boards and efforts from afar: one of them changed (which kind, which id; no content). The device reads it again.
  // At most one per (kind, id) per ITEMS_NOTICE_GAP_MS (src/remoted/feeds.ts ItemsFeed).
  itemsChanged: { code: 0x0800, name: 'items.changed', scope: 'items', presence: 'unlocked' },
  // Peeking at a terminal (RR6 6.2, fio-spec 19), in the order of the stream's BIN frames. `screen`: the pane's size, and with
  // `reset` that a new screen follows (the first one, and each one remade after the house dropped what the device did not
  // draw); its line also gates every BIN frame of a stream (rule 6). `closed`: the house ended the stream, and why; it
  // carries nothing of the pane, and goes to a session that just locked too (that is one of its reasons).
  peekScreen: { code: 0x0500, name: 'peek.terminal.screen', scope: 'peek:terminal:read', presence: 'unlocked' },
  peekClosed: { code: 0x0501, name: 'peek.terminal.closed', scope: 'peek:terminal:read', presence: 'none' },
  ...AFAR_EVT,
} as const satisfies Record<string, EvtLine>
export type EvtName = (typeof EVT)[keyof typeof EVT]['name']

const EVT_BY_CODE = new Map<number, EvtLine>(Object.values(EVT).map(l => [l.code, l]))

/** The line of an event code, or undefined for an event this version does not know. */
export const evtByCode = (code: number): EvtLine | undefined => EVT_BY_CODE.get(code)

/** Only these scopes are kept from the registry's list (an unknown string grants nothing and never reaches a device). */
export function knownScopes(scopes: readonly unknown[]): ScopeFamily[] {
  return SCOPE_FAMILIES.filter(s => scopes.includes(s))
}
