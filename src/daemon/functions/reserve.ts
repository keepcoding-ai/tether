// What the tether keeps for the person about the background processes and about itself, as functions, for a being that has her
// power (person.ts): the problems no agent solved, the reserve of what agents deleted, the mark of a process that ended, and the
// performance ruler of tetherd. They are over the same code as the pipe's requests `proc-problems`, `proc-resources`,
// `proc-reserved`, `proc-empty`, `proc-seen` and `perf` (server.ts). The recipe of a process in the reserve is not told: only
// what it is for and who deleted it.
import { z } from 'zod'
import type { PerfSnapshot } from '../../core/perf.ts'
import type { ProcProblem } from '../proc-problems.ts'
import { ownerName, type ProcState } from '../procs.ts'
import { confirmed, note, personOnly, type PersonDeps } from './person.ts'
import { defineFunction, FunctionError, type CoreFunction } from './registry.ts'

export interface ReserveFunctionsDeps extends PersonDeps {
  processes: {
    problems(): ProcProblem[]
    counts(): { active: number; closed: number; reserved: number }
    reserved(): ProcState[]
    /** The names that went for good. */
    empty(names?: string[]): Promise<string[]>
    /** Throws `unknown-proc` for one there is not. */
    seen(name: string): Promise<void>
  }
  perf(since: number): PerfSnapshot
}

const SAMPLES_DEFAULT = 60

const Problem = z.object({
  id: z.string(), kind: z.enum(['port', 'memory']), title: z.string(), text: z.string(),
  state: z.enum(['waiting-you', 'with-agents', 'snoozed', 'resolved']).describe('waiting-you: it waits for the person.'), stateText: z.string(),
  processes: z.array(z.string()),
  sides: z.array(z.object({ process: z.string(), pane: z.string().optional(), who: z.string(), needs: z.string() })),
  options: z.array(z.object({ id: z.string(), label: z.string(), consequence: z.string(), recommended: z.boolean().optional() })).describe('What the person is offered.'),
  timeline: z.array(z.object({ at: z.string(), text: z.string(), sub: z.string().optional() })),
  resolution: z.string().optional(),
})
const Reserved = z.object({
  name: z.string(), description: z.string().optional(), purpose: z.string().optional(), owner: z.string().optional(),
  deletedAt: z.string().optional(), deletedBy: z.string().optional(),
})

const problemOf = ({ procs, sides, ...p }: ProcProblem): z.infer<typeof Problem> =>
  ({ ...p, processes: procs, sides: sides.map(({ proc, slotId, who, needs }) => ({ process: proc, ...(slotId !== undefined ? { pane: slotId } : {}), who, needs })) })

function reservedOf({ name, card }: ProcState): z.infer<typeof Reserved> {
  const by = ownerName(card.deletedBy)
  return {
    name, ...(card.description ? { description: card.description } : {}), ...(card.purpose ? { purpose: card.purpose } : {}), ...(card.owner ? { owner: card.owner } : {}),
    ...(card.deletedAt ? { deletedAt: card.deletedAt } : {}), ...(by !== undefined ? { deletedBy: by } : {}),
  }
}

