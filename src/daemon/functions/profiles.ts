// The launch profiles as functions, for a being that has the person's power (person.ts). The arguments and the variables of a
// profile may hold secrets, so none of their values leaves here: `profile.list` answers the names of the variables and the
// arguments masked as a broadcast has them (env-names.ts); `profile.save` takes values and answers how many there are; a refusal
// names the field, never what came in it (the errors of core/profile.ts quote it); and they are `secret`, so the log has only the
// names of the fields.
//
// Because the answers are masked, an edit says only what changes: what is left out stays as it is stored, and a mask sent back as
// a value is refused.
import { z } from 'zod'
import { isProfileAgent, validateProfile, type Profile, type ProfileInput } from '../../core/profile.ts'
import { MASK, redactArgs } from '../../core/redact-args.ts'
import { ENV_VALUE_HIDDEN, forBroadcast } from '../env-names.ts'
import { confirmed, note, personOnly, type PersonDeps } from './person.ts'
import { defineFunction, FunctionError, type CoreFunction } from './registry.ts'

export interface ProfileFunctionsDeps extends PersonDeps {
  /** The newest ones; `problem`: the file had one. */
  profiles(): Promise<{ profiles: readonly Profile[]; problem: boolean }>
  /** Throws with the code `invalid-profile` when the profile is not good. */
  saveProfile(input: ProfileInput): Promise<{ profile: Profile; warnings: readonly string[] }>
  deleteProfile(id: string): Promise<void>
}

const Row = z.object({
  id: z.string(), name: z.string(),
  agent: z.string().describe('The agent it starts, or `shell`.'),
  args: z.array(z.string()).describe('The arguments; what looks like a secret is masked.'),
  env: z.array(z.string()).describe('The names of its environment variables. The values are never answered.'),
  cwd: z.string().optional(),
  shell: z.object({ command: z.string(), args: z.array(z.string()) }).optional(),
  default: z.boolean(),
  options: z.record(z.array(z.string())).optional().describe('The names of the options each extension keeps in it.'),
})
const Shell = z.object({
  command: z.string().optional().describe('The program: an absolute path, or a name found on PATH.'),
  args: z.array(z.string()).optional().describe('The arguments of the shell itself, one per item.'),
})

function rowOf(p: Profile): z.infer<typeof Row> {
  const msg = forBroadcast({ t: 'profiles', profiles: [p] })
  const m = msg.t === 'profiles' ? msg.profiles[0]! : undefined
  if (!m) throw new Error('profiles: no masked view')
  return {
    id: m.id, name: m.name, agent: m.agent, args: m.args, env: Object.keys(m.env ?? {}), ...(m.cwd ? { cwd: m.cwd } : {}),
    ...(m.shell ? { shell: { command: redactArgs([m.shell.command])[0]!, args: m.shell.args } } : {}), default: m.default === true,
    ...(m.extensions ? { options: Object.fromEntries(Object.entries(m.extensions).map(([ext, o]) => [ext, Object.keys(o)])) } : {}),
  }
}

/** Which fields are not good, each tried alone: the messages of `validateProfile` quote what came. */
function badFields(p: ProfileInput): string[] {
  const good = (o: Partial<ProfileInput>): boolean => validateProfile({ name: 'x', agent: p.agent, args: [], ...o }).errors.length === 0
  if (!good({})) return ['agent: it is not an agent of this tether']
  return [
    ...(good({ name: p.name }) ? [] : ['name: it is empty']),
    ...p.args.flatMap((a, i) => (good({ args: [a] }) ? [] : [`args[${i}]: tether decides this argument itself at each start`])),
    ...(good({ env: p.env }) ? [] : ['env: a name is empty, has a space or `=`, or is one that tether sets itself']),
    ...(good({ shell: p.shell }) ? [] : ['shell: only for the agent `shell`, and it needs a command']),
  ]
}

const masked = (v: string): boolean => v.includes(MASK) || v.includes(ENV_VALUE_HIDDEN)

