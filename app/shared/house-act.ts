// The acts of main that end the agents of the house ("Reiniciar o tetherd", "Reiniciar tudo", "Sair e encerrar tudo"): how the
// window asks for one and what main answers. The answer comes when it is decided, for the act itself cuts the way it travels.

export const HOUSE_ACTS = ['quit-all', 'restart-daemon', 'reload-all'] as const
export type HouseAct = typeof HOUSE_ACTS[number]
export const isHouseAct = (v: unknown): v is HouseAct => (HOUSE_ACTS as readonly unknown[]).includes(v)

export interface HouseActAsk {
  /** An agent ran it: the act waits a moment, so that its answer leaves first. */
  agent?: boolean
  /** The confirmation was given: nobody is asked. */
  confirmed?: boolean
}

export interface HouseActAnswer {
  started: boolean
  /** Why it did not start. */
  why?: string
}
