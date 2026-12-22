// The private-folder check without any synchronous disk or process call (the tetherd-side half of private-dir.ts): the pure
// SDDL rules, the memory of what was checked, and the asynchronous check that the launch path and the boot warm-up use. The
// `whoami` and `icacls` children are created by the executor's worker (ensurePrivateDir in src/exec/ops-os.ts), never by this loop.
// private-dir.ts keeps the synchronous twin for the CLI, the installer and Electron main.
import { mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { agentExecutor } from '../agents/agent-exec.ts'

/** Folders found right in this process (both the synchronous and the asynchronous check fill it). */
export const done = new Set<string>()
/** SDDL's short names for well-known accounts, as the SIDs `icacls /remove:g` takes. */
export const WELL_KNOWN: Record<string, string> = {
  WD: 'S-1-1-0', CO: 'S-1-3-0', OW: 'S-1-3-4', AN: 'S-1-5-7', AU: 'S-1-5-11', IU: 'S-1-5-4', NU: 'S-1-5-2', SY: 'S-1-5-18',
  LS: 'S-1-5-19', NS: 'S-1-5-20', BA: 'S-1-5-32-544', BU: 'S-1-5-32-545', BG: 'S-1-5-32-546', PU: 'S-1-5-32-547', AC: 'S-1-15-2-1',
}
/** The current user's SID, once known (shared with the synchronous twin). */
export const sidMemory: { sid: string | undefined } = { sid: undefined }

/** System tools by their full path (a `whoami` of Git or MSYS earlier on the PATH answers something else). */
export const system32 = (exe: string): string => join(process.env.SystemRoot ?? 'C:/Windows', 'System32', exe)

export interface DaclCheck { protected: boolean; others: string[] }

interface Ace { type: string; who: string }

/** Access control entries that take access away; every other kind of a DACL may grant it. */
const DENY_ACES = new Set(['D', 'OD', 'XD'])
/** Who holds access when the DACL is absent or cannot be understood: everyone. */
const EVERYONE = 'WD'

/**
 * The flags and the entries of an SDDL DACL (`D:PAI(...)(...)`); undefined when it is not a plain list of entries: an absent (NULL)
 * DACL, which Windows writes `D:NO_ACCESS_CONTROL` and which grants everyone everything, a volume without ACLs, a cut text. A
 * conditional entry carries an expression with parentheses and quoted text of its own: `(XA;;FA;;;WD;((a == 1) && (b == ")")))`. Pure.
 */
function parseDacl(sddl: string): { flags: string; aces: Ace[] } | undefined {
  const flags = /^D:((?:P|AR|AI)*)(?=\(|S:|\s*$)/.exec(sddl)?.[1]
  if (flags === undefined) return undefined
  const aces: Ace[] = []
  let i = 2 + flags.length
  while (sddl[i] === '(') {
    const start = i + 1
    let depth = 0
    let quoted = false
    for (; i < sddl.length; i++) {
      const c = sddl[i]
      if (c === '"') quoted = !quoted
      else if (!quoted && c === '(') depth++
      else if (!quoted && c === ')' && --depth === 0) break
    }
    if (i >= sddl.length) return undefined
    const parts = sddl.slice(start, i).split(';')
    if (parts.length < 6) return undefined
    aces.push({ type: parts[0]!, who: parts[5]! })
    i++
  }
  return /^(S:|\s*$)/.test(sddl.slice(i)) ? { flags, aces } : undefined
}

/**
 * Whether the DACL is protected and which SIDs other than `owner` it allows anything to. Every entry that is not a deny counts as
 * an allow, a conditional one (XA) included: who meets its condition is not known here. An absent DACL, or one that cannot be
 * understood, is open to everyone. Pure.
 */
export function checkDacl(sddl: string, owner: string): DaclCheck {
  const dacl = parseDacl(sddl)
  if (!dacl) return { protected: false, others: [EVERYONE] }
  const others = new Set(dacl.aces.filter((a) => !DENY_ACES.has(a.type) && a.who !== owner).map((a) => a.who))
  return { protected: dacl.flags.includes('P'), others: [...others] }
}

/** Besides the user, who may hold access to a pipe's key file: SYSTEM and Administrators (the custom of a private folder). */
const KEY_FILE_TRUSTED = new Set(['SY', 'S-1-5-18', 'BA', 'S-1-5-32-544'])

/**
 * What is wrong with a key file's DACL read back after it was restricted, or undefined when it is private: protected (nothing
 * inherited from an open folder), an allow entry for `owner` (the user's SID, required), and every other allow entry SYSTEM's
 * or Administrators'. Any group (Everyone, Authenticated Users, Users) or other account refuses. Pure.
 */
export function keyDaclProblem(sddl: string, owner: string): string | undefined {
  if (!/^S-1-\d+(-\d+)+$/.test(owner)) return 'sem o SID do usuário não dá para conferir a ACL do arquivo'
  const c = checkDacl(sddl, owner)
  if (!c.protected) return 'a ACL do arquivo ainda herda da pasta'
  const others = c.others.filter((who) => !KEY_FILE_TRUSTED.has(who))
  if (others.length > 0) return `o arquivo ainda concede acesso a ${others.join(', ')}`
  if (!hasAllowFor(sddl, owner)) return 'a ACL do arquivo não concede nada ao usuário (o nome resolveu para outra conta?)'
  return undefined
}

/** Whether the DACL has an unconditional allow entry for `sid`. Pure. */
function hasAllowFor(sddl: string, sid: string): boolean {
  return parseDacl(sddl)?.aces.some((a) => (a.type === 'A' || a.type === 'OA') && a.who === sid) ?? false
}

// ---- warm-up: the same check, without blocking the loop ----
// The first ensurePrivateDir of a folder costs a `whoami` and several `icacls` (hundreds of ms on Windows) inside the launch of
// an agent. warmPrivateDirs does that work on the executor at boot and fills the same `done` set, so a launch finds the
// folder checked. A launch that comes before the warm-up ends keeps the synchronous path of private-dir.ts.

/** ensurePrivateDir on the executor: same checks and repairs, same `done` memory (the worker keeps its own too). Throws like it. */
export async function ensurePrivateDirAsync(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  if (done.has(dir)) return
  await agentExecutor().run('ensurePrivateDir', [dir])
  done.add(dir)
}

/** Checks the folders one after another at boot; a failure is reported to `log` and left for the launch's own check to raise. */
export async function warmPrivateDirs(dirs: readonly string[], log: (msg: string) => void = () => {}): Promise<void> {
  for (const dir of dirs) {
    try { await ensurePrivateDirAsync(dir) } catch (e) { log(`aquecimento de ${basename(dir)}: ${(e as Error).message}`) }
  }
}

/** Test seam: forgets what was checked. */
export function resetPrivateDirMemory(): void { done.clear(); sidMemory.sid = undefined }

