// What the person does to a pane and to a pause under way, as functions, for a being that has her power (person.ts): the pause,
// the patrol of a pane, its emblem and color, and the unread mark. They are `secret` only so that the log has the names of the
// fields and not the texts (a nudge, a criterion); the line that says on which pane it acted is written here.
//
// The nudge and the criterion of a patrol reach the agent of the pane as a message: the ones a being sets begin with its name, so
// the agent takes them neither for its own nor for the person's.
import { z } from 'zod'
import type { PauseBatch } from '../pause.ts'
import type { SlotState } from '../protocol.ts'
import type { RondaChange } from '../ronda.ts'
import { confirmed, note, personOnly, type PersonDeps } from './person.ts'
import { defineFunction, FunctionError, type CoreFunction } from './registry.ts'

type RondaState = NonNullable<SlotState['ronda']>

export interface PaneFunctionsDeps extends PersonDeps {
  /** The state of a pane; throws `unknown-slot` for one there is not. */
  pane(id: string): SlotState
  pause: {
    get(): PauseBatch | undefined
    remove(pane: string): Promise<PauseBatch>
    cancel(): Promise<PauseBatch>
    resume(panes?: string[]): Promise<PauseBatch>
    moreAnswer(pane: string, accept: boolean): Promise<PauseBatch>
  }
  ronda: {
    get(pane: string): Promise<RondaState | null>
    set(pane: string, change: RondaChange): Promise<{ ronda: RondaState | null; rondaOutcome?: string }>
    off(pane: string, force: boolean): Promise<{ rondaOutcome?: string }>
  }
  /** `null` takes it out; a field left out stays. */
  identity(pane: string, emblem: string | null | undefined, hue: number | null | undefined): Promise<SlotState>
  /** Whether the mark changed. */
  unread(pane: string, on: boolean): boolean
}

/** With the name of the being before it, it fits in what a patrol keeps of a text (ronda.ts). */
const TEXT_MAX = 400

const Pane = z.string().describe('The pane: its slot id.')
const Text = (what: string): z.ZodOptional<z.ZodString> => z.string().max(TEXT_MAX).optional().describe(`${what} At most ${TEXT_MAX} characters; empty clears it; left out, it stays.`)
const Pause = z.object({
  id: z.string(), state: z.enum(['pausing', 'paused', 'resuming', 'closed']), createdAt: z.string(),
  panes: z.array(z.object({
    pane: z.string(), agent: z.string(), state: z.string(), since: z.string(), deadlineAt: z.string().optional(),
    doing: z.string().optional().describe('What the agent said it is doing.'),
    note: z.string().optional().describe('Where it stopped and what comes next.'),
    more: z.object({ minutes: z.number(), reason: z.string().optional(), answer: z.enum(['accepted', 'denied']).optional() }).optional().describe('The extra time it asked for; no `answer`: nobody answered yet.'),
    skipReason: z.string().optional(),
  })),
})
const Patrol = z.object({
  intervalMinutes: z.number(), nudge: z.string().optional(), criterion: z.string().optional(), nextAt: z.string(), lastAt: z.string().optional(),
  channel: z.enum(['listening', 'none']).optional().describe('Whether the agent can hear it now.'),
})

const pauseOf = (b: PauseBatch): z.infer<typeof Pause> => ({
  id: b.id, state: b.state, createdAt: b.createdAt,
  panes: b.entries.map((e) => ({
    pane: e.slotId, agent: e.kind, state: e.state, since: e.since, ...(e.deadlineAt ? { deadlineAt: e.deadlineAt } : {}), ...(e.phrase ? { doing: e.phrase } : {}), ...(e.note ? { note: e.note } : {}),
    ...(e.more ? { more: { minutes: e.more.minutes, ...(e.more.reason ? { reason: e.more.reason } : {}), ...(e.more.answer ? { answer: e.more.answer } : {}) } } : {}), ...(e.skipReason ? { skipReason: e.skipReason } : {}),
  })),
})
const patrolOf = (r: RondaState): z.infer<typeof Patrol> => ({
  intervalMinutes: r.intervalMs / 60_000, ...(r.nudge ? { nudge: r.nudge } : {}), ...(r.criterion ? { criterion: r.criterion } : {}), nextAt: r.nextAt, ...(r.lastAt ? { lastAt: r.lastAt } : {}), ...(r.channel ? { channel: r.channel } : {}),
})

