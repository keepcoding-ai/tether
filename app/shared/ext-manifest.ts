// The manifest.json of an extension from outside the product: the one validation of it (installing, checking and every start read
// it here), the version of the API it is made for, and the `ExtensionManifest` made whole from its data. The compiler and the
// arch.* tests guard the product's manifests; code from outside reaches neither, so what they demand is demanded here, as data.
// `manifestProblems` answers everything that is wrong at once, each with its field and a cause the person can act on. An icon
// nobody has is not a problem: it draws the default (app/renderer/icons.ts). Pure.
import type { ExtensionManifest, KeyScope, PaneTypeContribution, RemoteUse } from '../../extensions/types.ts'
import { HOSTS } from '../../extensions/types.ts'
import { plainName } from './extension-install.ts'
import { CORE_PANE_NAMES, idProblemText, isExternalId, isHosts, isPlainObject, paneIdentityProblem, type InstalledEntry, type PaneIdentity } from './installed-extensions.ts'
import { isValidSetting, type SettingSchema } from './vscode-configuration-registry.ts'
import { deserialize } from './vscode-contextkey.ts'

/**
 * The version of what an extension gets: the three hosts' APIs and the manifest. `minor` goes up when something is added,
 * `major` when something an extension uses changes or leaves.
 */
export const EXTENSION_API = { major: 1, minor: 27 } as const

export interface ManifestProblem {
  /** Where: 'id', 'contributes.pads[0].title'. */
  field: string
  cause: string
}

/** Whether this tether runs an extension made for `range` ('^1.0'): the same major, a minor that is not newer. The cause when not. */
export function engineProblem(range: unknown): string | undefined {
  const m = typeof range === 'string' ? /^\^(\d{1,5})\.(\d{1,5})$/.exec(range) : null
  const { major, minor } = EXTENSION_API
  if (!m) return `diga a versão das extensões para a qual ela foi feita, como "^${major}.${minor}"`
  return Number(m[1]) === major && Number(m[2]) <= minor ? undefined : `ela foi feita para a versão ${m[1]}.${m[2]} das extensões, e este Tether tem a ${major}.${minor}`
}

// ---------- the rules of one value ----------

/** The cause when the value is wrong. */
type Rule = (v: unknown) => string | undefined

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const text: Rule = v => (isText(v) ? undefined : 'precisa de um texto')
const flag: Rule = v => (typeof v === 'boolean' ? undefined : 'precisa ser true ou false')
const number: Rule = v => (typeof v === 'number' && Number.isFinite(v) ? undefined : 'precisa ser um número')
const texts: Rule = v => (Array.isArray(v) && v.every(t => typeof t === 'string') ? undefined : 'precisa ser uma lista de textos')
const oneOf = (...values: readonly string[]): Rule => v => (values.includes(v as string) ? undefined : `precisa ser ${values.map(x => `"${x}"`).join(' ou ')}`)
const listOf = (...values: readonly string[]): Rule => v => (Array.isArray(v) && v.length > 0 && v.every(x => values.includes(x as string)) ? undefined : `precisa ser uma lista com ${values.map(x => `"${x}"`).join(', ')}`)
const optional = (rule: Rule): Rule => v => (v === undefined ? undefined : rule(v))
const when: Rule = v => {
  if (!isText(v)) return 'precisa de um texto'
  try { deserialize(v); return undefined } catch (e) { return (e as Error).message }
}
const onlyTrue: Rule = v => (v === true ? undefined : 'só aceita true')
const objectSchema: Rule = v => (isPlainObject(v) && v.type === 'object' ? undefined : 'precisa ser um JSON Schema com "type": "object"')

const targets: Rule = v => (isPlainObject(v) && Object.values(v).every(isText) ? undefined : 'precisa ser um objeto de campo para tipo, como { "pane": "pane" }')

const ACCESS_MAX = 200
const access: Rule = v => (Array.isArray(v) && v.length > 0 && v.every(t => isText(t) && t.length <= ACCESS_MAX)
  ? undefined : `diga o que ela usa e por quê: uma lista de frases curtas (até ${ACCESS_MAX} letras cada)`)

