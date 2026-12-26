// The pad "Processos" on the management model of the mold (app/renderer/resource-pad.ts `manage`): what the row is to the
// management (in use, abandoned), its actions per state (pad-row-actions.ts), its mark (the state's dot, the warning of a
// problem) and its value (the memory). The row's text is the mold's own: the name above the detail (ports · lease · purpose,
// pad-records.ts detailOf). Every answer is read from the record's own facts (pad-records.ts factsOf), never from the process now:
// the mold tallies a group's abandoned by comparing a record with the one it replaces. Nothing here touches the DOM beyond the
// mark's dot.
import { icon } from '../../app/renderer/icons.ts'
import type { ResourceManage } from '../../app/renderer/resource-pad.ts'
import type { RowAction as BarAction } from '../../app/renderer/resource-pad-rules.ts'
import { el } from './card-parts.ts'
import { factsOf } from './pad-records.ts'
import { barActions, type BarId } from './pad-row-actions.ts'
import { isLive } from './proc-rules.ts'

export interface ProcManageHost {
  /** One of the row's own icons ("Ver saída", "Religar"). */
  act(name: string, id: BarId): void
  /** The "⋯": what did not fit in the bar, and the menu opened under the button. */
  more(name: string, opener: HTMLElement, more: readonly BarAction[]): void
}

export function processManage(host: ProcManageHost): ResourceManage {
  return {
    layout: 'standard',
    // In use: running and another agent declared it needs it (or uses it now): closing asks, cleaning never touches it.
    inUse: r => factsOf(r)?.inUse === true,
    // Abandoned: it ended or crashed. A lease that ran out is not: the process runs on, its owner called to investigate.
    abandoned: r => factsOf(r)?.abandoned === true,
    actions: r => { const f = factsOf(r); return f ? barActions(f) : [] },
    mark: {
      create: () => el('span', 'pr-mark'),
      bind(mark, r) {
        const f = factsOf(r)
        if (!f) return
        const warn = f.mark === 'warn' && !isLive(f)
        const want = `${f.mark}${warn ? '!' : ''}`
        if (mark.dataset.want === want) return
        mark.dataset.want = want
        mark.dataset.mark = f.mark
        mark.replaceChildren()
        if (warn) mark.append(icon('warning'))
      },
    },
    value: r => factsOf(r)?.memory ?? '',
    onAction: (r, id) => { host.act(r.id, id as BarId) },
    onMore: (r, opener, more) => { host.more(r.id, opener, more) },
  }
}
