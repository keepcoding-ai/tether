// "Abrir com ajuste" (the chooser's Tab on a profile row), pure (unit-tested): the profile's command line as text the
// person edits, that text read back into a launch for this tab only, and the profile a "Salvar como perfil novo" would
// save. Nothing here touches the profile it starts from: every function returns new values.
//
// A launch "só desta vez" is a slot created without the profile (protocol `create` with `args` and no `profileId`): with a
// profile, tetherd always puts the profile's own args first (src/core/profile.ts launchOf), so an edited line could not
// take any of them away. The profile's env does not go with it; saving as a new profile keeps it.
import type { Profile, ProfileInput } from '../../src/daemon/protocol.ts'

/** One argument as the line shows it: quoted when it has a space or a quote. */
function quoteArg(a: string): string {
  return a === '' || /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a
}

export function joinCommandLine(tokens: readonly string[]): string {
  return tokens.map(quoteArg).join(' ')
}

/**
 * The command line a profile launches, as the person reads and edits it: the agent's name and the profile's args
 * (`claude --dangerously-skip-permissions`), or a shell's executable, its args and the profile's. A shell profile with no
 * executable (tether's default shell) has no line to edit: undefined.
 */
export function commandLineOf(p: Profile): string | undefined {
  if (p.agent === 'shell') return p.shell ? joinCommandLine([p.shell.command, ...p.shell.args, ...p.args]) : undefined
  return joinCommandLine([p.agent, ...p.args])
}

/** Whether a profile's line can be adjusted. */
export function isAdjustable(p: Profile): boolean {
  return commandLineOf(p) !== undefined
}

/**
 * The line split into arguments as a shell would for this purpose: spaces separate, double quotes group (a `\"` inside
 * is a quote), nothing else is special (Windows paths keep their backslashes). An unclosed quote is an error.
 */
export function splitCommandLine(text: string): string[] | { error: string } {
  const out: string[] = []
  let cur = ''
  let has = false
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '\\' && text[i + 1] === '"') { cur += '"'; i++ }
      else if (c === '"') quoted = false
      else cur += c
      continue
    }
    if (c === '"') { quoted = true; has = true; continue }
    if (/\s/.test(c)) { if (has) { out.push(cur); cur = ''; has = false } continue }
    cur += c
    has = true
  }
  if (quoted) return { error: 'Há uma aspa aberta na linha de comando.' }
  if (has) out.push(cur)
  return out
}

/** What a launch "só desta vez" sends: the agent (or 'shell') and the whole argument list, with no profile. */
export interface AdjustedLaunch {
  kind: Profile['agent']
  /** For an agent, the args after its name; for a shell, the executable first (the shell adapter reads args[0]). */
  args: string[]
}

/** The edited line read back for a launch of this profile's agent. The first word of an agent's line must stay its name. */
export function adjustedLaunch(p: Profile, text: string): AdjustedLaunch | { error: string } {
  const tokens = splitCommandLine(text)
  if ('error' in tokens) return tokens
  if (tokens.length === 0) return { error: 'A linha de comando está vazia.' }
  if (p.agent === 'shell') {
    if (!p.shell) return { error: 'Este perfil usa o shell padrão: não há linha de comando para ajustar.' }
    return { kind: 'shell', args: tokens }
  }
  if (tokens[0]!.toLowerCase() !== p.agent.toLowerCase()) return { error: `A linha começa com “${p.agent}”: mude só os argumentos depois dele.` }
  return { kind: p.agent, args: tokens.slice(1) }
}

/** The name a saved copy starts with. */
export function adjustedName(p: Profile): string {
  return `${p.name} (ajustado)`
}

/**
 * The profile "Salvar como perfil novo" saves: a new one (no id), the same agent, env, folder and extension options as `p`,
 * with the edited line; never the default of its agent. A shell keeps the edited executable and puts the rest as its args.
 */
export function adjustedProfileInput(p: Profile, text: string, name: string): ProfileInput | { error: string } {
  const launch = adjustedLaunch(p, text)
  if ('error' in launch) return launch
  const trimmed = name.trim()
  if (!trimmed) return { error: 'Dê um nome ao perfil novo.' }
  const base: ProfileInput = {
    name: trimmed, agent: p.agent, args: [],
    ...(p.env && Object.keys(p.env).length ? { env: { ...p.env } } : {}),
    ...(p.cwd ? { cwd: p.cwd } : {}),
    ...(p.extensions ? { extensions: structuredClone(p.extensions) } : {}),
  }
  if (p.agent === 'shell') return { ...base, shell: { command: launch.args[0]!, args: [] }, args: launch.args.slice(1) }
  return { ...base, args: launch.args }
}

/** The profile has env vars that a launch "só desta vez" leaves behind (the card says so). */
export function envLeftBehind(p: Profile): boolean {
  return !!p.env && Object.keys(p.env).length > 0
}
