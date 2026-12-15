// The rich bits an extension draws in a text to read, in place of a bare token or link (the issues' quote of `issue#12`, a
// workflow's chip): the core keeps the providers and every surface that draws text asks them (`ui.links.linkify`, a channel's
// speech, the corner card). The core knows nothing of what a bit is: plain ranges plus one draw. Exposed to the extensions as
// `ui.links.provideBits`. No DOM of its own (unit-tested in test/unit/ext.channels-speech-bits.test.ts).

/**
 * What an extension draws INSIDE a text. The bit lives in the surface's element, so the provider keeps what it must per slot and
 * lets go of a slot that is no longer `isConnected` (a text drawn again leaves its old slots behind).
 */
export interface LinkBitProvider {
  /** The ranges of a plain text this provider draws (a token like `issue#12`). Pure and cheap: called for every plain text. */
  find(text: string): ReadonlyArray<{ start: number; end: number }>
  /**
   * Draws what `token` is into `slot` (an empty span the surface places in the text): a token `find` gave, or the address of a
   * link in the text. True when it is this provider's and `slot` is drawn; false leaves the text or the link as it was.
   */
  draw(token: string, slot: HTMLElement): boolean
}

export interface LinkBits {
  /** An extension draws bits; providers are asked in order of arrival. The handle undoes it. */
  provide(provider: LinkBitProvider): { dispose(): void }
  /** The places of every provider's bits in `text`, in order, never overlapping (an earlier provider wins a clash). */
  find(text: string): ReadonlyArray<{ start: number; end: number }>
  /** The first provider that claims `token` draws it into `slot`; false when none does. */
  draw(token: string, slot: HTMLElement): boolean
}

/** A registry of bit providers; one provider failing never stops the next. */
export function createLinkBits(): LinkBits {
  const providers: LinkBitProvider[] = []
  return {
    provide(provider) {
      providers.push(provider)
      return { dispose: () => { const i = providers.indexOf(provider); if (i >= 0) providers.splice(i, 1) } }
    },
    find(text) {
      if (providers.length === 0) return []
      const found: Array<{ start: number; end: number }> = []
      for (const p of providers) {
        try { for (const r of p.find(text)) if (!found.some(f => r.start < f.end && f.start < r.end)) found.push(r) } catch (e) { console.error('link bit provider failed in find; the next provider is asked', e) }
      }
      return found.sort((a, b) => a.start - b.start)
    },
    draw(token, slot) {
      for (const p of providers) {
        try { if (p.draw(token, slot)) return true } catch (e) { console.error(`link bit provider failed drawing "${token}"; the next provider is asked`, e) }
      }
      return false
    },
  }
}
