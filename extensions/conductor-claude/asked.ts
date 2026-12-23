// The questions of Claude Code's AskUserQuestion, as its hook reported them (src/report/claude-hook.mjs `Ask`), and the
// answer to them. The SCREEN says whether the form is open; the hook's file only brings the data and takes the answer, so
// with no file the screen's card stays as it is. Only `claude` panes: no other agent's hook waits.
// The plan of ExitPlanMode goes the same way (`plan` in the file in place of `questions`): the transcript's input of that tool
// may be empty or an older version, the hook's is the one asked about. Its only answer from here is a request for changes.
import { pidExists } from '../../src/core/liveness.ts'
import { slotAskAnswerPath, slotAskPath, slotsDir } from '../../src/core/paths.ts'
import { changesOption, isPlan } from './said.ts'
import { ConductError, type AskedAnswer, type AskedForm, type AskedQuestion, type ConductorContext, type Detected } from '../for-agents/conductor-api.ts'

/** `waitMs`: how long a reading waits for the file; `pendingMs`: how long after that it may still come; `takenMs`: how long the hook has to take an answer. */
export const ASK_TIMING = { waitMs: 800, pollMs: 100, takenMs: 5000, pendingMs: 30_000 }
export const ASK_TEXT_MAX = 2000
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The tabs of the form on the screen (`Ask  Color ✔   Size   Submit`, `Ask · Fruit`); undefined when the card is not that form. */
export function askTabs(seen: Detected | undefined): string[] | undefined {
  if (!seen || (seen.state !== 'question' && seen.state !== 'dialog') || !('card' in seen)) return undefined
  const first = (seen.card.text.split('\n').find((l) => l.trim() !== '') ?? '').trim()
  const one = /^Ask · (.+)$/.exec(first)
  if (one) return [one[1]!.trim()]
  if (!/^Ask\s{2,}.*\sSubmit$/.test(first)) return undefined
  return first.slice(3).split(/\s{2,}/).map((t) => t.replace(/[☐☒✔✓]/g, '').trim()).filter((t) => t !== '' && t !== 'Submit')
}

function questionOf(v: unknown): AskedQuestion | undefined {
  const q = (v && typeof v === 'object' ? v : {}) as { question?: unknown; header?: unknown; options?: unknown; multiSelect?: unknown }
  if (typeof q.question !== 'string' || !q.question || !Array.isArray(q.options)) return undefined
  const options: AskedQuestion['options'] = []
  for (const o of q.options as { label?: unknown; description?: unknown }[]) {
    if (typeof o?.label !== 'string') return undefined
    options.push({ label: o.label, ...(typeof o.description === 'string' ? { description: o.description } : {}) })
  }
  return { question: q.question, header: typeof q.header === 'string' ? q.header : '', options, multiSelect: q.multiSelect === true }
}

/** The files of this pane's live hooks, with their ids. */
async function liveFiles(ctx: ConductorContext): Promise<{ id: string; ts: string; questions?: unknown; plan?: unknown }[]> {
  const prefix = `${ctx.target.paneId}.ask.`
  const names = (await ctx.io.readdir(slotsDir(ctx.home))).map((e) => e.name).filter((n) => n.startsWith(prefix) && /^[a-z0-9]+\.json$/.test(n.slice(prefix.length)))
  const live: { id: string; ts: string; questions?: unknown; plan?: unknown }[] = []
  for (const name of names) {
    const id = name.slice(prefix.length, -'.json'.length)
    const raw = await ctx.io.tryReadText(slotAskPath(ctx.home, ctx.target.paneId, id))
    if (!raw) continue
    try {
      const f = JSON.parse(raw) as { pid?: unknown; ts?: unknown; questions?: unknown; plan?: unknown }
      if (typeof f.pid !== 'number' || !pidExists(f.pid)) continue
      live.push({ id, ts: String(f.ts ?? ''), questions: f.questions, plan: f.plan })
    } catch { /* not a file of the hook's */ }
  }
  return live
}

