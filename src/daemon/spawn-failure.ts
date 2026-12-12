// The words of a failed spawn: which executable was asked for, where it resolved (or that PATH does not have it), the
// OS error code and what to do next. node-pty throws a bare "File not found: " or "error code: 2"; alone it does not say
// whether the file, the folder or the PATH of the daemon is the problem.
import { stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

export interface SpawnFailureDeps {
  /** Sync answer from a table the caller already probed (probeSpawnFacts); without it nothing is known to exist. */
  exists?: (file: string) => boolean
  platform?: NodeJS.Platform
}

async function isFileAsync(file: string): Promise<boolean> {
  try { return (await stat(file)).isFile() } catch { return false }
}
async function existsAsync(file: string): Promise<boolean> {
  try { await stat(file); return true } catch { return false }
}

/** A spawn that threw inside a synchronous caller: carries the plan so the async catch site can describe it (the probes of the file system are async, never on the loop). */
export class SpawnFailure extends Error {
  readonly plan: SpawnFailureFacts
  constructor(plan: SpawnFailureFacts, cause: unknown) {
    super(errorText(cause), { cause })
    this.name = 'SpawnFailure'
    this.plan = plan
  }
}

/** Where `command` resolves: itself when absolute and present, else the first PATH hit (PATHEXT on Windows); undefined when nowhere. */
export function resolveOnPath(command: string, env: Record<string, string | undefined>, deps: SpawnFailureDeps = {}): string | undefined {
  const platform = deps.platform ?? process.platform
  const exists = deps.exists ?? (() => false)
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT ?? env.Pathext ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)] : ['']
  const dirs = isAbsolute(command) || /[\\/]/.test(command) ? [''] : (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = dir ? join(dir, command + ext) : command + ext
      if (exists(file)) return file
    }
  }
  return undefined
}

/** The OS error code of a spawn failure: a `code`/`errno` of the error, or the "error code: N" node-pty prints. */
export function osCodeOf(e: unknown): string | undefined {
  const err = e as { code?: unknown; errno?: unknown; message?: unknown } | null
  if (typeof err?.code === 'string' || typeof err?.code === 'number') return String(err.code)
  if (typeof err?.errno === 'number' || typeof err?.errno === 'string') return String(err.errno)
  const m = /error code:?\s*(\d+)/i.exec(typeof err?.message === 'string' ? err.message : '')
  return m?.[1]
}

export interface SpawnFailureFacts {
  command: string
  args?: readonly string[] | string
  cwd?: string
  env?: Record<string, string | undefined>
}

/** A message that says the cause, the data and the next step of a spawn that threw `cause`. */
export function describeSpawnFailure(plan: SpawnFailureFacts, cause: unknown, deps: SpawnFailureDeps = {}): string {
  const exists = deps.exists ?? (() => false)
  const env = plan.env ?? process.env
  const raw = (cause as Error | null)?.message ?? String(cause)
  const code = osCodeOf(cause)
  const resolved = resolveOnPath(plan.command, env, deps)
  const where = resolved ? `resolvido em ${resolved}` : `não achado no PATH (${(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean).length} pastas)`
  const cwdGone = plan.cwd !== undefined && !(deps.exists ?? (() => false))(plan.cwd)
  const first = typeof plan.args === 'string' ? plan.args.split(' ')[0] : plan.args?.[0]
  const script = first && isAbsolute(first) && !first.startsWith('-') && !exists(first) ? first : undefined
  let next: string
  if (cwdGone) next = `a pasta de trabalho ${plan.cwd} não existe: crie-a ou abra a guia em outra pasta`
  else if (script) next = `o script ${script} não existe: reinstale o agente ou corrija o caminho`
  else if (!resolved) next = `instale ${plan.command} ou ponha a pasta dele no PATH do tetherd e reinicie o tetherd (o PATH é lido na partida)`
  else next = `confira permissão e arquitetura de ${resolved}; rode-o num terminal para ver o erro do sistema`
  return `não foi possível abrir ${plan.command}: ${where}; erro do sistema: ${code ?? 'sem código'} (${raw.trim() || 'sem texto'}); próximo passo: ${next}`
}

/**
 * The describe step for a real failure: the files it names (the command along PATH, the folder, the first script) are probed
 * with the async fs, then the pure describeSpawnFailure reads the answers. Failure path only; each probe is one stat.
 */
export async function describeSpawnFailureAsync(plan: SpawnFailureFacts, cause: unknown, deps: Pick<SpawnFailureDeps, 'platform'> = {}): Promise<string> {
  const platform = deps.platform ?? process.platform
  const env = plan.env ?? process.env
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT ?? env.Pathext ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)] : ['']
  const dirs = isAbsolute(plan.command) || /[\\/]/.test(plan.command) ? [''] : (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  const candidates = dirs.flatMap((dir) => exts.map((ext) => (dir ? join(dir, plan.command + ext) : plan.command + ext)))
  const first = typeof plan.args === 'string' ? plan.args.split(' ')[0] : plan.args?.[0]
  const known = new Map<string, boolean>()
  await Promise.all([
    ...candidates.map(async (f) => { known.set(f, await isFileAsync(f)) }),
    ...(first && isAbsolute(first) && !first.startsWith('-') ? [isFileAsync(first).then((ok) => { known.set(first, ok) })] : []),
    ...(plan.cwd !== undefined ? [existsAsync(plan.cwd).then((ok) => { known.set(plan.cwd!, ok) })] : []),
  ])
  return describeSpawnFailure(plan, cause, { platform, exists: (f) => known.get(f) === true })
}

/** What a catch site says of a failed spawn: the full description for a SpawnFailure, else the plain error text. */
export async function explainSpawnFailure(e: unknown): Promise<string> {
  return e instanceof SpawnFailure ? describeSpawnFailureAsync(e.plan, e.cause) : errorText(e)
}

/** What an error says, never empty: its message, else its name, else its text, with the message of its `cause` when it has one. */
export function errorText(e: unknown): string {
  const err = e as { message?: unknown; name?: unknown; cause?: unknown } | null
  const own = typeof err?.message === 'string' && err.message.trim() ? err.message.trim() : typeof err?.name === 'string' && err.name !== 'Error' ? err.name : String(e)
  const why = err?.cause instanceof Error && err.cause.message && !own.includes(err.cause.message) ? ` (causa: ${err.cause.message})` : ''
  return own + why
}

/** The words of a launch plan that could not be made (before any process): the engine, what threw and the next step. */
export function describePlanFailure(agent: string, cause: unknown): string {
  return `não foi possível montar o plano de abertura de ${agent}: ${errorText(cause)}; próximo passo: confira a instalação do ${agent} e a configuração do perfil da guia, e o tetherd.log da pasta do tether para a pilha`
}
