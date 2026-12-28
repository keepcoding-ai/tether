// What this device answers by itself to the renderer (list 3 of the asks): the theme, the settings, the text sizes, what was
// confirmed, the shortcuts, the clipboard, the mute of the bell, the arrangement of the desks. The house never hears of any
// of it, and nothing of the machine's own settings comes here: a screen afar starts as a new installation looks.
import type { SettingsList, SettingWriteResult, TetherApi } from '../../../../app/shared/api.ts'
import { CORE_SETTINGS } from '../../../../app/shared/core-settings.ts'
import { muteUntil } from '../../../../app/shared/os-notify.ts'
import { normalizeAppearance } from '../../../../app/shared/terminal-theme.ts'
import { normalizeTheme, resolveScheme, type ThemeState } from '../../../../app/shared/theme.ts'
import { normalizeUi } from '../../../../app/shared/ui-settings.ts'
import { ConfigurationRegistry, isValidSetting, readExtensionsSettings, settingPath, valueAt, type ExtensionsSettings, type SettingValue } from '../../../../app/shared/vscode-configuration-registry.ts'
import type { ExtensionManifest } from '../../../../extensions/types.ts'
import type { BellMute } from './house.ts'
import type { Kept } from './kept.ts'

type DeviceApi = Pick<TetherApi,
  | 'getTheme' | 'setTheme' | 'onTheme' | 'getUi' | 'setUi' | 'onUi' | 'getTerminalAppearance' | 'setTerminalAppearance' | 'onTerminalAppearance'
  | 'settingsList' | 'settingsSet' | 'settingsReset' | 'onSettingsChanged' | 'onSettingsErrors' | 'onSettingsWriteFailed' | 'setExtSetting' | 'onExtSetting'
  | 'getConfirmations' | 'rememberConfirmation' | 'onConfirmations' | 'keybindingsRead' | 'onKeybindingsChanged' | 'attentionMute'
  | 'writeClipboard' | 'readClipboard' | 'openExternal' | 'windowsPtySync' | 'extSettingsSync' | 'onFontSizeCommand'> & Required<Pick<TetherApi, 'afar'>>

