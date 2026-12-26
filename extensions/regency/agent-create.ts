// `regency.create` as an agent runs it (window functions): the draft the card fills comes ready in the input, and the same
// plan runs on the same seams. The Regency does not come to view, nothing is selected in it and no desk is switched.
import type { RunContext } from '../../app/renderer/commands.ts'
import { HUE_NAMES } from '../../app/shared/palette.ts'
import { inputOf, optionalText, PATH_INPUT, pathOf, textOf, textsOf, type AgentInput } from '../command-input.ts'
import { missing, NEW_DESK, planOf, runPlan, type CreateContext, type CreateDraft, type CreateState, type CreateWhat } from './create-rules.ts'
import { createRunner, type CreateSeams } from './renderer/create-run.ts'

const WHATS = ['agent', 'terminal', 'note', 'browser', 'channel', 'desk'] as const satisfies readonly CreateWhat[]
type What = typeof WHATS[number]

/** The fields each `what` reads; one that it does not read is refused, never ignored. */
const READS: Readonly<Record<What, readonly string[]>> = {
  agent: ['desk', 'newDesk', 'color', 'after', 'kind', 'profile', 'folder', 'name', 'joinChannel'],
  terminal: ['desk', 'newDesk', 'color', 'after', 'kind', 'profile', 'folder', 'name'],
  note: ['desk', 'newDesk', 'color', 'after', 'folder'],
  browser: ['desk', 'newDesk', 'color', 'after', 'url', 'browserFor'],
  channel: ['name', 'members'],
  desk: ['name', 'color', 'after'],
}

const text = (description: string) => ({ type: 'string', minLength: 1, description })

export const CREATE_INPUT = inputOf(['what'], {
  what: { type: 'string', enum: [...WHATS], description: 'What to make. An agent, a terminal, a note and a browser tab are born on a desk: give `desk` or `newDesk`.' },
  desk: text('The id of the desk it is born on, one that is awake.'),
  newDesk: text('The name of a desk to make for it, in place of `desk`.'),
  name: text('The name of the agent or terminal; of the desk or channel, where it is needed.'),
  kind: text('The kind of the agent ("claude", "codex"), needed for one; for a terminal, "shell" when left out.'),
  profile: text('The id of the profile it starts with.'),
  folder: text(`The working folder of an agent, a terminal or a note, which need it. ${PATH_INPUT}`),
  color: { type: 'string', enum: [...HUE_NAMES], description: 'The colour of the new desk.' },
  after: text('The id of the desk the new one comes after; the last when left out.'),
  joinChannel: text('The id of an open channel the new agent joins.'),
  url: text('The address the browser tab opens.'),
  browserFor: text('The id of the pane of the agent the browser tab is for; the person when left out.'),
  members: { type: 'array', items: { type: 'string', minLength: 1 }, description: 'The ids of the panes of the agents that join the new channel.' },
})

export const CREATE_TARGETS = { desk: 'desk', after: 'desk', joinChannel: 'channel', browserFor: 'pane', members: 'pane' } as const

function draftOf(input: AgentInput): CreateDraft {
  const what = textOf(input, 'what') as What
  const reads = READS[what]
  if (!reads) throw new Error(`"what" is one of ${WHATS.join(', ')}`)
  const extra = Object.keys(input).filter(k => k !== 'what' && !reads.includes(k))
  if (extra.length > 0) throw new Error(`"${what}" does not read ${extra.join(', ')}`)
  if (what === 'channel') return { what, channel: { name: textOf(input, 'name'), members: textsOf(input, 'members') } }

  const color = optionalText(input, 'color'), after = optionalText(input, 'after')
  const deskNamed = (name: string) => ({ name, ...(color !== undefined ? { color } : {}), ...(after !== undefined ? { after } : {}) })
  if (what === 'desk') return { what, newDesk: deskNamed(textOf(input, 'name')) }

  const desk = optionalText(input, 'desk'), newDesk = optionalText(input, 'newDesk')
  if ((desk === undefined) === (newDesk === undefined)) throw new Error('give one of "desk" and "newDesk"')
  if (newDesk === undefined && (color !== undefined || after !== undefined)) throw new Error('"color" and "after" are of a new desk: give "newDesk"')
  if (desk === NEW_DESK) throw new Error('for a new desk, give its name in "newDesk"')
  const optional = (field: string, as: keyof CreateDraft): Partial<CreateDraft> => { const v = optionalText(input, field); return v === undefined ? {} : { [as]: v } }
  return {
    what,
    ...(desk !== undefined ? { deskId: desk } : { deskId: NEW_DESK, newDesk: deskNamed(newDesk as string) }),
    ...(what === 'browser' ? {} : { cwd: pathOf(input, 'folder') }),
    ...optional('kind', 'kind'), ...optional('profile', 'profileId'), ...optional('name', 'name'),
    ...optional('joinChannel', 'joinChannel'), ...optional('url', 'url'), ...optional('browserFor', 'browserFor'),
  }
}

/** The panes and the desk named that are not there: the card offers only what is, so its rules do not look at them. */
function unknownIn(draft: CreateDraft, ctx: CreateContext): string | undefined {
  const desks = ctx.desks?.desks ?? []
  const after = draft.newDesk?.after
  if (after !== undefined && !desks.some(d => d.id === after)) return `there is no desk "${after}"`
  const panes = new Set(desks.flatMap(d => d.panes.map(p => p.id)))
  const lost = [draft.browserFor, ...(draft.channel?.members ?? [])].find(id => id !== undefined && !panes.has(id))
  return lost === undefined ? undefined : `there is no pane "${lost}"`
}

/** `seamsOf`: the seams of one run; with the call it answers, what they make is recorded as the agent's. */
export const createAct = (seamsOf: (call?: string) => CreateSeams, ctxNow: () => CreateContext) => async (input: AgentInput, run?: RunContext): Promise<unknown> => {
  const ctx = ctxNow()
  const state: CreateState = { draft: draftOf(input), fixed: {}, step: 'details' }
  const wrong = unknownIn(state.draft, ctx) ?? missing(state, ctx)?.error
  if (wrong !== undefined) throw new Error(wrong)
  // Showing the channel in the centre is for the person who asked for it on the card.
  const acts = planOf(state, ctx).filter(a => a.act !== 'show')
  const runner = createRunner(acts, seamsOf(run?.call))
  const ended = await runPlan(acts, runner.exec)
  const { deskId, paneId, channelId } = runner.made
  const made = { ...(deskId !== undefined ? { desk: deskId } : {}), ...(paneId !== undefined ? { pane: paneId } : {}), ...(channelId !== undefined ? { channel: channelId } : {}) }
  if (!ended.ok) throw new Error(`${ended.text ?? 'it was not made'}${Object.keys(made).length > 0 ? ` Made before that: ${JSON.stringify(made)}.` : ''}`)
  return { ...made, ...(ended.warnings.length > 0 ? { warnings: ended.warnings } : {}) }
}