export function profileFunctions(deps: ProfileFunctionsDeps): CoreFunction[] {
  const known = async (id: string): Promise<Profile> => {
    const p = (await deps.profiles()).profiles.find((x) => x.id === id)
    if (!p) throw new FunctionError('unknown-profile', 'Nothing was done: there is no profile with this id. See profile.list.')
    return p
  }
  return [
    defineFunction({
      id: 'profile.list', title: 'Listar os perfis', scope: 'person', secret: true,
      description: 'See the launch profiles: the named sets of arguments and variables an agent or a shell starts with. The variables come by name only, and what looks like a secret in the arguments is masked.',
      input: z.object({}), output: z.object({ profiles: z.array(Row), problem: z.boolean().optional().describe('The file of the profiles had a problem; the person sees which in the profiles window.') }),
      run: async (c) => {
        personOnly(deps, c, 'profile.list')
        const { profiles, problem } = await deps.profiles()
        return { profiles: profiles.map(rowOf), ...(problem ? { problem } : {}) }
      },
    }),
    defineFunction({
      id: 'profile.save', title: 'Criar ou editar um perfil', scope: 'person', secret: true,
      description: 'Create a launch profile (without `profile`: give `name` and `agent`) or change one (`profile`: its id). When changing, what you leave out stays, also the values you were not shown. A masked value sent back is refused. The values you give are kept and never answered.',
      houseEffect: 'Every pane that uses the profile starts with it from its next start on.',
      input: z.object({
        profile: z.string().optional().describe('The id of the profile to change, as in profile.list. Left out: a new one.'),
        name: z.string().optional().describe('How it is called: unique.'),
        agent: z.string().optional().describe('Only for a new one: the agent it starts (`claude`, `codex`…), or `shell`.'),
        args: z.array(z.string()).optional().describe('All the arguments, one per item; they replace the ones it has.'),
        env: z.record(z.string()).optional().describe('Variables to set, by name; the others it has stay.'),
        removeEnv: z.array(z.string()).optional().describe('Names of variables to take out.'),
        cwd: z.string().optional().describe('The folder suggested for its new panes. Empty clears it.'),
        shell: Shell.optional().describe('Only for the agent `shell`: what runs.'),
        default: z.boolean().optional().describe('The profile a new pane of this agent gets when none is chosen; only one is.'),
      }),
      output: z.object({ id: z.string(), name: z.string(), agent: z.string(), created: z.boolean(), args: z.number().describe('How many arguments it has.'), env: z.array(z.string()).describe('The names of its variables.'), warnings: z.array(z.string()) }),
      run: async (c, a) => {
        const me = personOnly(deps, c, 'profile.save')
        const old = a.profile === undefined ? undefined : await known(a.profile)
        if (!old && (a.name === undefined || a.agent === undefined)) throw new FunctionError('invalid-input', 'Nothing was done: a new profile needs name and agent; to change one, give its id in profile.')
        if (old && a.agent !== undefined && a.agent !== old.agent) throw new FunctionError('invalid-input', 'Nothing was done: the agent of a profile does not change; make a new profile for the other agent.')
        const hidden = [
          ...((a.args ?? []).some(masked) ? ['args'] : []), ...(Object.values(a.env ?? {}).some(masked) ? ['env'] : []),
          ...([a.shell?.command ?? '', ...(a.shell?.args ?? [])].some(masked) ? ['shell'] : []),
        ]
        if (hidden.length > 0) throw new FunctionError('masked-value', `Nothing was done: ${hidden.join(' and ')} came with the mask that hides a secret, and it would replace the real value. Leave out what does not change, or give the whole real value.`)
        const agent = old?.agent ?? a.agent
        if (!isProfileAgent(agent)) throw new FunctionError('invalid-profile', 'Nothing was done: agent: it is not an agent of this tether.')
        const gone = new Set(a.removeEnv ?? [])
        const env = { ...Object.fromEntries(Object.entries(old?.env ?? {}).filter(([k]) => !gone.has(k))), ...a.env }
        const shell = a.shell || old?.shell ? { command: a.shell?.command ?? old?.shell?.command ?? '', args: a.shell?.args ?? old?.shell?.args ?? [] } : undefined
        const cwd = a.cwd ?? old?.cwd
        const isDefault = a.default ?? old?.default
        const input: ProfileInput = {
          ...(old ? { id: old.id } : {}), name: a.name ?? old!.name, agent, args: a.args ?? old?.args ?? [], env,
          ...(cwd ? { cwd } : {}), ...(shell ? { shell } : {}), ...(isDefault ? { default: true } : {}), ...(old?.extensions ? { extensions: old.extensions } : {}),
        }
        let saved: { profile: Profile; warnings: readonly string[] }
        try { saved = await deps.saveProfile(input) } catch (e) {
          if ((e as { code?: unknown }).code !== 'invalid-profile') throw new FunctionError('failed', 'The profile was not saved: tether could not write it.')
          const bad = badFields(input)
          throw new FunctionError('invalid-profile', `Nothing was done. ${bad.length > 0 ? bad.join('; ') : 'name: another profile has this name'}.`)
        }
        const { profile } = saved
        note(deps, me, `${old ? 'mudou' : 'criou'} o perfil ${profile.id}`)
        return { id: profile.id, name: profile.name, agent: profile.agent, created: !old, args: profile.args.length, env: Object.keys(profile.env ?? {}), warnings: [...saved.warnings] }
      },
    }),
    defineFunction({
      id: 'profile.delete', title: 'Apagar um perfil', scope: 'person', secret: true,
      description: 'Delete a launch profile. The panes that use it keep a copy of what it had and still start; the profile itself does not come back, so it needs `confirm: true`.',
      houseEffect: 'The profile leaves the choices of the person for good.',
      input: z.object({ profile: z.string().describe('The id of the profile, as in profile.list.'), confirm: z.boolean().optional().describe('true: you are sure.') }),
      output: z.object({ deleted: z.string() }),
      run: async (c, { profile: id, confirm }) => {
        const me = personOnly(deps, c, 'profile.delete')
        const p = await known(id)
        confirmed(confirm, 'the profile and the values it keeps would be gone for good')
        await deps.deleteProfile(p.id)
        note(deps, me, `apagou o perfil ${p.id}`)
        return { deleted: p.id }
      },
    }),
  ]
}