/** Listeners of one thing. */
class Heard<T> {
  readonly #all = new Set<(v: T) => void>()
  readonly on = (l: (v: T) => void): (() => void) => { this.#all.add(l); return () => { this.#all.delete(l) } }
  say(v: T): void { for (const l of [...this.#all]) l(v) }
}

const rec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})

export interface DeviceOptions {
  kept: Kept
  /** Writes what is kept; a failure is said to the renderer once. */
  save(kept: Kept): Promise<void>
  /** The extensions of this bundle, and the ones active in the house: the screen shows what the house has on. */
  manifests: readonly ExtensionManifest[]
  active: readonly string[]
}

/**
 * The choices the renderer resolves the extensions by. What the house has on is on; what it does not name is off, unless the
 * extension declares nothing the house could name it by (app/shared/remote-catalog.ts): that one is as the product has it.
 */
export function extensionChoices(manifests: readonly ExtensionManifest[], active: readonly string[]): { enabled: string[]; disabled: string[] } {
  const on = new Set(active)
  const known = (m: ExtensionManifest): boolean => (m.contributes?.paneTypes?.length ?? 0) > 0 || (m.contributes?.remote?.length ?? 0) > 0
  return { enabled: manifests.filter((m) => on.has(m.id)).map((m) => m.id), disabled: manifests.filter((m) => !on.has(m.id) && known(m)).map((m) => m.id) }
}

export function deviceApi(o: DeviceOptions): { api: DeviceApi; mute: BellMute } {
  const kept: Kept = { ...o.kept }
  let settings = rec(kept.settings)
  const theme = new Heard<ThemeState>(), ui = new Heard<ReturnType<typeof normalizeUi>>(), terminal = new Heard<ReturnType<typeof normalizeAppearance>>()
  const confirmations = new Heard<Record<string, string>>(), ext = new Heard<{ id: string; key: string; value: SettingValue }>()
  const changed = new Heard<string[]>(), failed = new Heard<string>(), muted = new Heard<void>()

  // One write at a time, the last state wins: a slider dragged writes twice, not a hundred times.
  let writing = false, dirty = false
  const save = (): void => {
    dirty = true
    if (writing) return
    writing = true
    void (async () => {
      while (dirty) { dirty = false; try { await o.save({ ...kept, settings }) } catch { failed.say('Este aparelho não guardou a sua escolha; ela vale até fechar a página.') } }
      writing = false
    })()
  }

  const dark = matchMedia('(prefers-color-scheme: dark)')
  const themeNow = (): ThemeState => { const setting = normalizeTheme(settings.theme); return { setting, scheme: resolveScheme(setting, dark.matches) } }
  dark.addEventListener('change', () => { if (themeNow().setting === 'auto') theme.say(themeNow()) })
  const confirmed = (): Record<string, string> => Object.fromEntries(Object.entries(rec(settings.confirmations)).filter((e): e is [string, string] => typeof e[1] === 'string'))

  const registry = new ConfigurationRegistry()
  registry.registerConfiguration(CORE_SETTINGS)
  for (const m of o.manifests) if (m.contributes?.settings) registry.registerConfiguration({ id: m.id, title: m.displayName, properties: m.contributes.settings })

  /** Puts one value in the tree (undefined takes it out) and tells who draws by it. */
  const put = (key: string, value: unknown): void => {
    const before = JSON.stringify(valueAt(settings, key))
    const next = structuredClone(settings)
    const path = settingPath(key)
    let at = next
    for (const p of path.slice(0, -1)) at = at[p] = rec(at[p])
    if (value === undefined) delete at[path[path.length - 1]!]; else at[path[path.length - 1]!] = value
    settings = next
    if (JSON.stringify(valueAt(settings, key)) === before) return
    save()
    if (path[0] === 'theme') theme.say(themeNow())
    if (path[0] === 'ui' || key === 'extensions.channels.fontSize') ui.say(uiNow())
    if (path[0] === 'terminal') terminal.say(normalizeAppearance(settings.terminal))
    if (path[0] === 'confirmations') confirmations.say(confirmed())
    if (path[0] === 'extensions' && path.length === 3) {
      const [, id, name] = path as [string, string, string]
      const v = registry.readAt(settings, key)
      if (v !== undefined) ext.say({ id, key: name, value: v })
    }
    changed.say([key])
  }
  const uiNow = (): ReturnType<typeof normalizeUi> => normalizeUi(settings.ui, (rec(rec(settings.extensions).channels)).fontSize)
  const write = (key: string, value: SettingValue | undefined): SettingWriteResult => {
    const schema = registry.schemaAt(key)
    if (!schema) return { ok: false, message: 'Configuração desconhecida.' }
    if (value !== undefined && !isValidSetting(schema, value)) return { ok: false, message: 'Valor inválido para esta configuração.' }
    put(key, value)
    return { ok: true }
  }
  const nothing = (): (() => void) => () => {}

  const api: DeviceApi = {
    getTheme: async () => themeNow(), setTheme: (s) => put('theme', normalizeTheme(s)), onTheme: theme.on,
    getUi: async () => uiNow(), setUi: (v) => put('ui', normalizeUi(v)), onUi: ui.on,
    getTerminalAppearance: async () => normalizeAppearance(settings.terminal), setTerminalAppearance: (v) => put('terminal', normalizeAppearance(v)), onTerminalAppearance: terminal.on,
    settingsList: async (): Promise<SettingsList> => {
      const titles = new Map(registry.getConfigurationNodes().map((n) => [n.id, n.title ?? n.id]))
      return { errors: [], entries: registry.properties().map((p) => ({ key: p.key, node: p.node, nodeTitle: titles.get(p.node) ?? p.node, schema: p.schema, value: registry.readAt(settings, p.key)!, configured: registry.isConfigured(settings, p.key) })) }
    },
    settingsSet: async (key, value) => write(key, value), settingsReset: async (key) => write(key, undefined),
    onSettingsChanged: changed.on, onSettingsErrors: nothing, onSettingsWriteFailed: failed.on,
    setExtSetting: (id, key, value) => { write(`extensions.${id}.${key}`, value) }, onExtSetting: ext.on,
    getConfirmations: async () => confirmed(), rememberConfirmation: (situation, choice) => put('confirmations', { ...confirmed(), [situation]: choice }), onConfirmations: confirmations.on,
    keybindingsRead: async () => ({ path: '', text: kept.keybindings ?? null }), onKeybindingsChanged: nothing,
    attentionMute: (choice) => { if (choice === null) delete kept.mutedUntil; else kept.mutedUntil = muteUntil(choice, Date.now()); save(); muted.say() },
    writeClipboard: async (text) => { try { await navigator.clipboard.writeText(text); return true } catch { return false } },
    readClipboard: async () => { try { return await navigator.clipboard.readText() } catch { return '' } },
    openExternal: (url) => { if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer') },
    windowsPtySync: () => null,
    extSettingsSync: (): ExtensionsSettings => ({ ...readExtensionsSettings(settings.extensions), ...extensionChoices(o.manifests, o.active) }),
    onFontSizeCommand: nothing,
    afar: {
      loadArrangement: async () => kept.arrangement ?? null,
      saveArrangement: async (a) => { kept.arrangement = a; save() },
    },
  }
  return { api, mute: { until: () => (kept.mutedUntil !== undefined && kept.mutedUntil > Date.now() ? kept.mutedUntil : undefined), onChange: (l) => { muted.on(l) } } }
}
