// The sync extension's daemon side: the list of the extensions installed from outside that goes to her other machines, and what theirs
// say (outside-list.ts), and one `tether doctor` line. The line reads <home>/sync.json and <home>/sync-last.json and looks for
// git on PATH, all through the daemon's asynchronous disk facade (api.io; tetherd is under test/unit/arch.sync-ratchet.test.ts).
// The remote goes out masked (rules.ts doctorCheck).
import { delimiter, join } from 'node:path'
import type { DaemonIo, TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { ELSEWHERE_REQUEST } from '../../app/shared/extension-install.ts'
import { readExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { DoorError } from '../../src/daemon/door/port.ts'
import type { ErrorCode } from '../../src/daemon/protocol.ts'
import { manifests } from '../index.manifests.ts'
import { openOutsideLists } from './outside-list.ts'
import { ownOf } from './outside-rules.ts'
import { doctorCheck, type DoctorCheck } from './rules.ts'
import { travelsOn } from './travels.ts'

export { manifest } from './manifest.ts'

/** Is `git` an executable file on PATH (asynchronous: io.exists per candidate). */
export async function gitOnPath(io: Pick<DaemonIo, 'exists'>, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const names = platform === 'win32' ? ['git.exe', 'git.cmd', 'git.bat', 'git'] : ['git']
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir) continue
    for (const n of names) if (await io.exists(join(dir, n)).catch(() => false)) return true
  }
  return false
}

export async function syncCheck(o: { home: string; io: Pick<DaemonIo, 'tryReadText' | 'exists'>; env?: NodeJS.ProcessEnv; now?: number }): Promise<DoctorCheck> {
  const configText = await o.io.tryReadText(join(o.home, 'sync.json')).catch(() => undefined)
  // Without a link nothing else is read (git is not this line's business then).
  if (configText === undefined) return doctorCheck({ configText, lastText: undefined, gitFound: true, now: o.now ?? Date.now() })
  const [lastText, gitFound] = await Promise.all([
    o.io.tryReadText(join(o.home, 'sync-last.json')).catch(() => undefined),
    gitOnPath(o.io, o.env),
  ])
  return doctorCheck({ configText, lastText, gitFound, now: o.now ?? Date.now() })
}

/** The extensions from outside, between her machines: a list that goes, and lists that are only shown. */
function outside(api: TetherDaemon): IDisposable[] {
  const { synced, settings, requests, onStarted } = api as Partial<TetherDaemon>
  if (!synced || !settings || !requests || !onStarted) return [] // a tether without the synced folder
  const extensions = (): unknown => settings.get<unknown>('extensions')
  const lists = openOutsideLists({ home: api.home, io: api.io, synced, extensions, own: ownOf(manifests, api.brand.name), log: (m) => api.log(m) })
  /** What of the settings the list depends on. */
  const said = (): string => { const { enabled, disabled } = readExtensionsSettings(extensions()); return JSON.stringify([travelsOn(extensions()), enabled, disabled]) }
  let was = said()
  const changed = settings.onDidChange?.(() => {
    const is = said()
    if (is === was) return
    was = is
    void lists.look()
  })
  return [
    // The app's screen alone: a device from afar has nothing to install here.
    requests.handle(ELSEWHERE_REQUEST, async (_, ctx) => {
      if (ctx.client !== 'app') throw new DoorError('not-moderator' as ErrorCode, 'só o app pede a lista das extensões das outras máquinas')
      await lists.look()
      return lists.elsewhere()
    }),
    api.onStarted(() => { void lists.look() }),
    ...(changed ? [changed] : []),
  ]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [api.doctor.register(() => syncCheck({ home: api.home, io: api.io })), ...outside(api)]
}
