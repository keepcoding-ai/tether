// `tether pause ack|done|more|status`: the agent's side of the polite pause and a plain-language view of the current batch.
// The three answers are verbs of the pause extension (door/verbs.ts), asked of tetherd in the name of this run's own slot
// (TETHER_SLOT_ID, proven by TETHER_SLOT_KEY, which goes only in the request). Nothing is written here, whatever happens, and
// nothing is said to be noted without the daemon's word. `status` reads pause.json. Output in Portuguese.
import { tetherHome } from '../core/paths.ts'
import { DaemonError, type DaemonClient } from '../daemon/client.ts'
import { derivedLabel, isLive, isStopped, NO_NOTE_TEXT, notResumedText, PAUSE_EXT, PAUSE_TOOLS } from '../daemon/pause.ts'
import { readPauseFile } from '../daemon/pause-read.ts'
import { parseArgs, UsageError } from './args.ts'
import { askerOf } from './verb.ts'

export interface PauseIo {
  out: (text: string) => void
  err: (text: string) => void
  env: NodeJS.ProcessEnv
  connect: () => Promise<DaemonClient | undefined>
}

/** The words of an answer. It is always this pane's own: a slot is never taken as an argument. */
function wordsOf(sub: string, rest: string[]): string[] {
  if (rest.some((a) => a === '--slot' || a.startsWith('--slot='))) {
    throw new UsageError(`tether pause ${sub} não aceita --slot: cada agente responde só pela própria guia`)
  }
  return parseArgs(rest).positional
}

async function answer(name: 'ack' | 'done' | 'more', args: Record<string, unknown>, io: PauseIo): Promise<number> {
  const { slotId, key } = askerOf(io.env)
  if (!slotId || !key) {
    io.err('tether: a resposta à pausa só vale de dentro da própria guia, e este terminal não tem a identidade dela (TETHER_SLOT_ID e TETHER_SLOT_KEY). Nada foi registrado.\n')
    return 1
  }
  const client = await io.connect()
  if (!client) {
    io.err('tether: não foi possível responder agora, porque o tether não está respondendo. Nada foi registrado.\n')
    return 1
  }
  try {
    const result = (await client.request({ t: 'verb', ns: PAUSE_EXT, name, args, slotId, key })).verb
    if (!result) {
      io.err('tether: o tether não confirmou a resposta.\n')
      return 1
    }
    const text = result.text.endsWith('\n') ? result.text : `${result.text}\n`
    if (result.isError) io.err(text)
    else io.out(text)
    return result.isError ? 1 : 0
  } catch (e) {
    if (!(e instanceof DaemonError)) io.err(`tether: o tether não confirmou a resposta (${(e as Error).message}).\n`)
    // An older tetherd: its pause verbs are not offered to the CLI, or (older still) it has no verbs. Or the extension is off.
    else if (e.code === 'unknown-verb' || e.code === 'bad-request') {
      io.err('tether: o tether em execução não aceita esta resposta pela CLI. Nada foi registrado.\n'
        + `Se esta guia tiver as ferramentas ${PAUSE_TOOLS.ack}, ${PAUSE_TOOLS.done} e ${PAUSE_TOOLS.more}, responda por elas. `
        + 'Se o tether em execução é de uma versão anterior, a CLI volta a funcionar quando ele reiniciar.\n')
    } else io.err(`tether: a resposta não foi registrada: ${e.message}\n`)
    return 1
  } finally {
    client.close()
  }
}

export async function cmdPause(argv: string[], io: PauseIo): Promise<number> {
  const [sub, ...rest] = argv
  switch (sub) {
    case 'ack':
    case 'done': {
      const text = wordsOf(sub, rest).join(' ').trim()
      if (!text) {
        throw new UsageError(sub === 'ack'
          ? 'diga o que você está fazendo: tether pause ack "<frase>"'
          : 'escreva a nota de retomada: tether pause done "<nota>"')
      }
      return answer(sub, { text }, io)
    }
    case 'more': {
      const [rawMinutes, ...reasonWords] = wordsOf(sub, rest)
      const minutes = Number(rawMinutes)
      if (!rawMinutes || !/^\d+$/.test(rawMinutes) || !Number.isSafeInteger(minutes) || minutes <= 0) {
        throw new UsageError('minutos deve ser um número inteiro positivo: tether pause more <minutos> "<motivo>"')
      }
      const text = reasonWords.join(' ').trim()
      if (!text) throw new UsageError('diga o motivo: tether pause more <minutos> "<motivo>"')
      return answer('more', { minutes, text }, io)
    }
    case 'status': {
      const a = parseArgs(rest, { flags: ['json'] })
      const batch = readPauseFile(tetherHome(io.env))
      if (a.flags.has('json')) {
        io.out(JSON.stringify(batch ?? null, null, 2) + '\n')
        return 0
      }
      if (!batch) {
        io.out('Nenhuma pausa em andamento.\n')
        return 0
      }
      const now = Date.now()
      const lines = [`Pausa ${batch.id} (${batch.state}), ${batch.entries.length} slot(s):`]
      for (const e of batch.entries) {
        let l = `  ${e.slotId}  ${derivedLabel(e, now)}`
        if (e.deadlineAt && isLive(e)) {
          const d = new Date(e.deadlineAt)
          l += `\n      prazo: ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
          if (e.more) l += `\n      mais tempo: ${e.more.minutes} min`
        }
        if (e.phrase) l += `\n      fazendo: ${e.phrase}`
        const left = e.state === 'resume-skipped'
        if (left) l += `\n      motivo: ${notResumedText(e)}`
        if (e.note) l += `\n      nota: ${e.note}`
        else if (isStopped(e) || left) l += `\n      ${NO_NOTE_TEXT}`
        lines.push(l)
      }
      io.out(lines.join('\n') + '\n')
      return 0
    }
    default:
      throw new UsageError('uso: tether pause <ack "<frase>" | done "<nota>" | more <minutos> "<motivo>" | status [--json]>')
  }
}
