// The steps of installing, updating, going back and taking out an extension from outside, as the "Extensões" screen runs them:
// pick a folder, see what main copied of it, confirm. Every way in ends in the same card, whose answer alone installs; a
// folder given beforehand (a link, an agent) only saves picking it. One at a time: a second one waits for nobody and is
// refused. Answers what the screen has to say, or nothing. No DOM here: the host asks and picks.
import type { DialogAnswer, DialogSpec } from '../shared/dialog.ts'
import type { ExtensionInstallApi, InspectResult, InstallOutcome } from '../shared/extension-install.ts'
import { installSituation, problemsSituation, removeSituation, sameText } from './extension-install-texts.ts'

export interface InstallFlowHost {
  api: ExtensionInstallApi
  pickFolder(initial?: string): Promise<string | null>
  ask(spec: DialogSpec): Promise<DialogAnswer>
  /** A folder is being copied and checked (it may take a while), or no longer. */
  checking(on: boolean): void
}

export interface FlowEnd { tone: 'info' | 'error'; text: string }

export class InstallFlow {
  private readonly host: InstallFlowHost
  private busy = false

  constructor(host: InstallFlowHost) { this.host = host }

  /** "Instalar de uma pasta…"; with `folder`, it goes straight to the card. An id already installed is updated. */
  install(folder?: string): Promise<FlowEnd | undefined> {
    return this.alone(async () => {
      const picked = folder ?? await this.host.pickFolder()
      return picked === null ? undefined : this.see({ folder: picked })
    })
  }

  /** From the folder it came from; when that is gone, from one she picks. */
  update(id: string): Promise<FlowEnd | undefined> { return this.alone(() => this.see({ id })) }

  revert(id: string): Promise<FlowEnd | undefined> { return this.alone(async () => this.end(await this.host.api.revert(id))) }

  remove(id: string, displayName: string): Promise<FlowEnd | undefined> {
    return this.alone(async () => {
      const asked = await this.host.api.askRemove(id)
      if (!asked.ok) return this.end(asked)
      return await this.saysYes(removeSituation(displayName), 'remove', asked.token) ? this.end(await this.host.api.remove(asked.token)) : undefined
    })
  }

  /**
   * Whether she answered `yes` to what main opened under `token`. Anything else cancels it, a dialog that could not be shown
   * included: main keeps the agents off this machine until it hears of it.
   */
  private async saysYes(spec: DialogSpec, yes: string, token: string): Promise<boolean> {
    let choice: string | undefined
    try { choice = (await this.host.ask(spec)).choice } finally { if (choice !== yes) await this.host.api.cancel(token) }
    return choice === yes
  }

  private async see(ask: { folder?: string; id?: string }): Promise<FlowEnd | undefined> {
    let seen = await this.inspect(ask)
    if (seen.kind === 'gone' && ask.id !== undefined) {
      const folder = await this.host.pickFolder()
      if (folder === null) return { tone: 'info', text: `A pasta de onde ela veio não existe mais (${seen.source}). Para atualizar, escolha outra.` }
      seen = await this.inspect({ id: ask.id, folder })
    }
    switch (seen.kind) {
      case 'card': return await this.saysYes(installSituation(seen.card), 'install', seen.token) ? this.end(await this.host.api.confirm(seen.token)) : undefined
      case 'problems': await this.host.ask(problemsSituation(seen)); return undefined
      case 'same': return { tone: 'info', text: sameText(seen) }
      case 'gone': return { tone: 'error', text: 'A pasta não existe mais.' }
      case 'error': return { tone: 'error', text: seen.message }
    }
  }

  private async inspect(ask: { folder?: string; id?: string }): Promise<InspectResult> {
    this.host.checking(true)
    try { return await this.host.api.inspect(ask) } finally { this.host.checking(false) }
  }

  private end(o: InstallOutcome): FlowEnd | undefined {
    if (!o.ok) return { tone: 'error', text: o.message }
    return o.note === undefined ? undefined : { tone: 'error', text: o.note }
  }

  private async alone(run: () => Promise<FlowEnd | undefined>): Promise<FlowEnd | undefined> {
    if (this.busy) return { tone: 'info', text: 'Termine antes o que está em andamento nesta tela.' }
    this.busy = true
    try { return await run() } catch (e) {
      return { tone: 'error', text: `Não deu certo: ${e instanceof Error ? e.message : String(e)}` }
    } finally { this.busy = false }
  }
}