const REMOTE_USES: readonly RemoteUse[] = ['direct', 'chat', 'item', 'pc-only']
const WHERES: readonly KeyScope[] = ['window', 'terminal', 'note']
/** A Phosphor name, as the remote app asks for it. */
const REMOTE_ICON = /^[a-z0-9][a-z0-9-]{0,63}$/
const PALETTE_PREFIX = /^[^\p{L}\p{N}\s>@]$/u
const SETTING_KEY = /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/

// ---------- the shape of each contribution ----------

type Shape = Readonly<Record<string, Rule>>

/** Ids `<extension id>.…`, unique in their list: the registries of the window take one owner's id alone. */
const DOTTED = ['commands', 'pads', 'status', 'systemDesks', 'panePills'] as const
/** The contributions that are a list of objects, and what each object holds (its id, when it has a rule of its own, is checked apart). */
const LISTS: Readonly<Record<string, Shape>> = {
  commands: { title: text, category: text, icon: text, when: optional(when), keepKeyWhenUnavailable: optional(flag), ignoreRepeat: optional(flag), description: optional(text), input: optional(objectSchema), scope: optional(oneOf('desk', 'house', 'person')), targets: optional(targets), houseEffect: optional(text), secret: optional(onlyTrue) },
  keybindings: { key: text, where: optional(listOf(...WHERES)), literal: optional(flag) },
  pads: { title: text, shortTitle: optional(text), icon: text, defaultSide: oneOf('left', 'right'), scope: oneOf('global', 'desk', 'panel'), frames: optional(flag), order: optional(number) },
  status: { icon: text, order: optional(number) },
  systemDesks: { title: text, toggleTitle: optional(text), icon: optional(text), color: optional(text), pane: optional(text) },
  panePills: { title: text, icon: text, paneId: text, after: optional(text) },
  paneTypes: { placement: optional(oneOf('main-area')), affinity: optional(oneOf('desk')), remote: oneOf(...REMOTE_USES), remoteTitle: optional(text) },
  procRecipes: { id: text, label: text, description: optional(text), command: text, args: texts, cwd: optional(text), port: optional(number) },
  palettePrefixes: { prefix: v => (typeof v === 'string' && PALETTE_PREFIX.test(v) ? undefined : 'precisa ser um símbolo só, que não seja > nem @'), name: text },
  remote: { id: text, use: oneOf(...REMOTE_USES), title: text, icon: optional(text) },
}
const MENU_ITEM: Shape = { group: text, order: optional(number), label: optional(text), icon: optional(text), kind: optional(oneOf('radio', 'checkbox')) }
const CHOOSER_GROUP: Shape = { id: text, label: text, icon: text }
const CHOOSER_ITEM: Shape = { group: text, name: text, hint: text, icon: text, keywords: texts }
const OTHER_CONTRIBUTIONS: readonly string[] = ['settings', 'menus', 'chooser', 'migrations']

function settingProblem(s: unknown): string | undefined {
  if (!isPlainObject(s)) return 'precisa ser um objeto'
  if (!isText(s.title)) return 'falta title'
  const type = oneOf('boolean', 'string', 'number', 'integer')(s.type)
  if (type) return `type ${type}`
  for (const k of ['enum', 'enumLabels'] as const) if (optional(texts)(s[k])) return `${k} precisa ser uma lista de textos`
  for (const k of ['min', 'max'] as const) if (optional(number)(s[k])) return `${k} precisa ser um número`
  if (optional(text)(s.houseEffect)) return 'houseEffect precisa de um texto'
  if (s.secret !== undefined && s.secret !== true) return 'secret só aceita true'
  return isValidSetting(s as unknown as SettingSchema, s.default) ? undefined : 'default não é um valor que ela aceita'
}

const ownId = (id: string, v: unknown): boolean => typeof v === 'string' && v.startsWith(`${id}.`) && /^(?:\.[a-z0-9-]+)+$/.test(v.slice(id.length))
const ownName = (id: string, v: unknown): boolean => typeof v === 'string' && (v === id || v.startsWith(`${id}-`))

