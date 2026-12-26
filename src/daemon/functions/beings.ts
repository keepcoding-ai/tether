// The beings (beings/registry.ts) as functions: what the pipe's `being-*` requests do, for a being that has the person's power.
// The table is total over the pipe's types: a new `being-*` does not compile until it has its function here.
//
// Each function asks again whether the caller has that power (`total`): it holds even for a caller the catalog did not filter,
// and to any other the function does not exist. They call the registry itself, not the requests, whose log line names the person
// or a pane. No key and no digest leaves here: an answer names the file. They are `secret`, so that a key written by mistake in
// the input is repeated neither in a refusal nor in the log; the line that says on which being it acted is written here.
import { z } from 'zod'
import { beingKeyPath, type Being, type BeingReach, type BeingRegistry } from '../beings/registry.ts'
import type { Request } from '../protocol.ts'
import { defineFunction, FunctionError, unknownFunction, type CoreFunction, type FunctionCaller } from './registry.ts'

type BeingAsk = Extract<Request['t'], `being-${string}`>

export interface BeingFunctionsDeps {
  /** Undefined where the beings are not served. */
  registry(): BeingRegistry | undefined
  home: string
  /** Whether the being has the person's power (the kind `person` of door/reach.ts). */
  total(beingId: string): boolean
  log(msg: string): void
}

const TOTAL: Readonly<BeingReach> = Object.freeze({ desks: 'all', house: 'yes' })

const Id = z.string().describe('The id of the being, as in being.list.')
const Desks = z.enum(['own', 'all']).optional().describe('`own`: only its own desks and the panes in them. `all`: every desk and pane.')
const House = z.enum(['no', 'yes']).optional().describe('`yes`: it also reaches the tether itself (processes, settings, commands of the app).')
const Row = z.object({
  id: z.string(), name: z.string(), createdAt: z.string(),
  reach: z.object({ desks: z.enum(['own', 'all']), house: z.enum(['no', 'yes']) }),
  home: z.string().optional().describe('The folder it may attach files from in the channels, besides those of its panes. Absent: none.'),
  keyPath: z.string().describe('The file that holds its key. The key itself is never answered.'),
  you: z.boolean().describe('Whether it is you.'),
})
const One = z.object({ being: Row })

const said = ({ desks, house }: BeingReach): string => `mesas=${desks} casa=${house}`

