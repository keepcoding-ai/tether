// A fake ownership store with the questions a verb asks about the caller, for the callers that own (an agent, an isolated being):
// they read what the fake says of the owners, nothing else. No being here reaches every desk.
interface Fake {
  effectiveOf(id: string): unknown
  ownedDesks?(): [string, { owner: string; ended?: unknown }][]
}

export function ownersOnly<T extends object>(fake: T): T {
  const store: T = Object.assign(fake, {
    commandsAll: () => false,
    asPerson: () => false,
    powerOf: () => undefined,
    unproven: () => store,
    effectiveFor: (_who: string, id: string) => (store as unknown as Fake).effectiveOf(id),
    commandsDesk: (who: string, deskId: string) => (store as unknown as Fake).ownedDesks?.().some(([id, o]) => id === deskId && o.owner === who && !o.ended) === true,
  })
  return store
}
