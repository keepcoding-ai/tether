// What a real Soul draws on its screen, as the e2e tests must look for it. Pure: no imports, no process.

const squash = (s: string): string => s.replace(/\s+/g, '')

/**
 * The entry notice ("você entrou em #<room> ...") on a Soul screen. Two roads draw it differently:
 * - the terminal road types the notice into the prompt, so its own words are on screen;
 * - the channel road (MCP notification) is drawn by the Soul as ONE line, `▌ Channel <server> · room <room> · from <who>`, and the body is
 *   never shown (soul-cli `channelLine`: "never the content"). The notice comes from the tether itself, so `from tether`.
 */
export function entryNoticeShown(screen: string, room: string): boolean {
  if (squash(screen).includes(squash(`você entrou em #${room}`))) return true
  return screen.split('\n').some((l) => /▌\s*Channel\s+\S.*·\s*room\s+(\S+)\s*·\s*from\s+tether\b/.test(l) && l.replace(/\s+/g, ' ').includes(`room ${room} ·`))
}

/** The line of a finished compaction on a Soul screen: the engine's `Compacted (ctrl+o …)`, an old `Summarized`, or the Soul's `✻ Conversation compacted`. */
export const compactedShown = (screen: string): boolean => /Compacted|Summarized|Conversation compacted/.test(screen)

/** The refusal of `/compact` under `preserve-raw` on a short conversation: soul-sdk `ERROR_MESSAGE_FITS_PRESERVED_RAW` (src/services/compact/commandCall.ts). The product's right answer, not a failure. */
export const nothingToCompactShown = (screen: string): boolean => /Nothing\s+to\s+compact/.test(screen.replace(/\s+/g, ' '))