/** Everything that is wrong with a manifest.json, in the order it is read; empty: it can be used. Never throws. */
export function manifestProblems(data: unknown): ManifestProblem[] {
  if (!isPlainObject(data)) return [{ field: 'manifest.json', cause: 'precisa ser um objeto' }]
  const out: ManifestProblem[] = []
  const add = (field: string, cause: string | undefined): void => { if (cause !== undefined) out.push({ field, cause }) }

  const id = isExternalId(data.id) ? data.id : undefined
  if (id === undefined) add('id', idProblemText(data.id))
  for (const k of ['version', 'displayName'] as const) add(k, text(data[k]))
  add('description', optional(text)(data.description))
  if (!isHosts(data.hosts)) add('hosts', `precisa ser uma lista com ${HOSTS.map(h => `"${h}"`).join(', ')}`)
  add('engines.tether', engineProblem(isPlainObject(data.engines) ? data.engines.tether : undefined))
  add('access', access(data.access))
  if (data.requires !== undefined && !(Array.isArray(data.requires) && data.requires.every(isText))) add('requires', 'precisa ser uma lista de ids')
  for (const k of ['devOnly', 'retired', 'daemonWhen', 'live'] as const) if (data[k] !== undefined) add(k, 'só as extensões do próprio Tether usam')

  const c = data.contributes
  if (c === undefined) return out
  if (!isPlainObject(c)) { add('contributes', 'precisa ser um objeto'); return out }
  for (const k of Object.keys(c)) if (!Object.hasOwn(LISTS, k) && !OTHER_CONTRIBUTIONS.includes(k)) add(`contributes.${k}`, 'não existe')
  if (c.migrations !== undefined) add('contributes.migrations', 'só as extensões do próprio Tether usam')

  /** The objects of a list, each checked against its shape; what is not one is told and left out. */
  const items = (at: string, v: unknown, shape: Shape): [string, Record<string, unknown>][] => {
    if (v === undefined) return []
    if (!Array.isArray(v)) { add(at, 'precisa ser uma lista'); return [] }
    return v.flatMap((item: unknown, i): [string, Record<string, unknown>][] => {
      const where = `${at}[${i}]`
      if (!isPlainObject(item)) { add(where, 'precisa ser um objeto'); return [] }
      for (const [k, rule] of Object.entries(shape)) add(`${where}.${k}`, rule(item[k]))
      return [[where, item]]
    })
  }
  const lists = new Map(Object.entries(LISTS).map(([k, shape]) => [k, items(`contributes.${k}`, c[k], shape)]))
  const unique = (list: readonly [string, Record<string, unknown>][], key: string): void => {
    const seen = new Set<unknown>()
    for (const [at, item] of list) { if (item[key] !== undefined && seen.has(item[key])) add(`${at}.${key}`, 'aparece duas vezes'); seen.add(item[key]) }
  }

  for (const k of DOTTED) {
    const key = k === 'commands' ? 'command' : 'id'
    const list = lists.get(k)!
    for (const [at, item] of list) if (id !== undefined && !ownId(id, item[key])) add(`${at}.${key}`, `precisa começar por "${id}." e ter só letras minúsculas, números, hífen e ponto`)
    unique(list, key)
  }

  for (const [at, t] of lists.get('paneTypes')!) {
    const problem = id === undefined ? undefined : paneIdentityProblem(id, t)
    if (problem) add(`${at}.${problem.field}`, problem.cause)
    const listed = t.remote === 'item' || t.remote === 'chat'
    if (listed && t.remoteTitle === undefined) add(`${at}.remoteTitle`, `falta o nome dela no celular (remote é "${String(t.remote)}")`)
    if (t.remoteIcon === undefined ? listed : !(typeof t.remoteIcon === 'string' && REMOTE_ICON.test(t.remoteIcon))) add(`${at}.remoteIcon`, 'precisa do nome de um ícone, como "note"')
  }
  unique(lists.get('paneTypes')!, 'id')

  for (const [at, r] of lists.get('procRecipes')!) {
    if (r.env !== undefined && !(isPlainObject(r.env) && Object.values(r.env).every(v => typeof v === 'string'))) add(`${at}.env`, 'precisa ser um objeto de textos')
    if (!isPlainObject(r.lease) || !isText(r.lease.duration) || !isText(r.lease.reason)) add(`${at}.lease`, 'precisa de duration (como "24h") e reason')
  }

  const settings = isPlainObject(c.settings) ? c.settings : {}
  if (c.settings !== undefined && !isPlainObject(c.settings)) add('contributes.settings', 'precisa ser um objeto')
  for (const [key, schema] of Object.entries(settings)) add(`contributes.settings.${key}`, SETTING_KEY.test(key) ? settingProblem(schema) : 'nome inválido')

  if (c.menus !== undefined && !isPlainObject(c.menus)) add('contributes.menus', 'precisa ser um objeto')
  const menu = items('contributes.menus.app', isPlainObject(c.menus) ? c.menus.app : undefined, MENU_ITEM)
  for (const [at, item] of menu) {
    if (item.toggled === undefined) continue
    const schema = typeof item.toggled === 'string' && Object.hasOwn(settings, item.toggled) ? settings[item.toggled] : undefined
    if (!isPlainObject(schema) || schema.type !== 'boolean') add(`${at}.toggled`, 'precisa ser uma configuração dela do tipo boolean')
  }

  // What may be run from a key, a menu or a pill: its commands, and the ones the core makes for its pads and system desks.
  const idsOf = (k: string, key = 'id'): unknown[] => lists.get(k)!.map(([, item]) => item[key])
  const commands = new Set<unknown>([...idsOf('commands', 'command'), ...idsOf('pads').map(x => `pad.toggle.${String(x)}`), ...idsOf('systemDesks').map(x => `desk.system.${String(x)}`)])
  for (const [at, item] of [...lists.get('keybindings')!, ...menu, ...lists.get('panePills')!]) {
    if (!commands.has(item.command)) add(`${at}.command`, `o comando ${isText(item.command) ? `"${item.command}" ` : ''}não está em contributes.commands`)
  }

  if (c.chooser !== undefined) {
    if (!isPlainObject(c.chooser)) add('contributes.chooser', 'precisa ser um objeto')
    else {
      for (const k of ['groups', 'items'] as const) if (c.chooser[k] === undefined) add(`contributes.chooser.${k}`, 'precisa ser uma lista')
      items('contributes.chooser.groups', c.chooser.groups, CHOOSER_GROUP)
      const choices = items('contributes.chooser.items', c.chooser.items, CHOOSER_ITEM)
      for (const [at, item] of choices) {
        if (id !== undefined && !ownName(id, item.id)) add(`${at}.id`, `precisa ser "${id}" ou começar por "${id}-"`)
        if (!isPlainObject(item.button) || oneOf('create', 'open')(item.button.verb) || !isText(item.button.name)) add(`${at}.button`, 'precisa de verb ("create" ou "open") e name')
      }
      unique(choices, 'id')
    }
  }
  return out
}

