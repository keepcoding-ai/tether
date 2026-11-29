// The effort pane's top: "effort · #channel", the title (edited in place: Enter saves, Esc undoes), and the line of commands:
// the status selector, the owner (with "Trocar dono…"), "Abrir decisão…" and "Concluir" / "Reabrir". Each act is a request of the
// daemon as the person; the screen repaints from the `effort` event. A field the person is typing in is never overwritten.
import type { Summary } from '../rules.ts'
import { ownerBlock } from './card.ts'
import { el } from './dom.ts'
import { createSelect } from '../../../app/renderer/select-button.ts'
import { askArgs, closeVerb, ownerStateText, STATUS_CHOICES, titleChange, type EffortActs, type EffortRead } from './effort-rules.ts'
import { openForm, openPopover } from './effort-ui.ts'
import { glyph } from './glyphs.ts'
import type { AgentRef } from './host.ts'
import { ownerState, type OwnerState } from './workbench-rules.ts'

export interface HeaderDeps {
  acts: EffortActs
  agents(): readonly AgentRef[]
  agentState(slotId: string): { alive: boolean; busy: boolean } | undefined
}

export interface Header {
  element: HTMLElement
  update(r: EffortRead): void
  /** The words of what is left when the effort is concluded (undefined: nothing). */
  setReminder(text: string | undefined): void
}

export function createHeader(deps: HeaderDeps): Header {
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
    rows: STATUS_CHOICES.map(c => ({ value: c.value, label: c.text })),
  })
  const ownerBox = el('span', 'ef-ep-owner')
  const swap = el('button', 'ef-btn ef-ep-swap')
  swap.type = 'button'
  swap.append(glyph('user-switch'), document.createTextNode('Trocar dono…'))
  const swapWrap = el('span', 'ef-ep-wrap')
  swapWrap.append(swap)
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
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); if (cur) title.value = cur.effort.title; title.blur() }
  })
  title.addEventListener('blur', () => {
    if (!cur) return
    const c = titleChange(title.value, cur.effort.title)
    if (!c) return
    if ('revert' in c) { title.value = cur.effort.title; return }
    void deps.acts.act('set', { effort: cur.effort.id, title: c.save }).then(ok => { if (!ok && cur) title.value = cur.effort.title })
  })

  status.onChange = value => {
    if (!cur) return
    const was = cur.effort.status
    void deps.acts.act('set', { effort: cur.effort.id, status: value }).then(ok => { if (!ok) status.value = was })
  }

  close.addEventListener('click', () => {
    if (cur) void deps.acts.act(closeVerb(cur.effort.status), { effort: cur.effort.id })
  })

  swap.addEventListener('click', () => {
    if (!cur) return
    const effort = cur.effort.id
    const agents = deps.agents()
    openPopover(swap, agents.map(a => ({ key: a.id, text: a.name, node: el('span', '', a.name) })), key => {
      void deps.acts.act('owner', { effort, agent: key })
    }, { empty: 'Nenhum agente vivo.' })
  })

  ask.addEventListener('click', () => {
    if (!cur) return
    const effort = cur.effort.id
    void openForm(deps.acts.root, {
      title: 'Abrir decisão', submitText: 'Abrir decisão',
      fields: [
        { key: 'question', label: 'Pergunta', kind: 'text', placeholder: 'O que precisa ser decidido' },
        { key: 'options', label: 'Opções (opcional)', kind: 'area', placeholder: 'Uma por linha', hint: 'Sem opções, a resposta é um texto livre.' },
      ],
      async submit(v) {
        const args = askArgs(effort, v.question ?? '', v.options ?? '')
        if (!args) return 'Escreva a pergunta.'
        return (await deps.acts.act('ask', args)) ? undefined : 'Não foi possível abrir a decisão.'
      },
    }, ask)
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
      if (document.activeElement !== title) title.value = e.title
      if (document.activeElement !== status.element) status.value = e.status
      const st: OwnerState = ownerState(deps.agentState(e.owner), e.status)
      const ctx = { ownerState: () => st }
      const who = ownerBlock(e as unknown as Summary, ctx, false)
      const tag = el('span', 'ef-ep-tag', 'dono')
      const sg = el('span', `ef-sg ${st}`)
      sg.append(el('i'), document.createTextNode(ownerStateText(st)))
      who.append(tag, sg)
      ownerBox.replaceChildren(who)
      ownerBox.hidden = e.owner === ''
      close.replaceChildren(...(closeVerb(e.status) === 'close' ? [glyph('check'), document.createTextNode('Concluir')] : [document.createTextNode('Reabrir')]))
      close.dataset.verb = closeVerb(e.status)
    },
  }
}
