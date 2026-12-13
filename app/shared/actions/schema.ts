// The menu-state document and the customization levels, as written in the menu manifesto. Pure: no DOM, no Electron.
// One addition to the manifesto: the surface '*' holds the marks of every surface, and a named surface overrides it list
// by list (see `stateFor`). That is why the three lists of a `MenuState` are optional in the written document.
import { z } from 'zod'

/** An action id ('tab.rename') or a group id ('group:Novo'). Stable; never the label. */
export const ActionId = z.string().min(1)

export const PinMode = z.enum(['none', 'secondary', 'primary', 'risk', 'accent'])
export const PinSide = z.enum(['left', 'right'])

/** One pinned action. Only what differs from the defaults needs to be written. */
export const Pin = z.object({
  id: ActionId,
  side: PinSide.default('right'), // in the action bar pins fall on the right; the left is deliberate
  menuSide: PinSide.default('left'), // in the menu's strip they fall on the left: its own value, so the bar's default does not decide it
  mode: PinMode.default('none'),
  text: z.boolean().default(false), // ignored when the action has no icon: it is always text
})

const unique = (ids: string[]) => new Set(ids).size === ids.length

/**
 * The marks of one surface (e.g. 'tab'). Array order is the display order. A list left out inherits the one of the
 * surface '*'; a list written, even empty, replaces it.
 */
export const MenuState = z.object({
  pins: z.array(Pin)
    .refine(p => unique(p.map(x => x.id)), 'an action is pinned at most once')
    .optional(),
  starred: z.array(ActionId).refine(unique, 'an action is starred at most once').optional(),
  hidden: z.array(ActionId).refine(unique, 'an action is hidden at most once').optional(),
  // Preset pins the person took off: they stay off even when the surface writes other pins (see `stateFor`).
  unpinned: z.array(ActionId).refine(unique, 'an action is unpinned at most once').optional(),
})

/** The surface whose marks every other surface inherits. */
export const ALL_SURFACES = '*'

export const MenuStateDoc = z.object({
  version: z.literal(1),
  menus: z.record(z.string(), MenuState).default({}), // key = surface id, or '*' for all of them
  // Surfaces already started from other surfaces' marks (seedMenuSurface): an emptied surface is dropped from `menus`, so this keeps the seed from running again.
  seeded: z.array(z.string()).optional(),
})

export const Customization = z.object({
  marks: z.object({
    hide: z.boolean().default(false),
    star: z.boolean().default(false),
    pin: z.boolean().default(false),
  }).default({}),
  pinStyle: z.boolean().default(false), // mode, text and side of a pin
  reorder: z.boolean().default(false), // drag to reorder / change side
  editor: z.boolean().default(false), // the ⚙ and "Ações rápidas…"
})

export const LEVELS = {
  fixo: {},
  marcar: { marks: { hide: true, star: true, pin: true } },
  ajustar: { marks: { hide: true, star: true, pin: true }, pinStyle: true, reorder: true },
  completo: { marks: { hide: true, star: true, pin: true }, pinStyle: true, reorder: true, editor: true },
} satisfies Record<string, z.input<typeof Customization>>

/** A level by name, or its keys one by one ("o app também pode ligar uma a uma"). */
export type LevelInput = keyof typeof LEVELS | z.input<typeof Customization>

/** The full set of keys of a level given by name or by its keys. */
export function customizationOf(level: LevelInput): Customization {
  return Customization.parse(typeof level === 'string' ? LEVELS[level] : level)
}

/**
 * The marks of a surface as its level lets them count: a list whose mark the level turns off reads as empty, whatever
 * the document holds (the written state never beats a stricter level; it is kept, and counts again if the level opens).
 */
export function withinLevel(state: ResolvedMenuState, c: Customization): ResolvedMenuState {
  return {
    pins: c.marks.pin ? state.pins : [],
    starred: c.marks.star ? state.starred : [],
    hidden: c.marks.hide ? state.hidden : [],
  }
}

export type ActionId = z.infer<typeof ActionId>
export type PinMode = z.infer<typeof PinMode>
export type PinSide = z.infer<typeof PinSide>
export type Pin = z.infer<typeof Pin>
export type PinInput = z.input<typeof Pin>
export type MenuState = z.infer<typeof MenuState>
export type MenuStateInput = z.input<typeof MenuState>
export type MenuStateDoc = z.infer<typeof MenuStateDoc>
export type MenuStateDocInput = z.input<typeof MenuStateDoc>
export type Customization = z.infer<typeof Customization>
export type CustomizationInput = z.input<typeof Customization>
export type Level = keyof typeof LEVELS

/** The marks of one surface after '*' and the surface were fused: the three lists always there, every pin complete. */
export interface ResolvedMenuState {
  pins: Pin[]
  starred: ActionId[]
  hidden: ActionId[]
}

/** A pin with its defaults filled in. */
export function fullPin(p: PinInput): Pin {
  return { id: p.id, side: p.side ?? 'right', menuSide: p.menuSide ?? 'left', mode: p.mode ?? 'none', text: p.text ?? false }
}

/**
 * The marks a surface shows: each list comes from the named surface when it writes one, from '*' otherwise, and is
 * empty when neither does. Unknown ids are kept: they are ignored later, where the action does not exist.
 * `preset`: the app's pins for the surface (preset.ts), the layer under the person's. Written pins come first, in their
 * order; then every preset pin whose id is neither written nor in `unpinned` is appended, in preset order. So a preset pin
 * added later still shows for anyone who never took that id off. `unpinned` resolves like the other lists.
 */
export function stateFor(doc: MenuStateDocInput, surface: string, preset?: readonly PinInput[]): ResolvedMenuState {
  const all = doc.menus?.[ALL_SURFACES]
  const own = surface === ALL_SURFACES ? undefined : doc.menus?.[surface]
  const written = own?.pins ?? all?.pins
  const off = new Set(own?.unpinned ?? all?.unpinned ?? [])
  const have = new Set((written ?? []).map(p => p.id))
  const fromPreset = (preset ?? []).filter(p => !have.has(p.id) && !off.has(p.id))
  return {
    pins: [...(written ?? []), ...fromPreset].map(fullPin),
    starred: [...(own?.starred ?? all?.starred ?? [])],
    hidden: [...(own?.hidden ?? all?.hidden ?? [])],
  }
}
