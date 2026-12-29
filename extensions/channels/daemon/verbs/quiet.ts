// `channels quiet`: who commands the channel mutes the whole channel: only the person speaks, members still hear.
import { actorOf, CANAL_PROP, ok, refOf, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const quietVerb: VerbDef = {
  name: 'quiet',
  beings: true,
  houseEffect: 'Nobody but the person speaks in the room while it is quiet.',
  description: 'Quiet a channel you command (yours, or the channel of a desk you own) (`on: true`, the default) so only the person speaks in it, or give it its voice back (`on: false`). Members still hear. `already: true` when nothing changed.',
  help: 'Cala o canal inteiro (só a pessoa fala) ou o reabre (on: false).',
  input: { type: 'object', properties: { canal: CANAL_PROP, on: { type: 'boolean', description: 'true cala o canal (padrão); false o reabre' } }, required: ['canal'] },
  positional: ['canal'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const on = args.on === undefined ? true : args.on === true
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.quiet(as.who, ch.id, on, as.via))
    const text = done.changed ? (on ? `#${ch.name} está calado: só a pessoa fala.` : `#${ch.name} voltou a aceitar falas.`) : (on ? `#${ch.name} já estava calado.` : `#${ch.name} já aceitava falas.`)
    return ok(text, { channel: refOf(done.channel), quiet: on, already: !done.changed })
  },
}
