// The efforts' side of the feed (embed.ts): the summaries of the client, and the open decisions, read with `read` only for the
// efforts whose summary says they have some (at most MAX_DECIDING of them), again only when that summary changes. No timer.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { EFFORT_PREFIX, WORKBENCH_PREFIX } from '../manifest.ts'
import { isOpen, revOf, type Decision, type Summary } from '../rules.ts'
import type { EffortsClient } from './client.ts'
import type { EffortAct, EffortDecision, EffortEmbedSource, EffortOpenHow, WorkbenchPaneSpec } from './embed.ts'

/** The most efforts whose decisions are kept (the oldest changed beyond it wait for a change). */
export const MAX_DECIDING = 100

export interface EffortSourceDeps {
  client: EffortsClient
  open(effortId: string, how?: EffortOpenHow): void
  create(opener?: HTMLElement): Promise<void>
  workbench(): WorkbenchPaneSpec
}

/** What a summary says of its decisions: a change of it is when they are read again. */
const decisionSig = (s: Summary): string => `${s.openDecisions}|${s.question?.id ?? ''}|${s.updated}|${s.title}`

const failed = (e: unknown, words: string): EffortAct => ({ refusal: (e as Error)?.message || words })

export function createEffortSource(deps: EffortSourceDeps): EffortEmbedSource & IDisposable {
  const { client } = deps
  const listeners = new Set<() => void>()
  /** By effort id: the summary's signature read and its open decisions. */
  const read = new Map<string, { sig: string; decisions: Decision[] }>()
  const pending = new Set<string>()
  const notify = (): void => { for (const l of [...listeners]) l() }

  const refresh = (): void => {
    const deciding = client.list().filter(s => s.openDecisions > 0).sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, MAX_DECIDING)
    const want = new Set(deciding.map(s => s.id))
    let dropped = false
    for (const id of [...read.keys()]) if (!want.has(id)) { read.delete(id); dropped = true }
    for (const s of deciding) {
      const sig = decisionSig(s)
      if (read.get(s.id)?.sig === sig || pending.has(s.id)) continue
      pending.add(s.id)
      void client.request<{ decisions: Decision[] }>('read', { effort: s.id }).then(r => {
        read.set(s.id, { sig, decisions: r.decisions.filter(isOpen) })
      }, () => { /* the next change tries again */ }).finally(() => {
        pending.delete(s.id)
        // A change that came while reading: read again if the summary moved on.
        const now = client.get(s.id)
        if (now && now.openDecisions > 0 && decisionSig(now) !== sig) refresh()
        notify()
      })
    }
    if (dropped) notify()
  }

  const sub = client.onDidChange(() => { refresh(); notify() })

  return {
    loaded: () => client.loaded,
    list: () => client.list(),
    decisions(): EffortDecision[] {
      const out: EffortDecision[] = []
      for (const [id, r] of read) {
        const s = client.get(id)
        if (!s || s.openDecisions === 0) continue
        for (const d of r.decisions) {
          out.push({
            effortId: id, effortTitle: s.title, id: d.id, question: d.question, askedBy: d.askedBy, askedByName: d.askedByName || d.askedBy, askedAt: d.askedAt, rev: revOf(d),
            ...(d.options && d.options.length > 0 ? { options: [...d.options] } : {}),
          })
        }
      }
      return out
    },
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
    async answer(effortId, decisionId, a) {
      const text = a.answer?.trim()
      if (a.choice === undefined && !text) return { refusal: 'Escreva a resposta.' }
      try {
        await client.request('answer', { effort: effortId, decision: decisionId, ...(a.choice !== undefined ? { choice: a.choice } : { answer: text }), ...(a.rev !== undefined ? { rev: a.rev } : {}) })
        // The answered one leaves at once; the summary's event reads the rest again.
        const r = read.get(effortId)
        if (r) { r.decisions = r.decisions.filter(d => d.id !== decisionId); notify() }
        return { ok: true }
      } catch (e) {
        // Refused (the question was edited under the card, or the read is stale): read the decisions again, so the card is the new one.
        const r = read.get(effortId)
        if (r) { r.sig = ''; refresh() }
        return failed(e, 'A resposta não foi registrada.')
      }
    },
    async reopen(effortId) {
      try {
        await client.request('reopen', { effort: effortId })
        return { ok: true }
      } catch (e) { return failed(e, 'A frente não foi reaberta.') }
    },
    async accept(effortId) {
      try {
        await client.request('set', { effort: effortId, status: 'done' })
        return { ok: true }
      } catch (e) { return failed(e, 'A frente não foi aceita.') }
    },
    open: (effortId, how) => { deps.open(effortId, how) },
    peek: (effortId, over, large) => { deps.open(effortId, { alt: !large, ctrl: large === true, over }) },
    create: opener => deps.create(opener),
    workbench: () => deps.workbench(),
    belongs: paneId => paneId.startsWith(WORKBENCH_PREFIX) || paneId.startsWith(EFFORT_PREFIX),
    dispose: () => { sub.dispose(); listeners.clear(); read.clear() },
  }
}
