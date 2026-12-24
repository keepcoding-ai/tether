// Working with Claude Code in the hands of one of the person's agents, inside the chooser in the list's place: the license for
// this session, asked every time and kept nowhere, or what is missing when Claude Code is not on this machine. The agent's name
// comes from outside: text only.
import { acts, part } from './sign-in-panel.ts'

export interface WorkPanelHost {
  /** The person said yes: open the pane. */
  allow(): void
  /** Back to the list, with nothing opened. */
  close(): void
  /** The page that says how to install Claude Code. */
  install(): void
}

let count = 0

export class WorkPanel {
  readonly element: HTMLElement
  private readonly first: HTMLElement

  /** `here`: Claude Code is on this machine. */
  constructor(agent: string, here: boolean, host: WorkPanelHost) {
    const id = `ch-work-${++count}`
    const title = part('p', 'ch-acct-l', here ? `${agent} quer usar o Claude Code nesta sessão.` : 'O Claude Code não está nesta máquina')
    title.id = `${id}-title`
    const say = part('p', 'ch-acct-say', here
      ? `${agent} vai comandar as suas guias do tether sem perguntar a cada vez. Para mexer em arquivos e rodar comandos, o Claude Code ainda pede licença.`
      : `Você ainda pode conversar com ${agent}`)
    say.id = `${id}-say`
    const main = here ? press('btn primary', 'Permitir nesta sessão', () => host.allow()) : press('btn primary', 'Como instalar', () => host.install())
    const back = press('btn', here ? 'Não permitir' : 'Voltar', () => host.close())
    this.first = main
    this.element = document.createElement('div')
    this.element.className = 'ch-acct'
    this.element.setAttribute('role', 'group')
    this.element.setAttribute('aria-labelledby', title.id)
    this.element.setAttribute('aria-describedby', say.id)
    this.element.append(title, say, acts(main, back))
    // The Enter still held from choosing the row says nothing here.
    this.element.addEventListener('keydown', ev => { if (ev.repeat && (ev.key === 'Enter' || ev.key === ' ')) ev.preventDefault() })
  }

  focus(): void { this.first.focus() }
}

/** A button that takes a press of its own: the second click of a double click on the row, landing here, is not an answer. */
function press(className: string, text: string, run: () => void): HTMLButtonElement {
  const b = part('button', className, text)
  b.type = 'button'
  b.addEventListener('click', ev => { if (ev.detail > 1) return; run() })
  return b
}
