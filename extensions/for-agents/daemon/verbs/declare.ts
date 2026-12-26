// `agents declare`: the pane that left a command running in the background says how many steps it has and how the line of a step
// begins; `agents work` counts from that (work-steps.ts). Only about the caller's own pane, so no owner and no inventory are asked.
import { ok, optString, refuse, type VerbDef } from './common.ts'
import { areMarks, changePlans, isTotal, MARK_MAX, MARKS_MAX, TOTAL_MAX } from './work-steps.ts'

export const declareVerb: VerbDef = {
  name: 'declare',
  needsProof: true,
  description: `Say how many steps a command you left running in the background has, so \`agents work\` shows which one it is in. Declare once, right after launching it; the owner of your pane then sees the step without interrupting you. \`total\` is the number of steps; a step is done at each line of the output that begins with one of the \`mark\` texts (plain text, case and spaces count, never a pattern), so choose marks that cover every outcome of a step, e.g. "ok " and "not ok ". It is about your own pane only. Without \`id\` it is your newest command still running: check in the answer that it is the one you meant. Declaring again replaces, and the output is counted again from its beginning. CLI: \`agents declare --total 21 --mark "ok " --mark "not ok "\`.`,
  help: 'Diz quantos passos tem um comando seu em segundo plano, para a dona ver em qual ele está.',
  input: {
    type: 'object',
    properties: {
      total: { type: 'integer', description: `How many steps the command has (1 to ${TOTAL_MAX}).` },
      mark: { type: 'array', items: { type: 'string' }, description: `How the line of a finished step begins: 1 to ${MARKS_MAX} texts of up to ${MARK_MAX} characters.` },
      id: { type: 'string', description: 'The background command (its task id); default: your newest one still running.' },
    },
    required: ['total', 'mark'],
  },
  async run(deps, caller, args) {
    const { total, mark } = args
    if (!isTotal(total)) refuse('bad-request', `total: um número inteiro de 1 a ${TOTAL_MAX}`)
    if (!areMarks(mark)) refuse('bad-request', `mark: de 1 a ${MARKS_MAX} textos de 1 a ${MARK_MAX} caracteres, sem quebra de linha nem caractere de controle, e não só espaços`)
    const id = optString(args, 'id')
    if (caller.being) refuse('bad-request', 'você vive fora do tether e não tem uma guia própria com comandos em segundo plano')
    const { result: item, lost } = await changePlans(deps.api, caller.slotId, (plans) => {
      // Read in the file's turn: the pane may have been forgotten, or its commands changed, while this one waited.
      const work = deps.api.slots.get(caller.slotId)?.work ?? []
      const chosen = id === undefined ? work.findLast((w) => !w.end) : work.find((w) => w.id === id)
      if (!chosen) refuse('unknown-work', id === undefined ? 'o tether não sabe de nenhum comando seu rodando em segundo plano; se você acabou de lançar, tente de novo' : `você não tem um comando em segundo plano com o id ${JSON.stringify(id)}`)
      for (const known of [...plans.keys()]) if (!work.some((w) => w.id === known)) plans.delete(known)
      const plan = { total, marks: mark, at: new Date().toISOString() }
      plans.set(chosen.id, plan)
      return { id: chosen.id, title: chosen.title, ...plan }
    }).catch((e: unknown) => {
      if ((e as { code?: unknown } | null)?.code === 'unknown-work') throw e
      return refuse('cannot', 'não consegui guardar a declaração; nada mudou')
    })
    const marks = mark.map((m) => JSON.stringify(m)).join(' ou ')
    return ok(`Declarado: ${item.title} [${item.id}] tem ${total} passos, um por linha da saída que começa com ${marks}.${lost ? ' As declarações anteriores não deu para ler e se perderam; declare de novo as dos seus outros comandos.' : ''}`, { ...item })
  },
}
