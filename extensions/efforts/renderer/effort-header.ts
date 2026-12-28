// The effort pane's top: "effort · #channel", the title (edited in place: Enter saves, Esc undoes), and the line of commands:
// the status selector, the owner (with "Trocar dono…"), "Abrir decisão…" and "Concluir" / "Reabrir". Each act is a request of the
// daemon as the person; the screen repaints from the `effort` event. A field the person is typing in is never overwritten.
import { offers } from '../../../app/renderer/afar-offer.ts'
import type { Summary } from '../rules.ts'
import { ownerBlock } from './card.ts'
import { el } from './dom.ts'
import { createSelect } from '../../../app/renderer/select-button.ts'
import { askArgs, closeVerb, DECISION_FIELDS, STATUS_ROWS, textTyped, titleChange, type EffortActs, type EffortRead } from './effort-rules.ts'
import { FormParts, openPopover, type FormValue } from './effort-ui.ts'
import { glyph } from './glyphs.ts'
import type { AgentRef } from './host.ts'
import { ownerState, type AgentFacts } from './workbench-rules.ts'
import { rowSeals, stateSealOf } from '../../../app/renderer/agent-identity.ts'

export interface HeaderDeps {
  acts: EffortActs
  agents(): readonly AgentRef[]
  agentState(slotId: string): AgentFacts | undefined
}

export interface Header {
  element: HTMLElement
  update(r: EffortRead): void
  /** The words of what is left when the effort is concluded (undefined: nothing). */
  setReminder(text: string | undefined): void
}

/** A title being written, and the one it was written over. */
interface TitleValue { text: string; base: string }

