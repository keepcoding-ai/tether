// The starred row of an address's link menu (what a plain click does on an address in text rendered to be read), kept in
// settings.json as `links.plainClick` (app/shared/link-settings.ts). Reads come from a cache of the last value main answered:
// the menu and the click ask synchronously; the cache is filled at startup and follows every change (the page, the file).
import { PLAIN_CLICK_DEFAULT, PLAIN_CLICK_KEY, normalizePlainClick, type PlainClickChoice } from '../shared/link-settings.ts'

type Api = Pick<Window['tether'], 'settingsList' | 'settingsSet' | 'onSettingsChanged'>

export interface PlainClickPref {
  /** The starred row as last known (the default until the first read answers). */
  get(): PlainClickChoice
  /** The row the person starred herself (the setting is in her file); undefined while it is only the default. */
  chosen(): PlainClickChoice | undefined
  /** Stars a row: the cache moves at once, the setting is written. */
  set(choice: PlainClickChoice): void
  /** Reads the setting again; resolves when the cache holds it. */
  refresh(): Promise<void>
  /** Stops following the setting. */
  dispose(): void
}

/** A row of the menu as her choice; the default (the quick view) is no row. */
const star = (choice: PlainClickChoice): PlainClickChoice | undefined => (choice === PLAIN_CLICK_DEFAULT ? undefined : choice)

export function createPlainClickPref(api: Api): PlainClickPref {
  let value: PlainClickChoice = PLAIN_CLICK_DEFAULT
  let chosen: PlainClickChoice | undefined
  const refresh = async (): Promise<void> => {
    try {
      const entry = (await api.settingsList()).entries.find(e => e.key === PLAIN_CLICK_KEY)
      value = normalizePlainClick(entry?.value)
      chosen = entry?.configured && entry.value === value ? star(value) : undefined
    } catch { /* unreadable: keeps the last */ }
  }
  const off = api.onSettingsChanged(keys => { if (keys.some(k => k === PLAIN_CLICK_KEY || k === 'links')) void refresh() })
  void refresh()
  return {
    get: () => value,
    chosen: () => chosen,
    set: choice => { value = choice; chosen = star(choice); void api.settingsSet(PLAIN_CLICK_KEY, choice) },
    refresh,
    dispose: off,
  }
}

let shared: PlainClickPref | undefined
const pref = (): PlainClickPref => (shared ??= createPlainClickPref(window.tether))

/** The starred row in force. */
export const plainClickPref = (): PlainClickChoice => pref().get()
/** The row the person starred herself, if she did. */
export const plainClickChosen = (): PlainClickChoice | undefined => pref().chosen()
/** Stars a row (the link menu's star). */
export const setPlainClickPref = (choice: PlainClickChoice): void => pref().set(choice)
