// The two commands of the sync that take a secret, as an agent runs them (window functions). What was given goes to main and
// nowhere else: no message thrown here repeats it, nor what main answered, which may quote the address.
import { inputOf, type AgentInput } from '../command-input.ts'
import type { ActOutcome, PassphraseOutcome } from './ipc.ts'
import { connectAvailable, looksLikeGitUrl, passphraseAvailable, passphraseInput, PASSPHRASE_OPS, type PassphraseRequest, type SyncView } from './rules.ts'

export const CONNECT_INPUT = inputOf(['url'], {
  url: { type: 'string', minLength: 1, description: 'The address of the git repository: https://…, ssh://… or git@server:path.' },
})

export const PASSPHRASE_INPUT = inputOf(['op'], {
  op: { type: 'string', enum: [...PASSPHRASE_OPS], description: 'set: create it, on the first computer. unlock: give the one that exists, on a new computer. change: another one, with the current. forgot: a new one, without the current.' },
  passphrase: { type: 'string', minLength: 1, description: 'The current one, for unlock and change.' },
  next: { type: 'string', minLength: 1, description: 'The new one, for set, change and forgot.' },
  confirmed: { type: 'boolean', description: 'For forgot, true does it with no question: what was sealed with the old passphrase stays unreadable on this computer, and the other computers are asked for the new one. Without it the person is asked on the screen.' },
})

export interface SyncActDeps {
  view(): SyncView
  connect(url: string): Promise<ActOutcome>
  passphrase(req: PassphraseRequest): Promise<PassphraseOutcome>
  /** The person's box for a forgotten passphrase. */
  askForgot(): Promise<unknown>
}

export function syncActs(deps: SyncActDeps) {
  return {
    async connect(input: AgentInput): Promise<void> {
      if (!connectAvailable(deps.view())) throw new Error('the sync is connected already, or connecting')
      if (typeof input.url !== 'string' || !looksLikeGitUrl(input.url)) throw new Error('"url" is not the address of a git repository')
      if (!(await deps.connect(input.url)).ok) throw new Error('the repository was not connected')
    },
    async passphrase(input: AgentInput): Promise<void> {
      if (!passphraseAvailable(deps.view())) throw new Error('the sync is not connected to a repository')
      if (input.op === 'forgot' && input.confirmed !== true) { await deps.askForgot(); return }
      const { confirmed: _confirmed, ...req } = input
      const checked = passphraseInput(req)
      if ('error' in checked) throw new Error('the passphrase given is missing or too short for this "op"')
      if (!(await deps.passphrase(req as unknown as PassphraseRequest)).ok) throw new Error('the passphrase was not accepted')
    },
  }
}
