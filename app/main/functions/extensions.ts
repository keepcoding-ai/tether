// The extensions as functions: listing them and turning one on or off, by what the "Extensões" screen itself does
// (app/main/ext-host.ts switchNext and turnOnLive). What the screen asks the person about (one from outside, or one that makes
// one from outside run again) stays hers: the function refuses and says so.
import { plainName } from '../../shared/extension-install.ts'
import { resolveExtensions, type ExtensionStatus } from '../../shared/ext-state.ts'
import type { MainExtensionHost } from '../ext-host.ts'
import { FunctionError, type MainFunction } from './host.ts'
import { didYouMean } from './nearest.ts'

export interface ExtensionsFunctionsDeps {
  host(): Pick<MainExtensionHost, 'snapshot' | 'switchNext' | 'turnOnLive'>
  /** Resolves when nothing waits to be written: whether settings.json holds what is in force. */
  saved(): Promise<boolean>
  /** One was turned on with the app open: the window activates its own side of it. */
  turnedOn(id: string, ids: readonly string[]): void
}

const ASK_PERSON = 'only the person turns it on, in the "Extensões" screen, where the tether asks her first. Ask her to do it'

export function extensionsFunctions(deps: ExtensionsFunctionsDeps): MainFunction[] {
  /** The extensions, now and at the next start. */
  const look = () => {
    const s = deps.host().snapshot()
    const ctx = { fromSource: s.fromSource }
    const next = resolveExtensions(s.nextCatalog, s.choices, s.product, ctx)
    const now = resolveExtensions(s.catalog, s.activeChoices, s.product, ctx)
    const failed = new Map(s.failed.map(f => [f.id, f.error]))
    const offered = s.nextCatalog.filter(m => !(m.devOnly && !s.fromSource) && !(m.retired && next.get(m.id)?.choice !== true))
    return {
      ...s, next, offered,
      onNow: (id: string): boolean => now.get(id)?.state === 'on' && !failed.has(id),
      onNext: (id: string): boolean => next.get(id)?.state === 'on',
      failed,
    }
  }
  const blockOf = (st: ExtensionStatus | undefined): string | undefined => {
    if (st?.blockedBy) return `needs ${st.blockedBy.join(', ')}, which ${st.blockedBy.length > 1 ? 'are' : 'is'} off`
    if (st?.error) return st.error.kind === 'cycle' ? 'depends on itself' : st.error.kind === 'unknown' ? `needs ${st.error.ids.join(', ')}, not installed` : `needs ${st.error.ids.join(', ')}, which cannot run`
    return undefined
  }

  const turn = async (id: string, on: boolean): Promise<Record<string, unknown>> => {
    const before = look()
    if (!before.offered.some(m => m.id === id)) throw new FunctionError('unknown-extension', `there is no extension with that id.${didYouMean(id, before.offered.map(m => m.id))}`)
    const level = before.next.get(id)?.level
    if (level === 'builtin') throw new FunctionError('no-switch', `"${id}" is part of the tether: it is always on and has no switch.`)
    if (level === 'companion') throw new FunctionError('no-switch', `"${id}" has no switch of its own: it follows "${before.product.companions[id]}", so turn that one on or off.`)
    const outside = !before.ours.has(id)
    if (on && outside && !before.onNext(id)) throw new FunctionError('ask-person', `"${id}" was not made by the tether: ${ASK_PERSON}.`)

    const answer = async (extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
      if (!await deps.saved()) throw new FunctionError('not-saved', `the choice about "${id}" could not be confirmed in settings.json: it may be lost at the next start.`)
      const after = look()
      const changed = [...after.next.keys()].filter(x => x !== id && after.onNext(x) !== before.onNext(x) && after.onNext(x) === on)
      const blocked = blockOf(after.next.get(id))
      return { id, on, holds: after.onNow(id) === on ? 'now' : 'next-start', with: changed, ...(on && blocked ? { blocked } : {}), ...extra }
    }
    if (before.next.get(id)?.wanted === on && before.onNow(id) === on) return answer({ note: `it was ${on ? 'on' : 'off'} already` })

    if (on && !outside) {
      const live = await deps.host().turnOnLive(id)
      if (live.ok) { deps.turnedOn(id, live.ids); return answer() }
      if (live.why === 'old-tetherd' || live.why === 'failed') return answer({ note: 'the choice is written, but it could not be turned on with the tether open' })
      if (live.why === 'not-saved') throw new FunctionError('not-written', `"${id}" was not turned on: settings.json has errors, and the person has to fix it.`)
    }
    if (deps.host().switchNext(id, on).asks) throw new FunctionError('ask-person', `turning "${id}" on makes an extension that was not made by the tether run again: ${ASK_PERSON}.`)
    if (look().next.get(id)?.wanted !== on) throw new FunctionError('not-written', `"${id}" was not turned ${on ? 'on' : 'off'}: settings.json has errors, and the person has to fix it.`)
    return answer()
  }

  const input = { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', minLength: 1, description: 'The id, as extensions.list gives it.' } } }
  const output = {
    type: 'object',
    properties: {
      id: { type: 'string' }, on: { type: 'boolean' },
      holds: { type: 'string', enum: ['now', 'next-start'], description: 'next-start: it waits for the app to be started again.' },
      with: { type: 'array', items: { type: 'string' }, description: 'What else goes on, or off, with it.' },
      blocked: { type: 'string' }, note: { type: 'string' },
    },
  }
  return [
    {
      id: 'extensions.list', title: 'Listar extensões', scope: 'house',
      description: 'See the extensions of the tether: which are on now, which will be at the next start, and what keeps one from running.',
      input: { type: 'object', additionalProperties: false, properties: {} }, output: { type: 'object' },
      run: () => {
        const s = look()
        return {
          extensions: s.offered.map(m => {
            const st = s.next.get(m.id)
            const blocked = blockOf(st) ?? s.failed.get(m.id)
            return { id: m.id, name: plainName(m.displayName, m.id), level: st?.level ?? 'none', ...(s.ours.has(m.id) ? {} : { outside: true }), onNow: s.onNow(m.id), onNext: s.onNext(m.id), ...(blocked ? { blocked } : {}) }
          }),
        }
      },
    },
    {
      id: 'extensions.turn-on', title: 'Ligar uma extensão', scope: 'house',
      description: 'Turn an extension of the tether on, with what it needs. The answer says whether it holds now or at the next start.',
      houseEffect: 'Its code runs for the whole house: every agent and the person get what it adds, now or from the next start.',
      input, output, run: ({ id }) => turn(String(id), true),
    },
    {
      id: 'extensions.turn-off', title: 'Desligar uma extensão', scope: 'house',
      description: 'Turn an extension of the tether off; what depends on it stops too. It holds at the next start.',
      houseEffect: 'Everyone loses it from the next start: the person and every agent that uses it, or something that depends on it.',
      input, output, run: ({ id }) => turn(String(id), false),
    },
  ]
}