/** The form of this pane's hooks that the screen shows: only of a live hook; with several, the one with the screen's tabs. */
async function liveAsk(ctx: ConductorContext, tabs: readonly string[]): Promise<AskedForm | undefined> {
  const live = (await liveFiles(ctx)).flatMap((f) => {
    if (!Array.isArray(f.questions)) return []
    const questions = f.questions.map(questionOf)
    return questions.length === 0 || questions.includes(undefined) ? [] : [{ id: f.id, ts: f.ts, questions: questions as AskedQuestion[] }]
  })
  const matching = live.length === 1 ? live : live.filter((a) => a.questions.map((q) => q.header.trim()).join('\n') === tabs.join('\n'))
  const found = matching.sort((a, b) => b.ts.localeCompare(a.ts))[0]
  return found && { id: found.id, questions: found.questions }
}

const tryLiveAsk = async (ctx: ConductorContext, tabs: readonly string[]): Promise<AskedForm | undefined> => {
  try { return await liveAsk(ctx, tabs) } catch { return undefined }
}

export interface LivePlan { id: string; plan: string }

/** The newest plan of a live hook of this pane. */
async function livePlan(ctx: ConductorContext): Promise<LivePlan | undefined> {
  try {
    const plans = (await liveFiles(ctx)).flatMap((f) => (typeof f.plan === 'string' && f.plan ? [{ id: f.id, ts: f.ts, plan: f.plan }] : []))
    const found = plans.sort((a, b) => b.ts.localeCompare(a.ts))[0]
    return found && { id: found.id, plan: found.plan }
  } catch { return undefined }
}

/** The plan's card each pane already waited for, as `waited` below does for the forms. */
const waitedPlan = new Map<string, string>()

/** The plan the hook holds for the card read from the screen; undefined when it is not the plan's or no hook waits on it. */
export async function askedPlanOf(ctx: ConductorContext, seen: Detected | undefined): Promise<LivePlan | undefined> {
  const pane = ctx.target.paneId
  if (ctx.target.slot?.kind !== 'claude') return undefined
  if (!seen || !('card' in seen) || !isPlan(seen.card)) { waitedPlan.delete(pane); return undefined }
  let found = await livePlan(ctx)
  const key = seen.card.text
  if (found || waitedPlan.get(pane) === key) return found
  waitedPlan.set(pane, key)
  for (const end = Date.now() + ASK_TIMING.waitMs; !found && Date.now() < end;) {
    await sleep(ASK_TIMING.pollMs)
    found = await livePlan(ctx)
  }
  return found
}

/** The hook's `changes`: the one text of the request, within the caps. */
export function changesFor(answers: readonly AskedAnswer[]): string {
  const [one] = answers
  const text = (one?.text ?? '').replace(/\r\n?/g, '\n').trim()
  if (answers.length !== 1 || one!.choices.length !== 0 || !text || text.length > ASK_TEXT_MAX || CONTROLS.test(text)) {
    throw new ConductError('bad-request', 'o que mudar no plano: um texto de até 2000 caracteres, sem caracteres de controle')
  }
  return text
}

/** The form each pane already waited for, so that a form with no file delays one reading only. */
const waited = new Map<string, string>()

/** The questions to attach to the card read from the screen; undefined when it is not the form or no hook waits on it. */
export async function askedOf(ctx: ConductorContext, seen: Detected | undefined): Promise<AskedForm | undefined> {
  const pane = ctx.target.paneId
  if (ctx.target.slot?.kind !== 'claude') return undefined
  const tabs = askTabs(seen)
  if (!tabs) { waited.delete(pane); return undefined }
  let found = await tryLiveAsk(ctx, tabs)
  const key = tabs.join('\n')
  if (found || waited.get(pane) === key) return found
  waited.set(pane, key)
  for (const end = Date.now() + ASK_TIMING.waitMs; !found && Date.now() < end;) {
    await sleep(ASK_TIMING.pollMs)
    found = await tryLiveAsk(ctx, tabs)
  }
  return found
}

/** The form or plan each pane shows with no data, and since when. */
const unmet = new Map<string, { key: string; since: number }>()

