// The inputs of the core's commands that open a box, as JSON Schema: what an agent gives instead of the person's choice
// (command-acts.ts runs it). No field is `required`: with no input at all the command is the person's gesture, and the act says
// which field is missing. A field that names a pane or a desk is in the command's `targets` (app-commands.ts).
import type { JsonSchema } from '../shared/functions.ts'
import { HUE_NAMES } from '../shared/palette.ts'
import { FONT_SIZE_RANGE, LINE_HEIGHT_RANGE, SCROLLBACK_RANGE, TERMINAL_FONTS, TERMINAL_PRESETS } from '../shared/terminal-theme.ts'
import { THEME_SETTINGS } from '../shared/theme.ts'
import { DIRECTIONS } from './create.ts'

const object = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: 'object', additionalProperties: false, properties })
const text = (description: string): JsonSchema => ({ type: 'string', minLength: 1, description })
const yes = (description: string): JsonSchema => ({ type: 'boolean', description })

const PANE = text('The id of the pane; for an agent or a terminal it is its slot id.')
const DESK_AROUND = text('The id of the desk that pane is in. It has to be that one.')
const INTERRUPT = yes('Set it to true to stop an agent in the middle of its turn: the work of that turn is cut, the conversation is kept. Without it, an agent at work is only stopped after the person confirms on the screen.')

const OPEN = {
  desk: text('The id of the desk it is born in: one of the queue, awake.'),
  folder: text('The absolute path of the folder it opens in.'),
  profile: text('The id of the launch profile to open.'),
  engine: text('With no `profile`: the agent to open ("claude", "shell"…), by the profile the desk usually takes.'),
  name: text('The name of the new pane. Without it, it names itself.'),
}
const SIDE: JsonSchema = { type: 'string', enum: [...DIRECTIONS], description: 'On which side. Without it, "right".' }

export const OPEN_INPUT = object({ ...OPEN, beside: text('The id of a pane of that desk: the new one is a tab of its group. Without it, a tab of the desk\'s active group.') })
export const OPEN_AT_EDGE_INPUT = object({ ...OPEN, beside: text('The id of a pane of that desk: the new one takes a whole side of its frame.'), side: SIDE })
export const OPEN_FRAME_INPUT = object({ ...OPEN, side: SIDE })
export const DUPLICATE_INPUT = object({ pane: PANE, desk: DESK_AROUND })

const STOP = 'true ends what runs in it: work under way is lost, an agent\'s conversation is kept and can be reopened, a terminal\'s is not. false leaves it running with no pane. Without it, the person is asked on the screen.'
export const CLOSE_INPUT = object({ pane: PANE, stop: yes(STOP) })
export const CLOSE_FRAME_INPUT = object({ pane: text('The id of any pane of the group whose tabs close.'), desk: DESK_AROUND, stop: yes(`For every tab: ${STOP}`) })
export const PANE_INPUT = object({ pane: PANE })
export const SLEEP_INPUT = object({ pane: PANE, interrupt: INTERRUPT })
export const PROFILE_INPUT = object({
  pane: PANE,
  profile: { type: 'string', description: 'The id of the launch profile, of the same agent. Empty takes the profile away.' },
  restart: yes('true restarts the agent now on the same conversation: the work of a turn under way is cut. Without it, the profile takes effect the next time the agent starts.'),
})
export const MOVE_INPUT = object({ pane: PANE, desk: text('The id of the desk it goes to: one of the queue, awake.') })

/** A target of kind `person`: tetherd takes it only from who has total reach. */
const ON_SCREEN: JsonSchema = { type: 'string', enum: ['person'], description: 'Give "person" to do it even where the person is looking: it changes what she sees, and asks for total reach. Without it, nothing is done there.' }
const GROUP_PANE = text('The id of any pane of the group.')
export const SHOW_INPUT = object({ desk: text('The id of the desk where it changes; the one in front of the person stays in front.'), onScreen: ON_SCREEN })
export const COLLAPSE_INPUT = object({ pane: GROUP_PANE, desk: DESK_AROUND, collapsed: yes('true leaves only its strip of tabs, false opens it. Without it, the other way round from now.'), onScreen: ON_SCREEN })
export const MAXIMIZE_INPUT = object({ pane: GROUP_PANE, desk: DESK_AROUND, maximized: yes('true leaves it alone on the desk, false brings the others back. Without it, the other way round from now.'), onScreen: ON_SCREEN })
export const GROUP_VIEW_INPUT = object({ pane: GROUP_PANE, desk: DESK_AROUND })
export const DETAILS_INPUT = object({ pane: PANE, shown: yes('true shows the bar, false hides it. Without it, the other way round from now.') })

