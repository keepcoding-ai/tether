// `channels reserve`, `channels unreserve` and `channels share`: who hears the channel, and what one who did not hear gets to read.
// They are gestures of the person in the channels of hers (`not-owner` in another's): a being with her power makes them in her place, and the channel says it was the being.
import type { VerbCaller } from '../../../../src/daemon/ext-api.ts'
import { USER, type Who } from '../../rules.ts'
import type { ActVia } from '../fanout.ts'
import { AGENT_PROP, CANAL_PROP, signer, whoRow, ok, optInt, optStrings, refOf, refuse, resolveChannel, resolveMember, settle, wantString, type VerbDef, type VerbDeps } from './common.ts'

/** Also in a channel of its own: the owner of a channel does not do this, the person does. */
const asPerson = (deps: VerbDeps, caller: VerbCaller): { who: Who; via: ActVia } => ({ who: USER, via: { by: signer(deps, caller) } })

export const reserveVerb: VerbDef = {
  name: 'reserve',
  beings: 'total',
  houseEffect: 'Every member left out stops hearing the room, and cannot speak in it, until the reserved conversation ends.',
  houseTargets: ['canal', 'heard'],
  description: 'Start a reserved conversation in a channel of the person: from now on only the person and the members in `heard` hear it (an empty list: the person alone), until `channels.unreserve`. You are left out too unless you name yourself.',
  help: 'Começa uma conversa reservada: só a pessoa e os membros escolhidos ouvem.',
  input: { type: 'object', properties: { canal: CANAL_PROP, heard: { type: 'array', items: { type: 'string' }, description: 'The members that keep hearing, by id or name.' } }, required: ['canal', 'heard'] },
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const heard = (optStrings(args, 'heard') ?? []).map((ref) => resolveMember(deps, caller, ch, ref))
    const { who, via } = asPerson(deps, caller)
    const done = settle(await deps.channels.reserve(who, ch.id, heard, via), { person: 'a pessoa ouve sempre: em heard vão só os outros' })
    const named = (ids: readonly string[]): { id: string; name: string }[] => ids.map((id) => whoRow(deps, id))
    return ok(`Conversa reservada em #${ch.name}: ouvem ${[deps.channels.nameOf(USER), ...named(done.channel.reserved?.heard ?? []).map((m) => m.name)].join(', ')}.`, { channel: refOf(ch), heard: named(done.channel.reserved?.heard ?? []), out: named(done.out) })
  },
}

export const unreserveVerb: VerbDef = {
  name: 'unreserve',
  beings: 'total',
  houseEffect: 'Everyone hears the room again.',
  description: 'End the reserved conversation of a channel: every member hears again from here on, and is told that it missed a stretch. `already: true` when there was none.',
  help: 'Encerra a conversa reservada.',
  input: { type: 'object', properties: { canal: CANAL_PROP }, required: ['canal'] },
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const { who, via } = asPerson(deps, caller)
    const done = settle(await deps.channels.unreserve(who, ch.id, via))
    return ok(done.changed ? `A conversa reservada em #${ch.name} terminou.` : `#${ch.name} não tinha conversa reservada.`, { channel: refOf(ch), already: !done.changed })
  },
}

export const shareVerb: VerbDef = {
  name: 'share',
  beings: 'total',
  houseEffect: 'The agent reads lines it did not hear, for good, and everyone in the room is told.',
  houseTargets: ['canal', 'agent', 'from', 'to'],
  description: 'Share with a member of a channel of the person the lines `from`..`to` that it did not hear (said before it joined, or while it was out): it gets the speeches, marked with who shared them, and can read them from then on. This is not undone. `delivered`: how many went now; the rest waits until it hears and runs.',
  help: 'Compartilha com um membro falas que ele não ouviu.',
  input: {
    type: 'object',
    properties: { canal: CANAL_PROP, agent: AGENT_PROP, from: { type: 'integer', description: 'The seq of the first line.' }, to: { type: 'integer', description: 'The seq of the last line. Default: only the first.' } },
    required: ['canal', 'agent', 'from'],
  },
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const agent = resolveMember(deps, caller, ch, wantString(args, 'agent'))
    const from = optInt(args, 'from')
    if (from === undefined) refuse('bad-request', 'from: número obrigatório')
    const to = optInt(args, 'to') ?? from
    const as = asPerson(deps, caller)
    const done = settle(await deps.channels.share(as.who, ch.id, agent, from, to, as.via))
    const who = whoRow(deps, agent)
    return ok(`Compartilhou com ${who.name} ${from === to ? `a fala ${from}` : `as falas ${from} a ${to}`} de #${ch.name}.`, { channel: refOf(ch), agent: who, from, to, line: done.line.seq, delivered: done.delivered })
  },
}
