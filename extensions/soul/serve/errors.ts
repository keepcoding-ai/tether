// The errors of the Soul chat client. `code` is what the caller branches on; the message is for the person (Portuguese).
export type SoulChatErrorCode =
  | 'serve-start' //  `soul serve` did not come up
  | 'serve-options' // the agent folder is already served with another profile or other options
  | 'hands-start' //  the hands process gave no session
  | 'channel' //      the WebSocket could not be opened, or closed with the request in flight (its outcome is unknown)
  | 'refused' //      the server answered with an error (`rpcCode`)
  | 'timeout' //      no answer in time (the outcome is unknown)
  | 'busy' //         too much waiting to be sent or answered
  | 'not-ready' //    the chat is starting or recovering: ask again when its state is `ready`
  | 'in-use' //       another tab of this tether has this conversation open
  | 'closed'

export class SoulChatError extends Error {
  readonly code: SoulChatErrorCode
  /** `refused` only: the JSON-RPC (or HTTP) code the server gave. */
  readonly rpcCode?: number
  constructor(code: SoulChatErrorCode, message: string, rpcCode?: number) {
    super(message)
    this.name = 'SoulChatError'
    this.code = code
    if (rpcCode !== undefined) this.rpcCode = rpcCode
  }
}

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// eslint-disable-next-line no-control-regex
export const plain = (text: string): string => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

/** Text of a child process made safe for a log or an error: no access key and no colour codes. */
export const scrub = (text: string): string => plain(text).replace(/\b(soul_|sk-)[A-Za-z0-9_-]{16,}/g, '[chave]')
