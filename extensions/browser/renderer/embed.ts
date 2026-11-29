// Feed B: how another extension (the Regency's "+ Novo") creates a browser tab on a chosen desk without moving the person.
// Pure: no DOM, no import of the renderer host. The browser extension publishes the two gestures in `activate`; with the browser
// off the feed is inactive and every call answers `no-browser`. The same pattern as channels/renderer/embed.ts.

/** Why a tab was not made. */
export type NewTabOutcome =
  | { ok: true; tabId: string }
  | { ok: false; why: 'no-browser' | 'no-desk' | 'no-agent' | 'full' | 'failed' }

/** What a photo of a tab gave (the Regency's peek from afar, RR6): the JPEG as base64url, or why not. */
export type ShotOutcome = { ok: true; jpeg: string } | { ok: false; why: 'no-browser' | 'not-shown' | 'cannot' | 'too-large' | 'no-scope' }

/** What the browser extension gives the feed while it is on. */
export interface BrowserEmbedSource {
  /** A tab of her own ("Você") on `deskId`, at `url` when given. The visible desk, the active pane and the keyboard stay as they are. */
  newTab(opts: { url?: string; deskId: string }): Promise<NewTabOutcome>
  /** A tab born the agent's on `deskId`, shield up before any navigation; failing, nothing is left open. */
  newTabFor(slotId: string, opts: { deskId: string }): Promise<NewTabOutcome>
  /** A photo of the live tab `tabId` (only the image; a tab that is not live is never woken for it). `person`: the device may see the person's own tab. */
  shot(tabId: string, person: boolean): Promise<ShotOutcome>
}

export interface BrowserEmbedFeed {
  /** The browser is on and publishing in this process. */
  readonly active: boolean
  newTab: BrowserEmbedSource['newTab']
  newTabFor: BrowserEmbedSource['newTabFor']
  shot: BrowserEmbedSource['shot']
  /**
   * When the app last took a photo of the tab `tabId` for a device afar (a refused photo leaves nothing), or undefined when
   * none. The mark "seen from afar" on the tab and on the Regency's line reads it (afar-rules.ts) and ends by its own clock.
   */
  shotAt(tabId: string): number | undefined
  /** Hears each photo that was taken (`tabId` and its instant); the handle stops it. */
  onShot(listener: (tabId: string, at: number) => void): { dispose(): void }
}

export interface BrowserEmbedPublisher extends BrowserEmbedFeed {
  /** Turns the feed on with `source`, replacing any earlier one; the handle turns it off (if it is still the current one). */
  publish(source: BrowserEmbedSource): { dispose(): void }
}

const OFF: NewTabOutcome = { ok: false, why: 'no-browser' }

export function createBrowserEmbeds(now: () => number = Date.now): BrowserEmbedPublisher {
  let source: BrowserEmbedSource | undefined
  const shots = new Map<string, number>()
  const listeners = new Set<(tabId: string, at: number) => void>()
  return {
    get active() { return source !== undefined },
    newTab: opts => source ? source.newTab(opts) : Promise.resolve(OFF),
    newTabFor: (slotId, opts) => source ? source.newTabFor(slotId, opts) : Promise.resolve(OFF),
    async shot(tabId, person) {
      if (!source) return { ok: false, why: 'no-browser' }
      const r = await source.shot(tabId, person)
      if (r.ok) {
        const at = now()
        shots.set(tabId, at)
        for (const l of [...listeners]) { try { l(tabId, at) } catch (e) { console.error('browser embeds listener', e) } }
      }
      return r
    },
    shotAt: tabId => shots.get(tabId),
    onShot(listener) {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
    publish(next) {
      source = next
      return { dispose: () => { if (source === next) source = undefined } }
    },
  }
}

export const browserEmbeds: BrowserEmbedPublisher = createBrowserEmbeds()
