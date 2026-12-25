// Runs an act that ends the agents of the house: the question, unless it is confirmed already, then the act. It answers as soon
// as it is decided and never waits for the act, which takes down what would carry the answer (the pipe to tetherd, the window).
import type { HouseActAnswer, HouseActAsk } from '../shared/house-act.ts'

/** What an agent's answer has to leave: window, main, the pipe, tetherd. */
export const ANSWER_LEAD_MS = 500

export interface HouseActSteps {
  /** Puts the question to the person: whether she said yes. Not called when it is confirmed. */
  ask(): Promise<boolean>
  act(): Promise<void>
}

export async function runHouseAct({ agent, confirmed }: HouseActAsk, steps: HouseActSteps, leadMs = ANSWER_LEAD_MS): Promise<HouseActAnswer> {
  if (confirmed !== true && !(await steps.ask())) return { started: false, why: 'cancelled' }
  if (agent === true) setTimeout(() => { void steps.act() }, leadMs)
  else void steps.act()
  return { started: true }
}