/**
 * Whether the hook's data may still come for the card on the screen (`DetectedCard.pending`): a `claude` form or plan with none
 * (`found` false), and only within `pendingMs` of the pane first showing it, as a hook that never ran is not waited for forever.
 */
export function mayStillCome(ctx: ConductorContext, seen: Detected | undefined, found: boolean): boolean {
  const pane = ctx.target.paneId
  const tabs = askTabs(seen)
  const key = ctx.target.slot?.kind !== 'claude' ? undefined
    : tabs ? `ask\n${tabs.join('\n')}`
    : seen && 'card' in seen && isPlan(seen.card) ? `plan\n${seen.card.text.replace(/^(\s*)[❯›>](?=\s)/gm, '$1 ')}` : undefined
  if (key === undefined) { unmet.delete(pane); return false }
  let shown = unmet.get(pane)
  if (shown?.key !== key) unmet.set(pane, shown = { key, since: Date.now() })
  return !found && Date.now() - shown.since < ASK_TIMING.pendingMs
}

/** The hook's `answers`: each question's words to the label, the labels and text joined by ', ', or the text. */
export function answersFor(form: AskedForm, answers: readonly AskedAnswer[]): Record<string, string> {
  const bad = (why: string): ConductError => new ConductError('bad-request', why)
  if (answers.length !== form.questions.length) throw bad('uma resposta por pergunta')
  return Object.fromEntries(form.questions.map((q, i) => {
    const { choices, text } = answers[i]!
    const own = (text ?? '').trim()
    if (own.length > ASK_TEXT_MAX || CONTROLS.test(own)) throw bad(`pergunta ${i + 1}: texto longo demais ou com caracteres de controle`)
    if (new Set(choices).size !== choices.length || !choices.every((n) => Number.isInteger(n) && n >= 0 && n < q.options.length)) throw bad(`pergunta ${i + 1}: opção que não existe`)
    const parts = [...choices.map((n) => q.options[n]!.label), ...(own ? [own] : [])]
    if (parts.length === 0 || (!q.multiSelect && parts.length > 1)) throw bad(`pergunta ${i + 1}: ${q.multiSelect ? 'escolha ao menos uma opção ou escreva' : 'escolha uma opção ou escreva, só uma coisa'}`)
    return [q.question, parts.join(', ')]
  }))
}

/**
 * Hands the answers to the waiting hook and sees it take them (it removes both files). Not taken: the answer file is removed
 * and `unsent`. Nothing is typed in the terminal, and nothing of the answer is logged.
 */
export async function replyToAsk(ctx: ConductorContext, seen: Detected | undefined, askId: string, answers: readonly AskedAnswer[]): Promise<void> {
  const claude = ctx.target.slot?.kind === 'claude'
  const onPlan = seen !== undefined && 'card' in seen && isPlan(seen.card) && changesOption(seen.card) !== undefined
  const tabs = askTabs(seen)
  const form = claude && tabs ? await tryLiveAsk(ctx, tabs) : undefined
  const open = claude && onPlan ? await livePlan(ctx) : form
  if (!open || open.id !== askId) throw new ConductError('changed', 'esse pedido não está mais aberto; nada foi enviado')
  const body = form ? { answers: answersFor(form, answers) } : { changes: changesFor(answers) }
  const answer = slotAskAnswerPath(ctx.home, ctx.target.paneId, askId)
  const asked = slotAskPath(ctx.home, ctx.target.paneId, askId)
  await ctx.io.writeTextAtomic(answer, JSON.stringify(body))
  const end = Date.now() + ASK_TIMING.takenMs
  while (await ctx.io.exists(asked) && Date.now() < end) await sleep(ASK_TIMING.pollMs)
  // The hook removes the answer before the question: an answer still here was not taken.
  if (!(await ctx.io.exists(asked)) && !(await ctx.io.exists(answer))) return
  await ctx.io.rm(answer)
  throw new ConductError('unsent', 'o Claude não pegou a resposta; responda no terminal')
}
