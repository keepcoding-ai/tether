// `tether beings`: the person's hand on the beings, the agents living outside the tether, over the pipe's `being-*` requests.
// tetherd refuses them to an agent (asker-guard.ts). It says where a key is, never the key.
import type { DaemonClient } from '../daemon/client.ts'
import type { BeingInfo } from '../daemon/protocol.ts'
import { parseArgs, UsageError } from './args.ts'

export interface BeingsIo {
  out: (text: string) => void
  connect: () => Promise<DaemonClient | undefined>
}

const USAGE = 'uso: tether beings list [--json] | add <nome> [--isolated] | remove <ser> | renew <ser> | reach <ser> | home <ser> --folder <pasta> | home <ser> --clear  (add e reach: [--desks own|all] [--house yes|no])'

const reachText = ({ reach }: BeingInfo): string =>
  `${reach.desks === 'all' ? 'todas as mesas' : 'só as mesas dele'}; ${reach.house === 'yes' ? 'com a casa' : 'sem a casa'}`

/** One of the known values of an option, or undefined when it was not given. */
function choice<T extends string>(options: Record<string, string>, name: string, known: readonly T[]): T | undefined {
  const v = options[name]
  if (v === undefined) return undefined
  if (!(known as readonly string[]).includes(v)) throw new UsageError(`--${name}: use ${known.join(' ou ')}`)
  return v as T
}

/** The being by id, by id without its prefix, or by a name only one has. */
function find(beings: readonly BeingInfo[], ref: string): BeingInfo {
  const byId = beings.find((b) => b.id === ref) ?? beings.find((b) => b.id === `being-${ref}`)
  if (byId) return byId
  const named = beings.filter((b) => b.name === ref)
  if (named.length === 1) return named[0]!
  throw new Error(named.length > 1 ? `há mais de um ser chamado "${ref}": use o id (${named.map((b) => b.id).join(', ')})` : `ser não encontrado: ${ref} (veja \`tether beings list\`)`)
}

export async function cmdBeings(argv: string[], io: BeingsIo): Promise<number> {
  const [sub, ...rest] = argv
  if (!sub || !['list', 'add', 'remove', 'renew', 'reach', 'home'].includes(sub)) throw new UsageError(USAGE)
  const reaches = sub === 'add' || sub === 'reach'
  const a = parseArgs(rest, { flags: sub === 'list' ? ['json'] : sub === 'add' ? ['isolated'] : sub === 'home' ? ['clear'] : [], valued: reaches ? ['desks', 'house'] : sub === 'home' ? ['folder'] : [] })
  const ref = a.positional.join(' ').trim()
  if ((ref === '') !== (sub === 'list')) throw new UsageError(USAGE)
  const desks = choice(a.options, 'desks', ['own', 'all'])
  const house = choice(a.options, 'house', ['yes', 'no'])
  if (sub === 'reach' && !desks && !house) throw new UsageError('diga o que muda: --desks own|all, --house yes|no')
  const folder = a.options.folder
  if (sub === 'home' && (folder === undefined || folder === '') !== a.flags.has('clear')) throw new UsageError('diga a pasta com --folder <pasta>, ou tire a que há com --clear')
  const isolated = a.flags.has('isolated')
  if (isolated && (desks || house)) throw new UsageError('--isolated não combina com --desks nem --house')
  const reach = isolated ? { desks: 'own' as const, house: 'no' as const } : { ...(desks ? { desks } : {}), ...(house ? { house } : {}) }

  const client = await io.connect()
  if (!client) throw new Error('tetherd parado: os seres são registrados com o tetherd rodando')
  try {
    if (sub === 'add') {
      const being = (await client.request({ t: 'being-add', name: ref, ...reach })).being!
      const { desks, house } = being.reach
      const born = desks === 'all' && house === 'yes' ? 'nasceu com alcance total' : desks === 'own' && house === 'no' ? 'nasceu isolado' : 'nasceu com alcance parcial'
      io.out(`Ser ${being.name} registrado (${being.id}), ${born}: ${reachText(being)}.\n  chave: ${being.keyPath}\n`)
      return 0
    }
    const beings = (await client.request({ t: 'being-list' })).beings ?? []
    if (sub === 'list') {
      if (a.flags.has('json')) io.out(`${JSON.stringify(beings, null, 2)}\n`)
      else if (beings.length === 0) io.out('Nenhum ser registrado.\n')
      else for (const b of beings) io.out(`${b.id}  ${b.name}  (${reachText(b)})\n${b.home !== undefined ? `  pasta: ${b.home}\n` : ''}  chave: ${b.keyPath}\n`)
      return 0
    }
    const { id, name } = find(beings, ref)
    if (sub === 'remove') {
      await client.request({ t: 'being-remove', being: id })
      io.out(`Ser ${name} removido (${id}): a chave dele não vale mais.\n`)
    } else if (sub === 'renew') {
      const being = (await client.request({ t: 'being-renew', being: id })).being!
      io.out(`Chave de ${name} trocada; a antiga não vale mais.\n  chave: ${being.keyPath}\n`)
    } else if (sub === 'home') {
      const being = (await client.request({ t: 'being-home', being: id, home: folder ?? null })).being!
      io.out(being.home === undefined ? `${name} ficou sem pasta: anexa só das pastas das guias dele.\n` : `Pasta de ${name} agora: ${being.home}. Ele anexa arquivos dela nos canais; nada mais muda.\n`)
    } else {
      const being = (await client.request({ t: 'being-reach', being: id, ...reach })).being!
      io.out(`Alcance de ${name} agora: ${reachText(being)}. Já vale na próxima chamada.\n`)
    }
    return 0
  } finally {
    client.close()
  }
}