export function beingFunctions(deps: BeingFunctionsDeps): CoreFunction[] {
  /** The registry and who acts, or the answer an invented id gets. */
  const enter = async (caller: FunctionCaller, fn: string): Promise<{ registry: BeingRegistry; me: { id: string; name: string } }> => {
    const registry = deps.registry()
    await registry?.ready
    const me = caller.verb.being
    if (!registry || !me || !deps.total(me.id)) {
      const { code, message } = unknownFunction(fn)
      throw new FunctionError(code, message)
    }
    return { registry, me }
  }
  const row = ({ id, name, createdAt, reach, home }: Being, me: { id: string }): z.infer<typeof Row> =>
    ({ id, name, createdAt, reach, ...(home !== undefined ? { home } : {}), keyPath: beingKeyPath(deps.home, id), you: id === me.id })
  const known = (registry: BeingRegistry, id: string): Being => {
    const being = registry.get(id)
    if (!being) throw new FunctionError('unknown-being', 'Nothing was done: there is no being with this id. See being.list.')
    return being
  }
  const confirmed = (confirm: boolean | undefined, what: string): void => {
    if (confirm !== true) throw new FunctionError('needs-confirm', `Nothing was done: ${what}. If that is what you want, repeat it with confirm: true.`)
  }
  const note = (me: { id: string; name: string }, what: string): void => { deps.log(`beings: o ser ${JSON.stringify(me.name)} (${me.id}) ${what}`) }

  const all: Record<BeingAsk, CoreFunction> = {
    'being-list': defineFunction({
      id: 'being.list', title: 'Listar os seres registrados', scope: 'person', secret: true,
      description: 'See the beings, the agents that live outside the tether: the id of each, how far it reaches and the file where its key is. Use it before changing one.',
      input: z.object({}), output: z.object({ beings: z.array(Row) }),
      run: async (c) => { const { registry, me } = await enter(c, 'being.list'); return { beings: registry.list().map((b) => row(b, me)) } },
    }),
    'being-add': defineFunction({
      id: 'being.add', title: 'Registrar um ser', scope: 'person', secret: true,
      description: "Register an agent that lives outside the tether, so it can connect. With neither `desks` nor `house` it is born with total reach, all the person's power: `{ desks: 'all', house: 'yes' }`. For an isolated one, pass `desks: 'own', house: 'no'`; naming only one of the two leaves the other isolated. The answer names the file of its key; the new being reads the key from there.",
      houseEffect: 'A new agent gets into the tether; with total reach it can do all that the person can.',
      input: z.object({ name: z.string().describe('How it is called; its id comes from it. Never a key.'), desks: Desks, house: House }), output: One,
      run: async (c, { name, desks, house }) => {
        const { registry, me } = await enter(c, 'being.add')
        const reach = desks === undefined && house === undefined ? TOTAL : { ...(desks ? { desks } : {}), ...(house ? { house } : {}) }
        const { being } = await registry.add(name, reach)
        note(me, `registrou ${being.id} (${said(being.reach)})`)
        return { being: row(being, me) }
      },
    }),
    'being-reach': defineFunction({
      id: 'being.reach', title: 'Mudar o alcance de um ser', scope: 'person', secret: true,
      description: 'Change how far a being reaches; what you do not name stays, and it holds from its next call on. Narrowing yourself cuts your own access: these functions stop existing for you and you cannot undo it, so it needs `confirm: true`.',
      houseEffect: 'The being gains or loses desks, panes and the tether itself at once.',
      input: z.object({ being: Id, desks: Desks, house: House, confirm: z.boolean().optional().describe('Needed to narrow yourself.') }), output: One,
      run: async (c, { being: id, desks, house, confirm }) => {
        const { registry, me } = await enter(c, 'being.reach')
        if (desks === undefined && house === undefined) throw new FunctionError('invalid-input', 'Nothing was done: say what changes, in desks or house.')
        known(registry, id)
        if (id === me.id && (desks === 'own' || house === 'no')) confirmed(confirm, 'this narrows your own reach, and you could not take it back')
        const being = await registry.setReach(id, { ...(desks ? { desks } : {}), ...(house ? { house } : {}) })
        note(me, `mudou o alcance de ${being.id}: ${said(being.reach)}`)
        return { being: row(being, me) }
      },
    }),
    'being-home': defineFunction({
      id: 'being.home', title: 'Mudar a pasta de um ser', scope: 'person', secret: true,
      description: "Set the one folder a being may attach files from in the channels, besides the folders of its panes; `clear: true` takes it away. It serves only to attach: it changes neither where the being opens panes nor what else it reaches. Refused (`bad-home`): a folder that does not exist, a drive root, the user's profile folder, one that holds the tether's data folder or is inside it, a network path.",
      houseEffect: 'The being can send any file of that folder to the rooms it is in, except those with the name of a secret.',
      input: z.object({ being: Id, home: z.string().optional().describe('The absolute path of the folder.'), clear: z.boolean().optional().describe('In the place of `home`: the being is left with none.') }), output: One,
      run: async (c, { being: id, home, clear }) => {
        const { registry, me } = await enter(c, 'being.home')
        if ((home === undefined) !== (clear === true)) throw new FunctionError('invalid-input', 'Nothing was done: say the folder in home, or clear: true to take away the one there is.')
        known(registry, id)
        const being = await registry.setHome(id, home)
        note(me, being.home === undefined ? `tirou a pasta de ${being.id}` : `mudou a pasta de ${being.id}: ${JSON.stringify(being.home)}`)
        return { being: row(being, me) }
      },
    }),
    'being-renew': defineFunction({
      id: 'being.renew', title: 'Trocar a chave de um ser', scope: 'person', secret: true,
      description: 'Give a being a new key, in the same file, when the old one may have leaked. The old key stops working at once and its connection ends. Renewing yourself cuts your own access until you read the new key from your key file, and your connection may end before the answer, so it needs `confirm: true`.',
      houseEffect: 'The being is disconnected until it reads the new key from its file.',
      input: z.object({ being: Id, confirm: z.boolean().optional().describe('Needed to renew yourself.') }), output: One,
      run: async (c, { being: id, confirm }) => {
        const { registry, me } = await enter(c, 'being.renew')
        known(registry, id)
        if (id === me.id) confirmed(confirm, 'this ends your own key and connection; the new key will be in the same file')
        const { being } = await registry.renew(id)
        note(me, `renovou a chave de ${being.id}`)
        return { being: row(being, me) }
      },
    }),
    'being-remove': defineFunction({
      id: 'being.remove', title: 'Remover um ser', scope: 'person', secret: true,
      description: 'End a being: its key stops working and is deleted, with the events kept for it. It always needs `confirm: true`. Removing yourself cuts your own access for good, and your connection may end before the answer.',
      houseEffect: 'The being loses its access for good; only registering it again, with a new key, brings it back.',
      input: z.object({ being: Id, confirm: z.boolean().optional().describe('Always needed.') }), output: One.describe('The being as it was.'),
      run: async (c, { being: id, confirm }) => {
        const { registry, me } = await enter(c, 'being.remove')
        const being = known(registry, id)
        confirmed(confirm, id === me.id ? 'this removes you, and cuts your own access for good' : 'this removes the being and its key for good')
        if (!(await registry.remove(id))) known(registry, id)
        note(me, `removeu ${being.id}`)
        return { being: row(being, me) }
      },
    }),
  }
  return Object.values(all)
}
