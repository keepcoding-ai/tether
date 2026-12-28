// How the screens ask the daemon for a channel's `members`. The answer has the person too, in the shape of the others; these
// answers feed the boxes and the gestures, which are of the agents alone, so she is left out here and nowhere else. The column draws
// her row by itself and the counts add her (view-model.ts `membersTotal`): she is in every channel's list, spoken in it or not.
export const agentMembers = <T extends { channel: string }>(args: T): T & { agents: true } => ({ ...args, agents: true })