export function createHeader(deps: HeaderDeps): Header {
  const { work } = deps.acts
  const element = el('header', 'ef-ep-head')
  const crumb = el('div', 'ef-ep-crumb')
  const crumbRoom = el('span', 'ef-ep-room')
  crumb.append(glyph('flag'), el('span', '', 'effort'), crumbRoom)
  const title = el('input', 'ef-ep-title')
  title.type = 'text'
  title.maxLength = 200
  title.setAttribute('aria-label', 'Título da frente')
  const cmds = el('div', 'ef-ep-cmds')
  const status = createSelect({
    label: 'Estado', className: 'ef-sel ef-ep-status', value: '',
    rows: STATUS_ROWS,
  })
  const ownerBox = el('span', 'ef-ep-owner')
  const swap = el('button', 'ef-btn ef-ep-swap')
  swap.type = 'button'
  swap.append(glyph('user-switch'), document.createTextNode('Trocar dono…'))
  const swapWrap = el('span', 'ef-ep-wrap')
  if (offers('efforts.owner')) swapWrap.append(swap)
  const ask = el('button', 'ef-btn ef-ep-ask')
  ask.type = 'button'
  ask.append(glyph('question'), document.createTextNode('Abrir decisão…'))
  const close = el('button', 'ef-btn ef-ep-close')
  close.type = 'button'
  const right = el('div', 'ef-head-r')
  right.append(ask, close)
  cmds.append(status.element, ownerBox, swapWrap, right)
  // What the code leaves behind, beside the button that concludes (it never stops the click).
  const reminderLine = el('p', 'ef-ep-sobrou')
  reminderLine.hidden = true
  reminderLine.setAttribute('role', 'status')
  element.append(crumb, title, cmds, reminderLine)
  let reminderText: string | undefined

  let cur: EffortRead | undefined

  // ---- the title: Enter saves, Esc undoes, leaving saves.
  title.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); title.blur() }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); if (cur) showTitle(cur.effort.title); title.blur() }
  })
  /** The title the field started from, and what the last save under way sends: what is typed is told from both. */
  let base = ''
  let sending: { text: string } | undefined
  const typed = (): boolean => textTyped(title.value, base)
  const showTitle = (text: string): void => { base = text; title.value = text }
  title.addEventListener('blur', () => {
    if (!cur || work.blurOff) return
    const c = typed() ? titleChange(title.value, cur.effort.title) : undefined
    if (!c || 'revert' in c) { showTitle(cur.effort.title); return }
    if (title.value === sending?.text) return
    const mine = { text: title.value }
    sending = mine
    void work.saveField('title', 'título sendo salvo', async () => {
      const ok = await deps.acts.act('set', { effort: cur!.effort.id, title: c.save })
      if (sending === mine) sending = undefined
      // Refused: what was typed stays. Saved: what was typed after it is over it.
      if (ok && typed()) base = mine.text
    })
  })
  work.add({
    parts: () => {
      // An empty title saves nothing.
      const c = cur && typed() && title.value !== sending?.text ? titleChange(title.value, base) : undefined
      if (!c || 'revert' in c) return []
      return [{ field: 'title', label: 'título não salvo', text: title.value, value: { text: title.value, base } satisfies TitleValue }]
    },
    put: (part, byHand) => {
      if (part.field !== 'title' || !cur || typed() || sending) return false
      const v = part.value as TitleValue
      if (v.base !== cur.effort.title && !byHand) return false
      base = cur.effort.title
      title.value = v.text
      return true
    },
  })

  const change = (verb: string, args: Record<string, unknown>): Promise<boolean> => work.run('change', 'mudança em andamento', () => deps.acts.act(verb, args))
  status.onChange = value => {
    if (!cur) return
    const was = cur.effort.status
    void change('set', { effort: cur.effort.id, status: value }).then(ok => { if (!ok) status.value = was })
  }

  close.addEventListener('click', () => {
    if (cur) void change(closeVerb(cur.effort.status), { effort: cur.effort.id })
  })

  swap.addEventListener('click', () => {
    if (!cur) return
    const effort = cur.effort.id
    const agents = deps.agents()
    openPopover(swap, agents.map(a => ({ key: a.id, text: a.name, node: el('span', '', a.name) })), key => {
      void change('owner', { effort, agent: key })
    }, { empty: 'Nenhum agente vivo.' })
  })

  const forms = new FormParts<null>(deps.acts.root)
  const ASK = 'form:ask'
  const openAsk = (typed?: Record<string, string>): boolean => {
    if (!cur) return false
    const effort = cur.effort.id
    return forms.open(ASK, 'decisão não aberta', null, {
      title: 'Abrir decisão', submitText: 'Abrir decisão',
      fields: DECISION_FIELDS,
      submit(v) {
        const args = askArgs(effort, v.question ?? '', v.options ?? '')
        if (!args) return Promise.resolve('Escreva a pergunta.')
        return work.runForm('ask', 'decisão sendo aberta', async () => ((await deps.acts.act('ask', args)) ? undefined : 'Não foi possível abrir a decisão.'))
      },
    }, ask, typed)
  }
  ask.addEventListener('click', () => { openAsk() })
  work.add({
    parts: () => forms.parts(),
    put: part => part.field === ASK && openAsk((part.value as FormValue<null>).typed),
  })

  const paintReminder = (): void => {
    const show = reminderText !== undefined && cur !== undefined && closeVerb(cur.effort.status) === 'close'
    reminderLine.hidden = !show
    reminderLine.textContent = show ? reminderText! : ''
    close.title = show ? reminderText! : ''
  }

  return {
    element,
    setReminder(text) { reminderText = text; paintReminder() },
    update(r) {
      cur = r
      paintReminder()
      const e = r.effort
      crumbRoom.textContent = r.room ? ` #${r.room}` : ''
      crumbRoom.hidden = !r.room
      if (document.activeElement !== title && !typed()) showTitle(e.title)
      status.value = e.status
      const st = ownerState(deps.agentState(e.owner))
      const who = ownerBlock(e as unknown as Summary, { ownerState: () => st }, false)
      // Identity, the "dono" tag, then the state on the right.
      who.append(el('span', 'ef-ep-tag', 'dono'), rowSeals([stateSealOf(st)]))
      ownerBox.replaceChildren(who)
      ownerBox.hidden = e.owner === ''
      close.replaceChildren(...(closeVerb(e.status) === 'close' ? [glyph('check'), document.createTextNode('Concluir')] : [document.createTextNode('Reabrir')]))
      close.dataset.verb = closeVerb(e.status)
    },
  }
}