export function paneFunctions(deps: PaneFunctionsDeps): CoreFunction[] {
  const signed = (name: string, text: string | undefined): string | undefined => (text === undefined || text.trim() === '' ? text : `${name}: ${text}`)
  return [
    defineFunction({
      id: 'pause.get', title: 'Ver a pausa em andamento', scope: 'person', secret: true,
      description: 'See the pause under way: each pane in it, whether it stopped, the note it left and the extra time it asked for. No `pause` in the answer: there is none.',
      input: z.object({}), output: z.object({ pause: Pause.optional() }),
      run: (c) => { personOnly(deps, c, 'pause.get'); const b = deps.pause.get(); return b && b.state !== 'closed' ? { pause: pauseOf(b) } : {} },
    }),
    defineFunction({
      id: 'pause.remove', title: 'Tirar um painel da pausa', scope: 'person', secret: true, targets: { pane: 'pane' },
      description: 'Take one pane out of the pause under way: its agent goes on working, and the pause neither waits for it nor resumes it.',
      houseEffect: 'The pause no longer holds the pane.',
      input: z.object({ pane: Pane }), output: z.object({ pause: Pause }),
      run: async (c, { pane }) => { const me = personOnly(deps, c, 'pause.remove'); deps.pane(pane); const b = await deps.pause.remove(pane); note(deps, me, `tirou o painel ${pane} da pausa ${b.id}`); return { pause: pauseOf(b) } },
    }),
    defineFunction({
      id: 'pause.cancel', title: 'Cancelar a pausa', scope: 'person', secret: true,
      description: 'Drop the pause under way. The agents that already stopped stay stopped and are no longer resumed with their notes, so it needs `confirm: true`; to put them back to work use `pause.resume`.',
      houseEffect: 'The whole pause ends, for every agent in it.',
      input: z.object({ confirm: z.boolean().optional().describe('true: you are sure.') }), output: z.object({ pause: Pause }),
      run: async (c, { confirm }) => {
        const me = personOnly(deps, c, 'pause.cancel')
        if ((deps.pause.get()?.state ?? 'closed') !== 'closed') confirmed(confirm, 'the agents that stopped would not be resumed with their notes')
        const b = await deps.pause.cancel()
        note(deps, me, `cancelou a pausa ${b.id}`)
        return { pause: pauseOf(b) }
      },
    }),
    defineFunction({
      id: 'pause.resume', title: 'Retomar da pausa', scope: 'person', secret: true, targets: { panes: 'pane' },
      description: 'Put the agents that stopped in the pause back to work, each with the note it left: the ones named in `panes`, or all of them. It answers at once; `pause.get` says who resumed.',
      houseEffect: 'The agents wake and go on with their work.',
      input: z.object({ panes: z.array(z.string()).optional().describe('Slot ids. Left out: every one that stopped.') }), output: z.object({ pause: Pause }),
      run: async (c, { panes }) => {
        const me = personOnly(deps, c, 'pause.resume')
        for (const p of panes ?? []) deps.pane(p)
        const b = await deps.pause.resume(panes)
        note(deps, me, `retomou da pausa ${b.id}: ${panes ? panes.join(', ') : 'todos os painéis'}`)
        return { pause: pauseOf(b) }
      },
    }),
    defineFunction({
      id: 'pause.more-answer', title: 'Responder a quem pediu mais tempo', scope: 'person', secret: true, targets: { pane: 'pane' },
      description: 'Answer a pane that asked for more time before it stops: `accept: true` lets it have the time; `accept: false` ends its deadline now, and it is interrupted.',
      houseEffect: 'With `accept: false` the agent is interrupted at once.',
      input: z.object({ pane: Pane, accept: z.boolean() }), output: z.object({ pause: Pause }),
      run: async (c, { pane, accept }) => { const me = personOnly(deps, c, 'pause.more-answer'); deps.pane(pane); const b = await deps.pause.moreAnswer(pane, accept); note(deps, me, `${accept ? 'aceitou' : 'negou'} mais tempo ao painel ${pane} na pausa ${b.id}`); return { pause: pauseOf(b) } },
    }),
    defineFunction({
      id: 'ronda.get', title: 'Ver a ronda de um painel', scope: 'person', secret: true, targets: { pane: 'pane' },
      description: 'See the patrol of a pane, the clock that nudges its agent when it is idle: how often, the extra text, the stop criterion and when the next one comes. No `patrol` in the answer: it is off.',
      input: z.object({ pane: Pane }), output: z.object({ patrol: Patrol.optional() }),
      run: async (c, { pane }) => { personOnly(deps, c, 'ronda.get'); const r = await deps.ronda.get(pane); return r ? { patrol: patrolOf(r) } : {} },
    }),
    defineFunction({
      id: 'ronda.set', title: 'Ligar ou ajustar a ronda de um painel', scope: 'person', secret: true, targets: { pane: 'pane' },
      description: 'Turn on the patrol of a pane, or change it: from time to time, when its agent is idle, tether nudges it to go on. What you write in `nudge` and `criterion` reaches the agent with your name before it. What you leave out stays.',
      houseEffect: 'The agent of the pane is woken at each interval until the patrol is off.',
      input: z.object({ pane: Pane, interval: z.string().optional().describe('`10m`, `1h`, `1h30m`; from 1 minute to 24 hours. A new one without it: 20m.'), nudge: Text('What to add to the nudge.'), criterion: Text('When the agent should stop: it is asked about it before it turns the patrol off.') }),
      output: z.object({ patrol: Patrol.optional(), outcome: z.string().describe('created, updated or unchanged.') }),
      run: async (c, { pane, interval, nudge, criterion }) => {
        const me = personOnly(deps, c, 'ronda.set')
        const texts = { nudge: signed(me.name, nudge), criterion: signed(me.name, criterion) }
        const r = await deps.ronda.set(pane, { ...(interval !== undefined ? { interval } : {}), ...(texts.nudge !== undefined ? { nudge: texts.nudge } : {}), ...(texts.criterion !== undefined ? { criterion: texts.criterion } : {}) })
        note(deps, me, `ajustou a ronda do painel ${pane}`)
        return { ...(r.ronda ? { patrol: patrolOf(r.ronda) } : {}), outcome: r.rondaOutcome ?? 'updated' }
      },
    }),
    defineFunction({
      id: 'ronda.off', title: 'Desligar a ronda de um painel', scope: 'person', secret: true, targets: { pane: 'pane' },
      description: 'Turn off the patrol of a pane. One with a stop criterion is refused (`ronda-criterion`) unless `force: true`: read it with `ronda.get` first. `outcome: was-off` when there was none.',
      houseEffect: 'The agent of the pane is no longer woken when it is idle.',
      input: z.object({ pane: Pane, force: z.boolean().optional().describe('true: turn it off over its stop criterion.') }), output: z.object({ outcome: z.string() }),
      run: async (c, { pane, force }) => {
        const me = personOnly(deps, c, 'ronda.off')
        if (force !== true && (await deps.ronda.get(pane))?.criterion) throw new FunctionError('ronda-criterion', 'Nothing was done: this patrol has a stop criterion. Read it with ronda.get and, if it was met or no longer matters, repeat with force: true.')
        const r = await deps.ronda.off(pane, force === true)
        if (r.rondaOutcome === 'off') note(deps, me, `desligou a ronda do painel ${pane}`)
        return { outcome: r.rondaOutcome ?? 'off' }
      },
    }),
    defineFunction({
      id: 'pane.identity', title: 'Mudar o emblema e a cor de um painel', scope: 'person', secret: true, targets: { pane: 'pane' },
      description: 'Set the emblem and the color by which the person knows the agent of a pane, or take them out with `clear`. What you leave out stays.',
      houseEffect: 'The agent looks different everywhere the person sees it, also on her devices.',
      input: z.object({
        pane: Pane, emblem: z.string().optional().describe('The id of an emblem of the library of the app, as another pane has it.'), hue: z.number().int().min(0).max(359).optional().describe('The color, as a hue in degrees.'),
        clear: z.array(z.enum(['emblem', 'hue'])).optional().describe('What to take out.'),
      }),
      output: z.object({ pane: z.string(), emblem: z.string().optional(), hue: z.number().optional() }),
      run: async (c, { pane, emblem, hue, clear }) => {
        const me = personOnly(deps, c, 'pane.identity')
        const out = new Set(clear ?? [])
        if ((emblem !== undefined && out.has('emblem')) || (hue !== undefined && out.has('hue'))) throw new FunctionError('invalid-input', 'Nothing was done: the same thing is set and cleared.')
        if (emblem === undefined && hue === undefined && out.size === 0) throw new FunctionError('invalid-input', 'Nothing was done: say what changes, in emblem, hue or clear.')
        const s = await deps.identity(pane, out.has('emblem') ? null : emblem, out.has('hue') ? null : hue)
        note(deps, me, `mudou o emblema ou a cor do painel ${pane}`)
        return { pane, ...(s.emblem !== undefined ? { emblem: s.emblem } : {}), ...(s.hue !== undefined ? { hue: s.hue } : {}) }
      },
    }),
    defineFunction({
      id: 'pane.unread', title: 'Marcar um painel como não lido ou lido', scope: 'person', secret: true, targets: { pane: 'pane' },
      description: 'Mark a pane as unread, so that the person comes back to it, or as read (`unread: false`). `changed: false` when it was so already, or when the pane is commanded by an agent, which is who hears from it.',
      houseEffect: 'The mark of the pane changes for the person, also on her devices.',
      input: z.object({ pane: Pane, unread: z.boolean().optional().describe('Default: true.') }), output: z.object({ pane: z.string(), changed: z.boolean() }),
      run: (c, { pane, unread }) => {
        const me = personOnly(deps, c, 'pane.unread')
        const changed = deps.unread(pane, unread !== false)
        if (changed) note(deps, me, `marcou o painel ${pane} como ${unread === false ? 'lido' : 'não lido'}`)
        return { pane, changed }
      },
    }),
  ]
}
