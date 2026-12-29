// `channels pin`, `channels unpin` and `channels pins`: the speeches kept in the strip on top of the channel. Who commands
// the channel (one with the person's power, every channel) pins and unpins any speech; another member only pins its own.
import type { VerbCaller, VerbResult } from '../../../../src/daemon/ext-api.ts'
import { lineVisibleTo, USER } from '../../rules.ts'
import { pinsOf } from '../requests.ts'
import { CANAL_PROP, idOf, isTotal, signer, ok, optFlag, optInt, refOf, refuse, resolveChannel, settle, wantString, type VerbDef, type VerbDeps } from './common.ts'

const SEQ_PROP = { type: 'integer', description: 'The seq of the speech.' }

async function setPin(deps: VerbDeps, caller: VerbCaller, args: Record<string, unknown>, on: boolean): Promise<VerbResult> {
  const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
  const seq = optInt(args, 'seq')
  if (seq === undefined) refuse('bad-request', 'seq: número obrigatório')
  const done = settle(await deps.channels.pin(isTotal(deps, caller) ? USER : caller.slotId, ch.id, seq, on, { by: signer(deps, caller) }), { 'not-a-message': 'só uma fala se fixa', 'not-owner': on ? 'só quem comanda o canal fixa a fala de outro; você fixa a sua, num canal em que está' : 'só quem comanda o canal desafixa uma fala' })
  const ref = `${ch.name}#${seq}`
  return ok(on ? `Fixou ${ref}.` : `Desafixou ${ref}.`, { channel: refOf(ch), ref, seq, pinned: on, line: done.line.seq })
}

export const pinVerb: VerbDef = {
  name: 'pin',
  beings: true,
  houseEffect: 'The speech stays on top of the room for the person, and everyone in it is told.',
  houseTargets: ['canal', 'seq'],
  description: 'Pin a speech on top of a channel, by its `seq`: any speech in a channel you command (yours, or the channel of a desk you own), your own in another you are in. At most 10 are pinned at once (`too-many-pins`). Every other member gets a notice.',
  help: 'Fixa uma fala no topo do canal.',
  input: { type: 'object', properties: { canal: CANAL_PROP, seq: SEQ_PROP }, required: ['canal', 'seq'] },
  positional: ['canal', 'seq'],
  run: (deps, caller, args) => setPin(deps, caller, args, true),
}

export const unpinVerb: VerbDef = {
  name: 'unpin',
  beings: true,
  houseEffect: 'The speech leaves the top of the room, and everyone in it is told.',
  houseTargets: ['canal', 'seq'],
  description: 'Take a pinned speech off the top of a channel you command (yours, or the channel of a desk you own), by its `seq`; the speech stays where it was said. Every other member gets a notice.',
  help: 'Desafixa uma fala.',
  input: { type: 'object', properties: { canal: CANAL_PROP, seq: SEQ_PROP }, required: ['canal', 'seq'] },
  positional: ['canal', 'seq'],
  run: (deps, caller, args) => setPin(deps, caller, args, false),
}

export const pinsVerb: VerbDef = {
  name: 'pins',
  beings: true,
  description: 'The pinned speeches of a channel, in the order they were pinned: each with its `seq`, who said it, when, and its first line. Only the ones you see in the channel.',
  help: 'Lista as falas fixadas de um canal.',
  input: { type: 'object', properties: { canal: CANAL_PROP, closed: { type: 'boolean' } }, required: ['canal'] },
  positional: ['canal'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'), { closed: optFlag(args, 'closed') })
    const all = await pinsOf(deps.channels, ch)
    let pins = all
    if (!isTotal(deps, caller)) {
      const closed = (await deps.channels.store.audience(ch.id))[caller.slotId] ?? []
      const lines = await Promise.all(all.map(async (p) => (await deps.channels.store.peek(ch.id, p.seq, p.seq))[0]))
      pins = all.filter((_, i) => lines[i] !== undefined && lineVisibleTo(caller.slotId, lines[i], ch, closed))
    }
    const rows = pins.map((p) => `${p.seq} ${p.author}: ${p.text}`)
    return ok(rows.length > 0 ? rows.join('\n') : `#${ch.name}: nada fixado.`, { channel: refOf(ch), pins: pins.map((p) => ({ ...p, authorId: idOf(deps, p.authorId) })) })
  },
}