/**
 * What of a manifest (or of the registry's copy of one: its `id` and `contributes.paneTypes`) the product already uses: the names
 * of its core's panes and the identity (id, prefix, component, tab) of the panes of its extensions, `product`. A prefix that
 * would take in the other's panes counts as the same. Fields that do not hold their shape are not read (manifestProblems says).
 */
export function productClashes(data: unknown, product: readonly PaneIdentity[]): ManifestProblem[] {
  if (!isPlainObject(data)) return []
  const names = new Set<string>(CORE_PANE_NAMES)
  const prefixes: string[] = []
  for (const t of product) {
    for (const v of [t.id, t.component, t.tabComponent]) names.add(v)
    if (t.idPrefix !== '') { prefixes.push(t.idPrefix); names.add(t.idPrefix.replace(/:$/, '')) }
  }
  const out: ManifestProblem[] = []
  if (typeof data.id === 'string' && names.has(data.id)) out.push({ field: 'id', cause: `"${data.id}" já é nome de uma guia do Tether: escolha outro` })
  const c = data.contributes
  const types = isPlainObject(c) && Array.isArray(c.paneTypes) ? c.paneTypes : []
  types.forEach((t: unknown, i) => {
    if (!isPlainObject(t)) return
    for (const field of ['id', 'component', 'tabComponent'] as const) {
      const v = t[field]
      if (typeof v === 'string' && names.has(v)) out.push({ field: `contributes.paneTypes[${i}].${field}`, cause: `"${v}" já é de uma guia do Tether: escolha outro` })
    }
    const prefix = t.idPrefix
    if (typeof prefix !== 'string' || prefix === '') return
    const other = prefixes.find(q => q.startsWith(prefix) || prefix.startsWith(q)) ?? (names.has(prefix.replace(/:$/, '')) ? prefix : undefined)
    if (other !== undefined) out.push({ field: `contributes.paneTypes[${i}].idPrefix`, cause: other === prefix ? `"${prefix}" já é de uma guia do Tether: escolha outro` : `"${prefix}" tomaria as guias que começam por "${other}", que são do Tether: escolha outro` })
  })
  return out
}

