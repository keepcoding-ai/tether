// The drawers' preferences as the window reads them (names, default drawer, the capsule's mode), kept in settings.json
// (shared/drawer-settings.ts) through the app's settings channels. Reads come from a cache of the last value main answered:
// the capsule and the menu ask synchronously; the cache is filled at startup and follows every change (the page, the file,
// the menu itself). A change is told to the listeners once, with the new preferences.
import { DRAWER_DEFAULT_KEY, DRAWER_MODE_KEY, defaultDrawerPrefs, drawerNameKey, isDrawerSettingKey, normalizeDrawerName, readDrawerPrefs, type DrawerMode, type DrawerPrefs } from '../shared/drawer-settings.ts'

type Api = Pick<Window['tether'], 'settingsList' | 'settingsSet' | 'onSettingsChanged'>

export interface DrawerPrefsStore {
  get(): DrawerPrefs
  /** Renames drawer `n` (an empty name is the default one). */
  rename(n: number, name: string): void
  /** Stars drawer `n`: Ctrl+` opens it. */
  setDefault(n: number): void
  setMode(mode: DrawerMode): void
  /** Reads the settings again; resolves when the cache holds them. */
  refresh(): Promise<void>
  /** Told after every change of the preferences in force (not when a read finds them the same). */
  onChange(listener: (prefs: DrawerPrefs) => void): () => void
  dispose(): void
}

const same = (a: DrawerPrefs, b: DrawerPrefs): boolean => a.default === b.default && a.mode === b.mode && a.names.every((n, i) => n === b.names[i])

export function createDrawerPrefs(api: Api): DrawerPrefsStore {
  let value = defaultDrawerPrefs()
  const listeners = new Set<(prefs: DrawerPrefs) => void>()
  const put = (next: DrawerPrefs): void => {
    if (same(value, next)) return
    value = next
    for (const l of [...listeners]) { try { l(value) } catch (err) { console.error('drawer prefs', err) } }
  }
  const refresh = async (): Promise<void> => {
    try {
      const entries = (await api.settingsList()).entries
      put(readDrawerPrefs(key => entries.find(e => e.key === key)?.value))
    } catch { /* unreadable: keeps the last */ }
  }
  const off = api.onSettingsChanged(keys => { if (keys.some(isDrawerSettingKey)) void refresh() })
  void refresh()
  return {
    get: () => value,
    rename: (n, name) => {
      const v = normalizeDrawerName(name, n)
      put({ ...value, names: value.names.map((old, i) => (i === n - 1 ? v : old)) })
      void api.settingsSet(drawerNameKey(n), v)
    },
    setDefault: n => { put({ ...value, default: n }); void api.settingsSet(DRAWER_DEFAULT_KEY, n) },
    setMode: mode => { put({ ...value, mode }); void api.settingsSet(DRAWER_MODE_KEY, mode) },
    refresh,
    onChange: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    dispose: () => { off(); listeners.clear() },
  }
}
