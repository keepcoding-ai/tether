// The questions of Claude Code's AskUserQuestion, as its hook reported them (src/report/claude-hook.mjs `Ask`), and the
// answer to them. The SCREEN says whether the form is open; the hook's file only brings the data and takes the answer, so
// with no file the screen's card stays as it is. Only `claude` panes: no other agent's hook waits.
import { pidExists } from '../../src/core/liveness.ts'
import { slotAskAnswerPath, slotAskPath, slotsDir } from '../../src/core/paths.ts'
import { ConductError, type AskedAnswer, type AskedForm, type AskedQuestion, type ConductorContext, type Detected } from '../for-agents/conductor-api.ts'

/** `waitMs`: how long the file may lag behind the screen; `takenMs`: how long the hook has to take an answer. */
export const ASK_TIMING = { waitMs: 800, pollMs: 100, takenMs: 5000 }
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

/** The form of this pane's hooks that the screen shows: only of a live hook; with several, the one with the screen's tabs. */
async function liveAsk(ctx: ConductorContext, tabs: readonly string[]): Promise<AskedForm | undefined> {
  const prefix = `${ctx.target.paneId}.ask.`
  const names = (await ctx.io.readdir(slotsDir(ctx.home))).map((e) => e.name).filter((n) => n.startsWith(prefix) && /^[a-z0-9]+\.json$/.test(n.slice(prefix.length)))
  const live: (AskedForm & { ts: string })[] = []
  for (const name of names) {
    const id = name.slice(prefix.length, -'.json'.length)
    const raw = await ctx.io.tryReadText(slotAskPath(ctx.home, ctx.target.paneId, id))
    if (!raw) continue
    try {
      const f = JSON.parse(raw) as { pid?: unknown; ts?: unknown; questions?: unknown }
      if (typeof f.pid !== 'number' || !pidExists(f.pid) || !Array.isArray(f.questions)) continue
      const questions = f.questions.map(questionOf)
      if (questions.length === 0 || questions.includes(undefined)) continue
      live.push({ id, ts: String(f.ts ?? ''), questions: questions as AskedQuestion[] })
    } catch { /* not a form of the hook's */ }
  }
  const matching = live.length === 1 ? live : live.filter((a) => a.questions.map((q) => q.header.trim()).join('\n') === tabs.join('\n'))
  const found = matching.sort((a, b) => b.ts.localeCompare(a.ts))[0]
  return found && { id: found.id, questions: found.questions }
}

const tryLiveAsk = async (ctx: ConductorContext, tabs: readonly string[]): Promise<AskedForm | undefined> => {
  try { return await liveAsk(ctx, tabs) } catch { return undefined }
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
  const tabs = askTabs(seen)
  const form = tabs && ctx.target.slot?.kind === 'claude' ? await tryLiveAsk(ctx, tabs) : undefined
  if (!form || form.id !== askId) throw new ConductError('changed', 'essas perguntas não estão mais abertas; nada foi enviado')
  const answer = slotAskAnswerPath(ctx.home, ctx.target.paneId, askId)
  const asked = slotAskPath(ctx.home, ctx.target.paneId, askId)
  await ctx.io.writeTextAtomic(answer, JSON.stringify({ answers: answersFor(form, answers) }))
  const end = Date.now() + ASK_TIMING.takenMs
  while (await ctx.io.exists(asked) && Date.now() < end) await sleep(ASK_TIMING.pollMs)
  // The hook removes the answer before the question: an answer still here was not taken.
  if (!(await ctx.io.exists(asked)) && !(await ctx.io.exists(answer))) return
  await ctx.io.rm(answer)
  throw new ConductError('unsent', 'o Claude não pegou a resposta; responda no terminal')
}
