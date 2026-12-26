// The acts on background processes an agent may do, as functions: the ones of `tether proc`, over the same body of code that
// answers the pipe's `proc-*` requests (server.ts procAsk), signed by the caller; and proc.output, which reads the log on the disk.
// The rest of `proc-*` is in PROCESS_LEFT_OUT, each with where it is or its reason; both tables together are total over the
// pipe's types, so a new `proc-*` does not compile until placed.
import { z } from 'zod'
import { forBroadcast } from '../env-names.ts'
import type { DoorReplyBody } from '../door/port.ts'
import type { Request } from '../protocol.ts'
import type { ProcState } from '../procs.ts'
import { LINES_DEFAULT, LINES_MAX, readProcOutput, recipeSecrets } from './proc-output.ts'
import { defineFunction, FunctionError, type CoreFunction, type FunctionCaller } from './registry.ts'

type ProcType = Extract<Request['t'], `proc-${string}`>

/** The `proc-*` requests that are functions. */
export const PROCESS_ASKS = [
  'proc-list', 'proc-info', 'proc-start', 'proc-stop', 'proc-restart', 'proc-note', 'proc-use', 'proc-release', 'proc-wait', 'proc-unwait',
  'proc-lease', 'proc-adopt', 'proc-forget', 'proc-ports', 'proc-memory',
] as const satisfies readonly ProcType[]
export type ProcAskType = (typeof PROCESS_ASKS)[number]
export type ProcAskRequest = Extract<Request, { t: ProcAskType }>
/** One of them without what tetherd fills in: the request's id and its author. */
export type ProcAsk = { [K in ProcAskType]: Omit<Extract<Request, { t: K }>, 'id' | 'by'> }[ProcAskType]

/** The `proc-*` requests that are not functions over procAsk: where the function is, or why there is none. */
export const PROCESS_LEFT_OUT: Readonly<Record<Exclude<ProcType, ProcAskType>, string>> = {
  'proc-problems': "the person's: proc.problems, in reserve.ts",
  'proc-problem': "the person's answer to a problem: its timeline, the history of the process and the notice to the agents say that she gave it",
  'proc-resources': "the person's: proc.resources, in reserve.ts",
  'proc-reserved': "the person's: proc.reserved, in reserve.ts",
  'proc-restore': 'the history of the process says that the person took it back',
  'proc-empty': "the person's: proc.empty, in reserve.ts",
  'proc-seen': "the person's: proc.seen, in reserve.ts",
  'proc-attach': 'a stream to the connection that asked; a call has one answer: proc.output reads the last lines',
  'proc-detach': 'the end of that stream',
  'proc-host': 'upkeep of the tether itself: the state of the host behind every process',
  'proc-host-stop': 'upkeep of the tether itself: it stops the host behind every process',
}

const Name = z.string().describe('The process: its name, as in proc.list.')
const Reason = z.string().optional().describe('Why, in a few words: it stays in the history and reaches who uses the process.')
const Guard = {
  reason: Reason,
  waitMs: z.number().int().min(0).max(300_000).optional().describe('When others declared a use: wait up to this long (ms) for them to release it. Not together with `force`.'),
  force: z.string().optional().describe('Go ahead over the uses others declared; the text is the reason they will read.'),
  override: z.boolean().optional().describe('Go ahead over a request to wait (proc.wait) of another agent; the ones concerned are told.'),
}
const Note = z.object({
  purpose: z.string().optional().describe('What the process exists for. Empty clears it.'),
  owner: z.string().optional().describe('The agent that looks after it. Default: who started it.'),
  needs: z.array(z.object({ who: z.string(), what: z.string() })).optional().describe('Who still needs it, and for what.'),
  doneNeeds: z.array(z.string()).optional().describe('Whose needs are over.'),
})
const Recipe = z.object({
  command: z.string().describe('The program, without its arguments.'),
  args: z.array(z.string()).optional().describe('Its arguments, one per item.'),
  cwd: z.string().describe('The folder it runs in, as an absolute path.'),
  env: z.record(z.string()).optional().describe('Extra environment variables, by name.'),
  ports: z.array(z.number().int().min(1).max(65535)).optional().describe('The ports it will listen on.'),
  description: z.string().optional(),
  info: z.record(z.string()).optional().describe('Free facts to show with it, by name.'),
  stopGraceMs: z.number().int().min(0).optional().describe('How long it gets to leave after Ctrl+C.'),
})
const Port = z.object({ port: z.number(), listening: z.boolean() })
const Row = z.object({
  name: z.string(),
  status: z.enum(['running', 'stopping', 'stopped', 'exited', 'host-lost', 'failed']),
  pid: z.number().optional(), startedAt: z.string().optional(), endedAt: z.string().optional(), exitCode: z.number().optional(),
  error: z.string().optional(), description: z.string().optional(), purpose: z.string().optional(), owner: z.string().optional(),
  ports: z.array(Port).optional(), memoryMB: z.number().optional(), leaseUntil: z.string().optional(),
  usedBy: z.array(z.object({ until: z.string(), purpose: z.string() })).optional(),
  waitAskedBy: z.string().optional().describe('Who asked the others not to stop, restart or delete it.'),
})

