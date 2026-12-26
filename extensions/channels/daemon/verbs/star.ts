// `channels star`: the person's star on a channel, which puts it first in her lists. A being with her power puts it or takes it.
import { USER } from '../../rules.ts'
import { CANAL_PROP, ok, optFlag, refOf, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const starVerb: VerbDef = {
  name: 'star',
  beings: 'total',
  houseEffect: 'The room moves in the lists of the person.',
  description: 'Put the person\'s star on a channel (`on: true`, the default), or take it (`on: false`). `already: true` when it was so.',
  help: 'Põe ou tira a estrela de um canal.',
  input: { type: 'object', properties: { canal: CANAL_PROP, on: { type: 'boolean' }, closed: { type: 'boolean' } }, required: ['canal'] },
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'), { closed: optFlag(args, 'closed') })
    const on = args.on !== false
    const done = settle(await deps.channels.star(USER, ch.id, on))
    return ok(`#${ch.name} ${done.changed ? (on ? 'ganhou a estrela' : 'ficou sem a estrela') : (on ? 'já tinha a estrela' : 'já estava sem a estrela')}.`, { channel: refOf(ch), star: on, already: !done.changed })
  },
}
