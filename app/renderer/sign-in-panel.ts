// The sign-in inside the chooser, in the list's place: the organization's address, then the code to check in the browser. It
// draws where the account stands (your-agents.ts) and keeps nothing of its own but the address being typed: closing it, or the
// chooser, leaves the sign-in going on in main, and the next one shows the same code. tether never asks for the password.
import type { YourAgents } from './your-agents.ts'

export interface SignInPanelHost {
  /** Back to the list. `signedIn`: the account just came in. */
  close(signedIn: boolean): void
}

let count = 0

export class SignInPanel {
  readonly element: HTMLElement
  private readonly account: YourAgents
  private readonly host: SignInPanelHost
  private readonly id = `ch-acct-${++count}`
  /** What is drawn: the same is not drawn again, so the field keeps its text and the keyboard its place. */
  private drawn = ''
  private error: string | undefined
  private sending = false
  /** This panel saw the sign-in going on: when it ends well, the panel goes. */
  private entering = false
  private input: HTMLInputElement | undefined
  private first: HTMLElement | undefined

  constructor(account: YourAgents, host: SignInPanelHost) {
    this.account = account
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'ch-acct'
    this.element.setAttribute('role', 'group')
    this.element.setAttribute('aria-label', 'Entrar na sua conta')
    this.draw()
  }

  focus(): void {
    this.first?.focus()
    if (this.first === this.input) this.input?.select()
  }

  /** The account changed. */
  update(): void {
    const s = this.account.state
    if (s?.state === 'in' && this.entering && !s.problem) { this.host.close(true); return }
    if (s && s.state !== 'entering' && this.entering) this.error = s.problem?.message
    this.draw()
  }

  private draw(): void {
    const s = this.account.state
    this.entering = s?.state === 'entering'
    const key = JSON.stringify(s?.state === 'entering' ? s : ['form', this.error, this.sending])
    if (key === this.drawn) return
    this.drawn = key
    const held = this.element.contains(document.activeElement)
    if (s?.state === 'entering') this.drawWaiting(s)
    else this.drawForm()
    if (held) this.focus()
  }

  private drawForm(): void {
    const typed = this.input?.value ?? this.account.lastAddress
    const label = part('label', 'ch-acct-l', 'Endereço da sua organização')
    label.htmlFor = `${this.id}-address`
    const input = document.createElement('input')
    input.type = 'text'; input.className = 'ch-acct-in'; input.id = label.htmlFor
    input.value = typed; input.placeholder = 'https://agentes.suaempresa.com'; input.spellcheck = false; input.autocomplete = 'off'
    input.readOnly = this.sending
    input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); void this.send() } })
    const say = part('p', 'ch-acct-say', 'Você confirma a entrada no navegador. O tether nunca pede nem vê a sua senha.')
    say.id = `${this.id}-say`
    input.setAttribute('aria-describedby', say.id)
    this.input = input
    this.first = input
    const nodes: HTMLElement[] = [label, input]
    if (this.error) {
      const e = part('p', 'ch-acct-err', this.error); e.id = `${this.id}-err`; e.setAttribute('role', 'alert')
      input.setAttribute('aria-describedby', `${e.id} ${say.id}`)
      nodes.push(e)
    }
    const go = this.button('btn primary', this.sending ? 'Entrando…' : 'Entrar', () => { void this.send() })
    go.disabled = this.sending
    this.element.replaceChildren(...nodes, say, acts(go, this.button('btn', 'Voltar', () => this.host.close(false))))
  }

  private drawWaiting(s: { address: string; code?: string; url?: string; browserOpened?: boolean }): void {
    this.input = undefined
    this.error = undefined
    const cancel = this.button('btn', 'Cancelar', () => { this.account.cancel(); this.host.close(false) })
    const where = part('p', 'ch-acct-say', s.address)
    if (!s.code) {
      this.first = cancel
      this.element.replaceChildren(where, wait('Falando com a sua organização…'), acts(cancel))
      return
    }
    const label = part('p', 'ch-acct-l', s.browserOpened ? 'Confira este código no navegador que abriu' : 'Abra o navegador e confira este código')
    label.id = `${this.id}-code`
    const code = part('output', 'ch-acct-code', s.code)
    code.setAttribute('aria-labelledby', label.id)
    const open = this.button(s.browserOpened ? 'btn' : 'btn primary', s.browserOpened ? 'Abrir o navegador de novo' : 'Abrir o navegador', () => this.account.openBrowser())
    this.first = open
    this.element.replaceChildren(where, label, code, wait('Esperando você confirmar…'), acts(open, cancel))
  }

  private async send(): Promise<void> {
    const address = this.input?.value.trim() ?? ''
    if (this.sending) return
    if (!address) { this.fail('Escreva o endereço da sua organização.'); return }
    this.error = undefined
    this.sending = true
    this.draw()
    const problem = await this.account.signIn(address)
    this.sending = false
    if (problem) this.error = problem.message
    this.draw()
  }

  private fail(message: string): void {
    this.error = message
    this.draw()
    this.focus()
  }

  private button(className: string, text: string, run: () => void): HTMLButtonElement {
    const b = part('button', className, text)
    b.type = 'button'
    b.addEventListener('click', run)
    return b
  }
}

export function part<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = className
  e.textContent = text
  return e
}

function wait(text: string): HTMLElement {
  const e = part('p', 'ch-acct-say', text)
  e.setAttribute('role', 'status')
  return e
}

export function acts(...buttons: HTMLElement[]): HTMLElement {
  const row = document.createElement('div')
  row.className = 'ch-acct-acts'
  row.append(...buttons)
  return row
}
