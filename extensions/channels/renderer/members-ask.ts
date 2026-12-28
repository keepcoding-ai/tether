// How the screens ask the daemon for a channel's `members`. The answer has the person too, in the shape of the others; these
// screens (the column, the boxes, the counts, the gestures) are of the agents alone, so she is left out here and nowhere else.
// The screen of the members will show her: it asks without `agents`.
export const agentMembers = <T extends { channel: string }>(args: T): T & { agents: true } => ({ ...args, agents: true })