/** The problems as one sentence for a log or a row. */
export const problemsText = (problems: readonly ManifestProblem[]): string => problems.map(p => `${p.field}: ${p.cause}`).join('; ')

// ---------- the manifest made whole ----------

/** A pane type from its data: its options are its names plus what layout.json saved. A type that is not data only (`owns`, `fileOfParams`, `showsOfParams`) has no say from outside. */
function paneTypeOf(data: PaneTypeContribution, displayName: string): PaneTypeContribution {
  const { owns: _owns, optionsOf: _optionsOf, fileOfParams: _fileOfParams, showsOfParams: _showsOfParams, ...type } = data
  const { component, tabComponent } = type
  return { ...type, optionsOf: p => ({ id: p.id, component, tabComponent, title: p.title ?? displayName, params: p.params ?? {} }) }
}

/** The manifest of data already checked (by `manifestOf`, in this process or in the one it came from), with the functions deduced from it. */
export function wholeManifest(data: unknown): ExtensionManifest {
  const m = data as ExtensionManifest
  const paneTypes = m.contributes?.paneTypes
  return paneTypes ? { ...m, contributes: { ...m.contributes, paneTypes: paneTypes.map(t => paneTypeOf(t, m.displayName)) } } : m
}

/** The manifest of a manifest.json. Throws with everything that is wrong. */
export function manifestOf(data: unknown): ExtensionManifest {
  const problems = manifestProblems(data)
  if (problems.length) throw new Error(`manifest.json inválido: ${problemsText(problems)}`)
  return wholeManifest(data)
}

/**
 * The manifest without its functions: what crosses to the window, which makes it whole again with `wholeManifest`. Its name goes
 * as it is shown, so every reader there (menus, pane titles, settings) has it plain; on disk and in main it stays the author's.
 */
export function manifestData(m: ExtensionManifest): unknown { return JSON.parse(JSON.stringify({ ...m, displayName: plainName(m.displayName, m.id) })) }

/**
 * The manifest of an extension whose files cannot be used, from what the registry says of it: its row in "Extensões" and the
 * identity of its panes, so a saved one keeps its place (a pane of no known type is taken for a terminal). It contributes nothing else.
 */
export function registeredManifest(e: Pick<InstalledEntry, 'id' | 'version' | 'displayName' | 'hosts' | 'paneTypes'>): ExtensionManifest {
  const paneTypes = e.paneTypes.map(({ id, idPrefix, component, tabComponent }) => ({ id, idPrefix, component, tabComponent, remote: 'pc-only' as const }))
  return wholeManifest({ id: e.id, version: e.version, displayName: e.displayName, hosts: [...e.hosts], contributes: { paneTypes } })
}
