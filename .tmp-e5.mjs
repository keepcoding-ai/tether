import { readFileSync, writeFileSync } from 'node:fs'
const p = 'app/renderer/main.ts'
let s = readFileSync(p, 'utf8')
function rep(a, b) { a = a.replace(/\n/g, '\r\n'); b = b.replace(/\n/g, '\r\n'); if (s.split(a).length !== 2) throw new Error('anchor: ' + a.slice(0, 60)); s = s.replace(a, () => b) }
rep("      createDesk(side: 'before' | 'after', relativeTo?: string): string\n", "      createDesk(side: 'before' | 'after', relativeTo?: string): string\n      /** What an extension's `ui.create.slot` does: a pane of a profile born in a desk (not switched to). */\n      createSlotOn(spec: { deskId: string; kind: string; cwd: string; profileId?: string }): Promise<{ paneId: string } | { error: string }>\n")
rep("    createDesk: (side, relativeTo) => desks.create(side, relativeTo),\n", "    createDesk: (side, relativeTo) => desks.create(side, relativeTo),\n    createSlotOn: spec => createSlotOn(spec),\n")
writeFileSync(p, s)
