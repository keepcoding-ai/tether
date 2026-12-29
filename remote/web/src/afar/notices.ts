// "Avisos neste aparelho" for the app's own screen (`window.tether.afar.device`): the same half of Web Push the page of before
// uses (../push.ts), in the words the renderer asks. The state is the browser's and the house's; nothing is kept here.
import type { AfarDevice } from '../../../../app/shared/api.ts'
import type { Live } from '../live.ts'
import { createPush } from '../push.ts'
import type { PushPhase } from '../push-rules.ts'

const STATE: Record<Exclude<PushPhase, 'busy'>, 'on' | 'off' | 'blocked' | 'unsupported'> = {
  on: 'on', off: 'off', failed: 'off', blocked: 'blocked', install: 'unsupported', unavailable: 'unsupported',
}

export function deviceHere(leave: () => void): { device: AfarDevice; attach(live: Live): void; detach(): void } {
  const push = createPush()
  let up = false
  /** Whether the house said, once, if this device is subscribed. */
  let read = false
  let waiting: (() => void)[] = []
  push.onChange = () => { read = true; for (const go of waiting.splice(0)) go() }
  const device: AfarDevice = {
    async notices() {
      for (;;) {
        const { phase } = push.model(false)
        if (phase === 'install' || phase === 'unavailable' || phase === 'blocked') return STATE[phase]
        if (read && phase !== 'busy') return STATE[phase]
        await new Promise<void>((go) => { waiting.push(go) })
      }
    },
    async setNotices(on) {
      // Up to `turn` nothing is awaited: the browser asks its permission only inside the person's tap.
      const before = push.model(false)
      if (before.phase === 'install' || before.phase === 'unavailable' || before.phase === 'blocked') throw new Error(before.state)
      if (!up) throw new Error('Sem conexão com a sua casa. Tente de novo quando ela voltar.')
      await push.turn(on ? 'on' : 'off')
      const after = push.model(false)
      // The question closed with no answer leaves it off, and there is nothing to tell.
      if (after.phase === 'failed' || after.phase === 'blocked') throw new Error(after.state)
    },
    leave,
  }
  return { device, attach: (live) => { up = true; push.attach(live) }, detach: () => { up = false; push.detach() } }
}
