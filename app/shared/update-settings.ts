// The settings of the signed update channel (core-settings.ts, section "Atualizações") and how they make the manifest's
// address. Shared by the settings node and the checker (src/update/checker.ts), so the page and the download cannot drift. Pure.

export const UPDATE_CHANNEL_KEY = 'update.channel'
export const UPDATE_URL_KEY = 'update.url'
export const UPDATE_CHANNEL_DEFAULT = 'stable'
export const UPDATE_URL_DEFAULT = 'https://raw.githubusercontent.com/keepcoding-ai/shared/main/tether/channels/<channel>.json'

/** The channel as written, or the default: it goes into a URL, so only letters, digits, ".", "_" and "-". */
export function normalizeUpdateChannel(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z0-9._-]+$/.test(value) ? value : UPDATE_CHANNEL_DEFAULT
}

/** The manifest's address: the setting (or the default) with "<channel>" filled in. */
export function updateChannelUrl(template: unknown, channel: string): string {
  const url = typeof template === 'string' && template.trim() ? template.trim() : UPDATE_URL_DEFAULT
  return url.replaceAll('<channel>', channel)
}