export function reserveFunctions(deps: ReserveFunctionsDeps): CoreFunction[] {
  const { processes } = deps
  return [
    defineFunction({
      id: 'proc.problems', title: 'Ver os problemas dos processos', scope: 'person',
      description: 'See the problems of the background processes that no agent solved alone: two that want the same port, or the machine short of memory. Each says who needs what and what the person is offered. To solve one yourself, use proc.stop, proc.start and proc.restart; it leaves the list when its cause is gone.',
      input: z.object({}), output: z.object({ problems: z.array(Problem) }),
      run: (c) => { personOnly(deps, c, 'proc.problems'); return { problems: processes.problems().map(problemOf) } },
    }),
    defineFunction({
      id: 'proc.resources', title: 'Contar os processos e a reserva', scope: 'person',
      description: 'See how many background processes run, how many are stopped, and how many deleted ones wait in the reserve of the person.',
      input: z.object({}), output: z.object({ running: z.number(), stopped: z.number(), reserved: z.number() }),
      run: (c) => { personOnly(deps, c, 'proc.resources'); const { active, closed, reserved } = processes.counts(); return { running: active, stopped: closed, reserved } },
    }),
    defineFunction({
      id: 'proc.reserved', title: 'Ver a reserva de processos apagados', scope: 'person',
      description: 'See the background processes that agents deleted (proc.forget) and that are kept in the reserve of the person until the retention ends, with who deleted each and when.',
      input: z.object({}), output: z.object({ processes: z.array(Reserved) }),
      run: (c) => { personOnly(deps, c, 'proc.reserved'); return { processes: processes.reserved().map(reservedOf) } },
    }),
    defineFunction({
      id: 'proc.empty', title: 'Esvaziar a reserva de processos', scope: 'person',
      description: 'Erase deleted background processes from the reserve for good, with their recipe, history and output: the ones in `names`, or all of them. There is no way back, so it needs `confirm: true`; read proc.reserved first. The answer names what went.',
      houseEffect: 'What goes cannot be brought back, by the person either.',
      input: z.object({
        names: z.array(z.string()).min(1).optional().describe('Only these, as in proc.reserved. Left out: the whole reserve.'),
        confirm: z.boolean().optional().describe('true: you are sure.'),
      }),
      output: z.object({ erased: z.array(z.string()).describe('The names that went for good.') }),
      run: async (c, { names, confirm }) => {
        const me = personOnly(deps, c, 'proc.empty')
        const there = processes.reserved().map((p) => p.name)
        const lost = (names ?? []).filter((n) => !there.includes(n))
        if (lost.length > 0) throw new FunctionError('unknown-proc', `Nothing was done: not in the reserve: ${lost.join(', ')}. See proc.reserved.`)
        const which = names ?? there
        if (which.length === 0) return { erased: [] }
        confirmed(confirm, `this would erase for good ${which.join(', ')}`)
        // Only what was there when it was asked: one deleted meanwhile stays.
        const erased = await processes.empty(which)
        note(deps, me, `apagou de vez da reserva de processos: ${erased.join(', ') || 'nenhum'}`)
        return { erased }
      },
    }),
    defineFunction({
      id: 'proc.seen', title: 'Marcar como visto um processo que terminou', scope: 'person',
      description: 'Clear the mark that calls the person to a background process that ended by itself or failed to start, once it was dealt with. The process stays as it is.',
      houseEffect: 'The person is no longer called to that end of the process.',
      input: z.object({ name: z.string().describe('The process: its name, as in proc.list.') }), output: z.object({ name: z.string() }),
      run: async (c, { name }) => {
        const me = personOnly(deps, c, 'proc.seen')
        await processes.seen(name)
        note(deps, me, `marcou como visto o fim do processo ${name}`)
        return { name }
      },
    }),
    defineFunction({
      // Of the person: an incident may name a pane of any desk, or a file of the tether.
      id: 'perf.read', title: 'Ler a régua de desempenho', scope: 'person',
      description: 'Read the performance ruler of tetherd, the service behind the panes, when the tether feels slow: how late its loop ran in each sample, the incidents, and the time each kind of work took. The ruler of the window is not here: command.perf.show opens it for the person.',
      input: z.object({
        since: z.number().min(0).optional().describe('Only what is newer than this time, in ms since 1970: the `now` of your last reading.'),
        samples: z.number().int().min(1).max(600).optional().describe(`At most this many samples and incidents, the newest. Default: ${SAMPLES_DEFAULT}.`),
      }),
      output: z.object({
        now: z.number(), intervalMs: z.number(),
        samples: z.array(z.object({ t: z.number(), maxMs: z.number(), p99Ms: z.number() })),
        incidents: z.array(z.object({ t: z.number(), kind: z.string(), data: z.record(z.unknown()).optional() })),
        dropped: z.record(z.number()).describe('Incidents not kept, for there were too many of the kind.'),
        labels: z.record(z.object({ n: z.number(), totalMs: z.number(), maxMs: z.number() })).describe('Each kind of work since tetherd began.'),
      }),
      run: (c, { since, samples }) => {
        personOnly(deps, c, 'perf.read')
        const s = deps.perf(since ?? 0)
        const newest = -(samples ?? SAMPLES_DEFAULT)
        return { now: s.now, intervalMs: s.intervalMs, samples: s.samples.slice(newest), incidents: s.incidents.slice(newest).map(({ t, kind, data }) => ({ t, kind, ...(data ? { data: data as Record<string, unknown> } : {}) })), dropped: s.dropped, labels: s.labels ?? {} }
      },
    }),
  ]
}
