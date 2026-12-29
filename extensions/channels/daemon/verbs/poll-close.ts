// `channels poll-close`: the author of a poll, or who commands the channel, closes it before its deadline. The result is a line of the channel.
import { tallyText } from '../../rules.ts'
import { actorOf, CANAL_PROP, ok, optInt, refOf, refuse, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const pollCloseVerb: VerbDef = {
  name: 'poll-close',
  beings: true,
  houseEffect: 'The poll ends for everyone: who did not vote no longer can.',
  houseTargets: ['canal', 'poll'],
  description: 'Close a poll before its deadline (`poll` is its seq): one you opened, or any in a channel you command (yours, or the channel of a desk you own). Those called who did not vote come out as "sem resposta".',
  help: 'Encerra antes do prazo uma enquete sua ou de um canal que você comanda.',
  input: {
    type: 'object',
    properties: { canal: CANAL_PROP, poll: { type: 'integer', description: 'The seq of the poll.' } },
    required: ['canal', 'poll'],
  },
  positional: ['canal', 'poll'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const seq = optInt(args, 'poll')
    if (seq === undefined) refuse('bad-request', 'poll: número obrigatório')
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.pollClose(as.who, ch.id, seq, as.via))
    const ref = `${ch.name}#${seq}`
    return ok(`Encerrou ${ref}: ${tallyText(done.result.tally)}.`, {
      channel: refOf(ch), ref, poll: seq, line: done.line.seq, by: done.result.by, tally: tallyText(done.result.tally),
      missing: done.result.missing.map((m) => ({ name: m.name, why: m.why })),
    })
  },
}