/** What an agent needs of a process at a glance; proc.info has the rest. */
function rowOf(s: ProcState): z.infer<typeof Row> {
  const { card } = s
  return JSON.parse(JSON.stringify({
    name: s.name, status: s.status, pid: s.pid, startedAt: s.startedAt, endedAt: s.exit?.at, exitCode: s.exit?.code, error: s.error,
    description: card.description, purpose: card.purpose, owner: card.owner, ports: s.ports, memoryMB: s.memoryMB, leaseUntil: s.lease?.until,
    usedBy: s.uses?.map((u) => ({ until: u.until, purpose: u.purpose })), waitAskedBy: card.wait?.who,
  })) as z.infer<typeof Row>
}

/** The state with the names of its variables only, and its arguments masked where they look like a secret. */
function openState(s: ProcState): ProcState {
  const m = forBroadcast({ t: 'proc', proc: s })
  return m.t === 'proc' ? m.proc : s
}

/** A start that did not bring the process up is a failure of the call. */
function upOf(s: ProcState): { process: z.infer<typeof Row> } {
  if (s.status === 'failed') throw new FunctionError('spawn-failed', `${s.name} did not start: ${s.error ?? 'no reason given'}`)
  return { process: rowOf(s) }
}

/** `home`: where the logs of the processes are. */
export function processFunctions(ask: (req: ProcAsk, caller: FunctionCaller) => Promise<DoorReplyBody>, home: string): CoreFunction[] {
  const One = z.object({ process: Row })
  const one = async (req: ProcAsk, caller: FunctionCaller): Promise<z.infer<typeof One>> => ({ process: rowOf((await ask(req, caller)).proc!) })
  const recipeOf = (r: z.infer<typeof Recipe>) => ({ ...r, args: r.args ?? [] })
  return [
    defineFunction({
      id: 'proc.list', title: 'Listar os processos de fundo', scope: 'house',
      description: 'See the background processes (servers, workers, loops) kept by the tether, before starting one or when something you depend on is down. Each comes with its state, ports and who looks after it.',
      input: z.object({
        owner: z.string().optional().describe('Only what this agent looks after.'),
        mine: z.boolean().optional().describe('Only what you look after.'),
      }),
      output: z.object({ processes: z.array(Row) }),
      run: async (c, a) => ({ processes: ((await ask({ t: 'proc-list', ...a }, c)).procs ?? []).map(rowOf) }),
    }),
    defineFunction({
      id: 'proc.info', title: 'Ver um processo de fundo por inteiro', scope: 'house',
      description: 'Read everything about one background process: its recipe, its state and its last events. Use it when a process failed, or before you change one that is not yours.',
      input: z.object({ name: Name }),
      output: z.object({ process: z.record(z.unknown()).describe('The whole state; `card` is the recipe and the declared purpose.'), events: z.array(z.record(z.unknown())) }),
      run: async (c, a) => { const r = await ask({ t: 'proc-info', name: a.name }, c); return { process: openState(r.proc!), events: r.events ?? [] } },
    }),
    defineFunction({
      id: 'proc.output', title: 'Ler a saída de um processo de fundo', scope: 'house',
      description: 'Read the last lines a background process printed, to learn why it failed or whether it is ready; with the `cursor` of the answer, only what came after. The output may hold secrets: what looks like one is masked, but not every one can be told, so do not repeat it anywhere else (a message, a file, a commit) beyond the piece you need.',
      input: z.object({
        name: Name,
        lines: z.number().int().min(1).max(LINES_MAX).optional().describe(`At most this many lines. Default: ${LINES_DEFAULT}. Long lines are cut, and fewer come when they are too much text.`),
        run: z.number().int().min(1).optional().describe('The run to read, of the ones in `runs`. Default: the last.'),
        cursor: z.string().max(80).optional().describe('The `cursor` of an earlier answer: go on from there, in the same run.'),
      }),
      output: z.object({
        run: z.number(), runs: z.array(z.number()).describe('The runs whose output is kept; the last one is the newest.'),
        output: z.string().describe('One line each, with the time before it.'), lines: z.number(),
        cursor: z.string().describe('Give it back to read what comes after.'),
        more: z.boolean().describe('Going on from a cursor: there is more already; call again.'),
        earlier: z.boolean().describe('There are lines before these ones.'),
        reset: z.boolean().optional().describe('The place of the cursor is no longer kept: these are the last lines, and some may be missing in between.'),
      }),
      run: async (c, a) => {
        const { name } = (await ask({ t: 'proc-info', name: a.name }, c)).proc! // one there is not ends here, before its name is a path
        return await readProcOutput(home, a, await recipeSecrets(home, name))
      },
    }),
    defineFunction({
      id: 'proc.start', title: 'Iniciar um processo de fundo', scope: 'house', secret: true,
      description: 'Start a server, worker or loop that must keep running after your turn. With a recipe it is registered under the name; without one the stored recipe runs again. Time never stops it: after 4 h, or the lease you ask for, you are called to investigate it. Stop it when you no longer need it.',
      input: z.object({
        name: z.string().describe('Lowercase letters, digits, - and _.'),
        recipe: Recipe.optional(), note: Note.optional(),
        lease: z.string().optional().describe('How long until you are called to investigate it, like "8h" (at most 24h), with `leaseReason`.'),
        leaseReason: z.string().optional(),
        force: z.boolean().optional().describe('Start even when a declared port is busy.'),
      }),
      output: One,
      run: async (c, { recipe, ...a }) => upOf((await ask({ t: 'proc-start', ...a, ...(recipe ? { recipe: recipeOf(recipe) } : {}) }, c)).proc!),
    }),
    defineFunction({
      id: 'proc.stop', title: 'Parar um processo de fundo', scope: 'house',
      description: 'Stop a background process nobody needs running now. Refused when others declared a use of it or asked to wait.',
      houseEffect: 'Stops it for everyone: the agents and the person who depend on it lose it too.',
      input: z.object({ name: Name, ...Guard }), output: One,
      run: (c, a) => one({ t: 'proc-stop', ...a }, c),
    }),
    defineFunction({
      id: 'proc.restart', title: 'Reiniciar um processo de fundo', scope: 'house',
      description: 'Stop a background process and start it again with its stored recipe, for it to take a change of code or settings. Refused when others declared a use of it or asked to wait.',
      houseEffect: 'Everyone who depends on it loses it for a moment, and it comes back as a new run.',
      input: z.object({ name: Name, ...Guard }), output: One,
      run: async (c, a) => upOf((await ask({ t: 'proc-restart', ...a }, c)).proc!),
    }),
    defineFunction({
      id: 'proc.note', title: 'Anotar para que serve um processo e quem cuida dele', scope: 'house',
      description: 'Write what a background process is for, who looks after it and who still needs it, so others know before they touch it.',
      input: z.object({ name: Name, note: Note }), output: One,
      run: (c, a) => one({ t: 'proc-note', ...a }, c),
    }),
    defineFunction({
      id: 'proc.use', title: 'Declarar que você depende de um processo', scope: 'house',
      description: 'Say you depend on a background process for a while, so nobody stops it under you. Do it before a test run against a service; release it when done. Declaring again renews.',
      input: z.object({ name: Name, purpose: z.string().describe('What for.'), duration: z.string().optional().describe('Like "15m" (the default), at most "60m".') }), output: One,
      run: (c, a) => one({ t: 'proc-use', ...a }, c),
    }),
    defineFunction({
      id: 'proc.release', title: 'Liberar um processo de que você dependia', scope: 'house',
      description: 'End the use of a background process you declared with proc.use, as soon as you are done with it.',
      input: z.object({ name: Name }), output: z.object({ process: Row, released: z.boolean().describe('false: you had no use declared.') }),
      run: async (c, a) => { const r = await ask({ t: 'proc-release', name: a.name }, c); return { process: rowOf(r.proc!), released: r.released === true } },
    }),
    defineFunction({
      id: 'proc.wait', title: 'Pedir que ninguém mexa num processo por ora', scope: 'house',
      description: 'Ask the other agents not to stop, restart or delete a background process until you lift it with proc.unwait or the time comes.',
      houseEffect: 'Every other agent is refused when it tries to stop, restart or delete it, until this is lifted.',
      input: z.object({ name: Name, reason: z.string().describe('Why they should wait.'), until: z.string().optional().describe('ISO date and time; without it, until lifted.') }), output: One,
      run: (c, a) => one({ t: 'proc-wait', ...a }, c),
    }),
    defineFunction({
      id: 'proc.unwait', title: 'Tirar o seu pedido de espera de um processo', scope: 'house',
      description: 'Lift the request to wait you made with proc.wait.',
      input: z.object({ name: Name }), output: One,
      run: (c, a) => one({ t: 'proc-unwait', ...a }, c),
    }),
    defineFunction({
      id: 'proc.lease', title: 'Mudar o prazo de um processo que roda', scope: 'house',
      description: 'Set when the tether next calls whoever started a running background process to investigate it, or renew that after the tether called you. Time never stops the process.',
      input: z.object({ name: Name, duration: z.string().describe('From now, like "8h" or "90m", at most 24h.'), reason: z.string().describe('Why it needs the time.') }), output: One,
      run: (c, a) => one({ t: 'proc-lease', ...a }, c),
    }),
    defineFunction({
      id: 'proc.adopt', title: 'Trazer para o tether um processo que já roda fora dele', scope: 'house', secret: true,
      description: 'Bring a process that already runs outside the tether to the board, with the whole recipe the tether will use to restart it. It keeps running untouched.',
      input: z.object({ name: z.string().describe('Lowercase letters, digits, - and _.'), pid: z.number().int().min(1), recipe: Recipe, note: Note.optional() }), output: One,
      run: (c, { recipe, ...a }) => one({ t: 'proc-adopt', ...a, recipe: recipeOf(recipe) }, c),
    }),
    defineFunction({
      id: 'proc.forget', title: 'Apagar um processo parado', scope: 'house',
      description: "Delete a stopped background process nobody needs any more. It leaves every agent's sight and goes to the person's reserve, where only she can restore it.",
      houseEffect: 'It leaves the sight of every agent; only the person can bring it back.',
      input: z.object({ name: Name, waitMs: Guard.waitMs, force: Guard.force, override: Guard.override }),
      output: z.object({ note: z.string().optional().describe('Something worth knowing, as an adopted process that was left running.') }),
      run: async (c, a) => { const { note } = await ask({ t: 'proc-forget', ...a }, c); return note !== undefined ? { note } : {} },
    }),
    defineFunction({
      id: 'proc.ports', title: 'Ver quem ouve em cada porta', scope: 'house',
      description: 'See which ports are taken, and by whom, before choosing one or when a start is refused because its port is busy.',
      input: z.object({ check: z.number().int().min(1).max(65535).optional().describe('Only this port.') }),
      output: z.object({ ports: z.array(z.object({ port: z.number(), listening: z.boolean() })).describe('Each may also have `owner`, `outside` (not of the tether) and `declaredBy`.') }),
      run: async (c, a) => ({ ports: (await ask({ t: 'proc-ports', ...a }, c)).ports ?? [] }),
    }),
    defineFunction({
      id: 'proc.memory', title: 'Ver a memória livre da máquina', scope: 'house',
      description: 'See how much memory this machine has free, before starting something heavy.',
      input: z.object({}), output: z.object({ freeMB: z.number(), totalMB: z.number() }),
      run: async (c) => (await ask({ t: 'proc-memory' }, c)).memory,
    }),
  ]
}
