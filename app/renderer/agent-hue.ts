// The one helper every mark of the window asks for an agent's hue: the hue the person chose for the agent (SlotState.hue,
// "Cor…"), else the one derived from its slot id (agentHue, in app/shared/agent-color.ts). main.ts binds the source once (its slot states and, before the
// daemon answers, the hint the layout keeps); a test binds its own.
import { effectiveHue } from '../shared/agent-color.ts'

let chosenOf: (slotId: string) => unknown = () => undefined

/** Where the chosen hues come from (the slot's state, by slot id). */
export function bindChosenHue(source: (slotId: string) => unknown): void { chosenOf = source }

/** The hue the agent of `slotId` wears now. */
export function hueOf(slotId: string): number { return effectiveHue(slotId, chosenOf(slotId)) }
