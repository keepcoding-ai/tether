// Blocked steps for the tests, made by the daemon's own rules: a step is blocked only with its impediment, never by the outline.
import { applyItem } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import type { Stamp } from '../../extensions/issues/rules.ts'
import type { HoldArgs, ItemArgs, ItemsDoc } from '../../extensions/issues/schema.ts'

/** An impediment that needs nothing around it. */
export const HOLD: HoldArgs = { reason: 'falta a chave', plan: 'peço a chave e sigo', wait: { resource: 'internet' } }

/** The arguments that block one step. */
export const blocking = (id: string, reason = HOLD.reason): ItemArgs => ({ ids: [id], state: 'blocked', hold: { ...HOLD, reason } })

/** `applyOutline`, where a line marked `!` is added with no mark and then blocked, its `why` as the reason. */
export function planOf(doc: ItemsDoc, outline: string, stamp: Stamp): ItemsDoc {
  const lines = outline.split('\n').filter((l) => l.trim() !== '')
  const from = doc.plan.length
  let out = applyOutline(doc, { outline: lines.map((l) => l.replace(/^( *)! /, '$1. ')).join('\n') }, stamp).doc
  for (const [i, line] of lines.entries()) {
    if (!/^ *! /.test(line)) continue
    const item = out.plan[from + i]!
    out = applyItem(out, blocking(item.id, item.why), stamp).doc
  }
  return out
}