const PAD = text('The id of the pad ("explorer.files"); one that does not exist is answered with the ones there are.')
export const PAD_INPUT = object({ pad: PAD })
export const MOVE_PAD_INPUT = object({ pad: PAD, side: { type: 'string', enum: ['left', 'right'], description: 'The side bar it goes to. Without it, the other one.' } })

export const DESK_INPUT = object({
  desk: text('The id of the desk to change.'),
  name: text('Its new name.'),
  color: { type: 'string', enum: [...HUE_NAMES], description: 'Its new color.' },
  place: { type: 'string', enum: ['left', 'right', 'first', 'last'], description: 'Where it goes in the queue of desks: one step to a side, or to an end.' },
})
export const CLOSE_DESK_INPUT = object({
  desk: text('The id of the desk to close.'),
  stop: yes('true ends everything that runs in it and closes its panes: work under way is lost, the agents\' conversations are kept and can be reopened. Without it and without `moveTo`, the person is asked on the screen.'),
  moveTo: text('The id of the desk that takes its panes, which go on running: one of the queue, awake.'),
})
export const CONVERT_DRAWER_INPUT = object({ drawer: text('The id of the drawer.'), name: text('The name of the new desk. Without it, a default one.') })

export const THEME_INPUT = object({ theme: { type: 'string', enum: [...THEME_SETTINGS], description: 'The theme of the window; "auto" follows the system.' } })
export const TERMINAL_LOOK_INPUT = object({
  preset: { type: 'string', enum: TERMINAL_PRESETS.map(p => p.id), description: 'The colors.' },
  font: { type: 'string', enum: TERMINAL_FONTS.map(f => f.id), description: 'The font.' },
  fontWeight: { type: 'number', description: 'The weight of the text, kept within what the font has.' },
  fontSize: { type: 'number', minimum: FONT_SIZE_RANGE.min, maximum: FONT_SIZE_RANGE.max, description: 'In pixels.' },
  lineHeight: { type: 'number', minimum: LINE_HEIGHT_RANGE.min, maximum: LINE_HEIGHT_RANGE.max, description: 'Times the size of the font.' },
  ligatures: yes('Programming ligatures, for a font that has them.'),
  scrollback: { type: 'number', minimum: SCROLLBACK_RANGE.min, maximum: SCROLLBACK_RANGE.max, description: 'Lines each terminal keeps to scroll back.' },
})

export const PAUSE_INPUT = object({
  panes: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 }, description: 'The ids of the agents\' panes to pause.' },
  minutes: { type: 'number', minimum: 1, maximum: 60, description: 'How long each one has to reach a safe point before it is interrupted. Without it, 5.' },
  hibernate: yes('true hibernates each one once it stopped.'),
})
export const LINKS_INPUT = object({ confirm: yes('true makes this tether the program that opens tether:// links on this computer: the one that opens them today stops doing so. Without it, the person is asked on the screen.') })
export const SEARCH_INPUT = object({ text: text('What to look for: part of a title, of a label, of an address or file, or the start of an id.') })
export const PIN_INPUT = object({ folder: text('The absolute path of the folder of a project of the window.'), pinned: yes('true pins it, false unpins it. Without it, the other way round from now.') })
export const FOLDER_INPUT = object({ folder: text('The absolute path of the folder.') })

/** The confirmation of an act that ends the agents of the house. */
export const confirmInput = (lost: string): JsonSchema => object({ confirm: yes(`true does it with nobody asked. ${lost} Without it, the person is asked on the screen.`) })
