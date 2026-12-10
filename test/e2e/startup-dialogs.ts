// The start dialogs Claude Code may show before its input prompt, recognized on the rendered screen text (or raw bytes:
// screenKey drops escapes and whitespace). Shared by the e2e harness and the app e2e tests.
import { screenKey } from '../../src/daemon/ronda-channel.ts'

/** "WARNING: Loading development channels" (from --dangerously-load-development-channels), option 1 preselected. */
export function showsDevChannels(screen: string): boolean {
  const key = screenKey(screen)
  return key.includes('WARNING:Loadingdevelopmentchannels') && key.includes('Iamusingthisforlocaldevelopment')
}

/** Option 1 ("I am using this for local development") is preselected: Enter accepts. */
export const DEV_CHANNELS_KEYS = '\r'
