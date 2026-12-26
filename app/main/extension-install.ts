// Electron main's side of installing, updating, turning on, going back and taking out an extension from outside: the only door to it, and
// the "Extensões" screen the only one who knocks (no command, CLI verb, agent tool or link gets here; a link may only have the
// screen open its card). What is done on disk is src/core/extension-install.ts; everything takes effect at the next start.
//   extensions:outside-list     what is installed on disk now, against what this app started with
//   extensions:outside-inspect  copies a folder and answers the card of the copy with a token, or why it cannot be installed
//   extensions:outside-ask      opens the question that turns one on, swaps it with the version before it or takes it out (its folder
//                               to the trash, its settings and the place of its panes kept); answers a token, or why it cannot be asked.
//                               One of the product is turned on here only when it makes one from outside run again: its switch
//                               (extensions:set-enabled, ext-host.ts) writes nothing then, and says it has to be asked
//   extensions:outside-confirm  does what the card or the question of a token says; good for one use
//   extensions:outside-cancel   drops it
// The acts run one at a time, in the order they came. Nothing runs while nobody asks, but for the cleaning of a start.
// Only the person answers a card or a question, one of them at a time: it exists under a hold (decision-hold.ts)
// that keeps every agent off this machine from before it shows until it is answered, dropped or gone with its page. No hold,
// nothing is asked; a hold that fell meanwhile, nothing is done.
// No Electron import: main.ts passes ipcMain and the trash in.
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import type { DecisionGuard, DecisionHold } from './decision-hold.ts'
import { placeOf } from './kept-folder.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { alsoOnOf, cardOf, plainName, wokenOf, type AlsoOn, type CatalogChoices, type ExtensionCard, type InspectResult, type InstallOutcome, type OutsideList, type OutsideView, type Question, type QuestionResult } from '../shared/extension-install.ts'
import { chooseExtension, resolveExtensions } from '../shared/ext-state.ts'
import { isExternalId, isPlainObject, type InstalledEntry } from '../shared/installed-extensions.ts'
import { ExtensionFolder, InstallError, installMessage, type StagedExtension } from '../../src/core/extension-install.ts'
import type { InstalledExtensions } from '../../src/core/installed-extensions.ts'
import type { Executor } from '../../src/exec/executor.ts'

/** Over the catalog this app started with. */
export interface ChoicesNow extends CatalogChoices { catalog: readonly ExtensionManifest[] }

export interface ExtensionInstallDeps {
  home: string
  exec: Pick<Executor, 'run'>
  ipc: { handle(channel: string, fn: (event: unknown, ...args: never[]) => unknown): void }
  log(msg: string): void
  /** The ids of the product. */
  taken: Iterable<string>
  trash(path: string): Promise<void>
  /** Keeps the agents off this machine while a card or a question is on screen. */
  guard: DecisionGuard
  /** Turns it on, with what it needs, or off for the next start, over `nextCatalog`; answers whether it is as asked. */
  choose(id: string, on: boolean): boolean
  /** What `choose` starts from; reads, and changes nothing. */
  choices(): ChoicesNow
  /**
   * The next start runs another build of `id` (undefined: none). Its recorded fault goes; answers whether it was off for one.
   * (ExternalBoot.replaced)
   */
  replaced(id: string, digest: string | undefined): boolean
  now?(): number
}

const NO_HOLD = 'Não abri a confirmação: não consegui impedir que os agentes usem este computador enquanto você decide. Espere um pouco e tente de novo; se continuar, use "Reiniciar o tetherd…" no menu do app.'
const STALE = 'Nada foi feito: esta confirmação já foi usada ou perdeu a validade. Abra de novo.'
/** What she is asked under a hold. `what`: for the log; `nothing` and `again`: around why her yes did nothing. */
const ACTS: Readonly<Record<'install' | Question['act'], { what: string; nothing: string; again: string }>> = {
  install: { what: 'instalar', nothing: 'Nada foi instalado', again: 'Escolha a pasta de novo.' },
  'turn-on': { what: 'ligar', nothing: 'Nada foi ligado', again: 'Tente de novo.' },
  revert: { what: 'voltar à versão anterior', nothing: 'Nada foi trocado', again: 'Tente de novo.' },
  remove: { what: 'tirar', nothing: 'Nada foi tirado', again: 'Tente de novo.' },
}
const unanswered = (act: keyof typeof ACTS, why: string): InstallError => new InstallError(`${ACTS[act].nothing}: ${why} enquanto você decidia. ${ACTS[act].again}`)
const HOLD_LOST = 'a ligação com o tetherd caiu'
const CHOICES_CHANGED = 'o que está ligado ou desligado em "Extensões" mudou'
const NOT_WRITTEN = 'Nada foi ligado: o settings.json tem erros e não pôde ser gravado. Corrija-o e tente de novo.'
const GONE = 'Esta extensão não está mais instalada.'
const NO_SWITCH = 'Esta extensão faz parte do Tether e não se liga nem desliga sozinha.'

/** The one thing on the person's screen that waits for her answer: a card or a question. */
interface Shown {
  act: keyof typeof ACTS
  /** Answers it, once. */
  token: string
  /** Keeps the agents out until it is answered or dropped. */
  hold: DecisionHold
  /** She said yes. */
  run(): Promise<InstallOutcome>
  /** What waits for the answer goes, when it is not run. */
  drop?(): Promise<void>
}

const STILL_STOPPED = 'ela vai ficar parada, porque o settings.json tem erros e o que ela precisa não pôde ser ligado. Corrija-o e ligue aqui o que falta.'
const STILL_OFF = 'ela ficou desligada, porque o settings.json tem erros e não pôde ser gravado. Corrija-o e ligue a extensão aqui.'

const listFormat = new Intl.ListFormat('pt-BR', { type: 'conjunction' })
/** What it waits for, with nothing else turned on for it; `on`: its own switch is. */
const waits = (needs: readonly AlsoOn[], on: boolean): string => {
  const names = listFormat.format(needs.map(n => plainName(n.displayName, n.id)))
  return `ela fica ${on ? 'parada' : 'desligada'}: precisa de ${names}, que ${needs.length > 1 ? 'estão desligadas' : 'está desligada'}. Para usá-la, ligue aqui ${names}${on ? '' : ' e depois ela'}.`
}

export class ExtensionInstall {
  private readonly deps: ExtensionInstallDeps
  private readonly folder: ExtensionFolder
  private readonly taken: ReadonlySet<string>
  /** What this app started with: id → digest. */
  private readonly session = new Map<string, string>()
  /** What changed since: the manifest the next start will have of it, or nothing. */
  private readonly changed = new Map<string, ExtensionManifest | undefined>()
  private shown: Shown | undefined
  private last: Promise<unknown> = Promise.resolve()
  private begun = false
  /** What the connected tetherd started with; null once the cleaning it was waited for is done. */
  private builds: Readonly<Record<string, string>> | null | undefined

  constructor(deps: ExtensionInstallDeps) {
    this.deps = deps
    this.taken = new Set(deps.taken)
    this.folder = new ExtensionFolder({ home: deps.home, exec: deps.exec, taken: this.taken, trash: path => deps.trash(path), log: msg => { deps.log(msg) }, ...(deps.now ? { now: deps.now } : {}) })
    const on = (name: string, fn: (arg: unknown) => unknown): void => { deps.ipc.handle(`extensions:outside-${name}`, (_e, arg: unknown) => fn(arg)) }
    on('list', () => this.list())
    on('inspect', ask => this.inspect(ask))
    on('ask', ask => this.ask(ask))
    on('confirm', token => this.confirm(token))
    on('cancel', token => this.cancel(token))
  }

  /** This app's start: what it runs, and the copies an earlier one left waiting go. */
  begin(installed: InstalledExtensions): void {
    for (const x of installed.extensions) this.session.set(x.manifest.id, x.digest)
    this.begun = true
    void this.inOrder(() => this.folder.sweep()).catch((e: unknown) => { this.deps.log(`extensões de fora: as cópias à espera não foram limpas: ${installMessage(e)}`) })
    this.clean()
  }

  /**
   * The connected tetherd said which builds it started with: once in this app's life, the ones nobody needs any more go.
   * One that does not say (undefined) may be running any of them, so nothing goes.
   */
  tetherdUses(builds: Readonly<Record<string, string>> | undefined): void {
    if (this.builds !== null) this.builds = builds
    this.clean()
  }

  private clean(): void {
    const { builds } = this
    if (!this.begun || !builds) return
    this.builds = null
    if (!this.session.size) return
    const inUse = new Set([...this.session, ...Object.entries(builds)].map(([id, digest]) => `${id}/${digest}`))
    void this.inOrder(() => this.folder.clean(inUse)).catch((e: unknown) => { this.deps.log(`extensões de fora: as versões antigas não foram limpas: ${installMessage(e)}`) })
  }

  /** The catalog of the next start, as far as this app knows: `catalog` with what was installed, updated and taken out since. */
  nextCatalog(catalog: readonly ExtensionManifest[]): readonly ExtensionManifest[] {
    if (!this.changed.size) return catalog
    return [...catalog.filter(m => !this.changed.has(m.id)), ...[...this.changed.values()].filter(m => m !== undefined)]
  }

  /** What turning `manifest` on would turn on besides it, with it in its place in the next start's catalog. */
  private wouldTurnOn(manifest: ExtensionManifest): AlsoOn[] {
    const now = this.deps.choices()
    return alsoOnOf(manifest.id, { ...now, catalog: [...this.nextCatalog(now.catalog).filter(m => m.id !== manifest.id), manifest] })
  }

  /** Whether the person has it on, whatever it lacks to run. */
  private isWanted(id: string): boolean {
    const { catalog, choices, product, ...ctx } = this.deps.choices()
    return resolveExtensions(this.nextCatalog(catalog), choices, product, ctx).get(id)?.wanted ?? false
  }

  /** What installing it turns on besides it: nothing when it takes the place of one the person has off. */
  private alsoOn(manifest: ExtensionManifest, fresh: boolean): AlsoOn[] {
    return fresh || this.isWanted(manifest.id) || this.deps.choices().faults.includes(manifest.id) ? this.wouldTurnOn(manifest) : []
  }

  /** The page that could answer the card or the question reloaded, crashed or closed. One still being made goes as soon as it is. */
  pageGone(): void { void this.inOrder(() => this.dropShown()).catch((e: unknown) => { this.deps.log(`extensões de fora: o que esperava a resposta não foi desfeito: ${installMessage(e)}`) }) }

  /** Resolves when nothing is under way. */
  async settled(): Promise<void> { await this.last }

  // ---------- what the screen asks ----------

  private async list(): Promise<OutsideList> {
    const reg = await this.folder.registry()
    const own = reg.entries.filter(e => !this.taken.has(e.id))
    return {
      installed: await Promise.all(own.map(async (e): Promise<OutsideView> => {
        const manifest = this.changed.get(e.id)
        const ran = this.session.get(e.id)
        const place = await placeOf(e.source)
        const copy = place === 'gone' && e.link === undefined ? join(this.folder.base, e.id, e.digest) : undefined
        const onlyCopy = copy !== undefined && await this.folder.isFolder(copy) ? copy : undefined
        return {
          id: e.id, displayName: e.displayName, version: e.version, hosts: e.hosts, source: e.source,
          ...(manifest?.description ? { description: manifest.description } : {}), ...(manifest?.requires ? { requires: manifest.requires } : {}),
          ...(e.previous ? { previous: e.previous.version } : {}), ...(onlyCopy !== undefined ? { onlyCopy } : place !== 'here' ? { mayBeElsewhere: true as const } : {}),
          run: ran === undefined ? 'new' : ran === e.digest ? 'same' : 'changed',
        }
      })),
      removed: reg.removed.map(r => r.id),
      apart: [...reg.failed.map(f => f.id), ...reg.entries.filter(e => this.taken.has(e.id)).map(e => e.id)],
    }
  }

  private async inspect(ask: unknown): Promise<InspectResult> {
    const { folder, id } = isPlainObject(ask) ? ask : {}
    if ((folder !== undefined && (typeof folder !== 'string' || !isAbsolute(folder))) || (id !== undefined && !isExternalId(id)) || (folder === undefined && id === undefined)) {
      return { kind: 'error', message: 'Escolha uma pasta.' }
    }
    try { return await this.inOrder(() => this.look(folder, id)) } catch (e) { return { kind: 'error', message: installMessage(e) } }
  }

  private async look(folder: string | undefined, id: string | undefined): Promise<InspectResult> {
    await this.dropShown()
    let source = folder
    if (source === undefined) {
      const entry = (await this.folder.registry()).entries.find(e => e.id === id)
      if (!entry) throw new InstallError(GONE)
      source = entry.source
      if (!isAbsolute(source) || !(await this.folder.isFolder(source))) return { kind: 'gone', source }
    }
    source = resolve(source)
    const stage = await this.folder.stage(source, id)
    if ('problems' in stage) return { kind: 'problems', source, problems: stage.problems, ...(stage.name !== undefined ? { name: stage.name } : {}) }
    const { staged } = stage
    try {
      const current = (await this.folder.registry()).entries.find(e => e.id === staged.manifest.id)
      // The same build whose files changed or went is worth installing again.
      if (current?.digest === staged.digest && await this.folder.isIntact(current)) {
        await this.folder.discard(staged.token)
        return { kind: 'same', source, name: plainName(current.displayName, current.id), version: current.version }
      }
      const from = current && await this.builtFrom(current)
      const alsoOn = this.alsoOn(staged.manifest, !current)
      const card = cardOf(staged.manifest, source, from, alsoOn)
      this.shown = { act: 'install', token: staged.token, hold: await this.hold(), run: () => this.put(staged, current?.digest, alsoOn), drop: () => this.folder.discard(staged.token) }
      return { kind: 'card', token: staged.token, card }
    } catch (e) {
      await this.folder.discard(staged.token)
      throw e
    }
  }

  private async hold(): Promise<DecisionHold> {
    try {
      const hold = await this.deps.guard.hold()
      if (hold.live()) return hold
      hold.release()
      throw new Error('a conexão com o tetherd caiu')
    } catch (e) {
      this.deps.log(`extensões de fora: sem confirmação, o uso do computador não foi barrado: ${e instanceof Error ? e.message : String(e)}`)
      throw new InstallError(NO_HOLD)
    }
  }

  private async builtFrom(e: InstalledEntry): Promise<NonNullable<ExtensionCard['from']>> {
    const access = (await this.folder.manifestOf(e))?.access
    return { version: e.version, hosts: e.hosts, ...(access ? { access } : {}) }
  }

  /** Opens a question: what it says is what its yes does, or refuses to do. */
  private async ask(ask: unknown): Promise<QuestionResult> {
    const { act, id } = isPlainObject(ask) ? ask : {}
    if (!isExternalId(id) || (act !== 'turn-on' && act !== 'revert' && act !== 'remove')) return { ok: false, message: 'Extensão desconhecida.' }
    try {
      return await this.inOrder(async (): Promise<QuestionResult> => {
        await this.dropShown()
        const { question, run } = act === 'turn-on' ? this.turningOn(id) : act === 'revert' ? await this.goingBack(id) : { question: { act: 'remove' as const }, run: () => this.remove(id) }
        const token = randomUUID()
        this.shown = { act, token, hold: await this.hold(), run }
        return { ok: true, token, question }
      })
    } catch (e) { return { ok: false, message: installMessage(e) } }
  }

  /** She said yes to the card or question of `token`. */
  private async confirm(token: unknown): Promise<InstallOutcome> {
    let what = 'confirmar'
    try {
      return await this.inOrder(async () => {
        const shown = this.shown
        if (!shown || token !== shown.token) throw new InstallError(STALE)
        what = ACTS[shown.act].what
        if (!shown.hold.live()) { await this.dropShown(); throw unanswered(shown.act, HOLD_LOST) }
        this.shown = undefined
        try { return await shown.run() } finally { shown.hold.release() }
      })
    } catch (e) {
      if (!(e instanceof InstallError)) this.deps.log(`extensões de fora: ${what}: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
      return { ok: false, message: installMessage(e) }
    }
  }

  private async cancel(token: unknown): Promise<void> {
    await this.inOrder(async () => { if (this.shown && token === this.shown.token) await this.dropShown() })
  }

  /** Installs the copy of the card: `from`, the build it was compared with; `alsoOn`, what the card says it turns on. */
  private async put(staged: StagedExtension, from: string | undefined, alsoOn: readonly AlsoOn[]): Promise<InstallOutcome> {
    const { id, version } = staged.manifest
    try {
      if (JSON.stringify(this.alsoOn(staged.manifest, from === undefined)) !== JSON.stringify(alsoOn)) throw unanswered('install', CHOICES_CHANGED)
      await this.folder.install(staged, from)
    } catch (e) {
      await this.folder.discard(staged.token)
      throw e
    }
    this.deps.log(`extensão ${id}: ${from === undefined ? 'instalada' : 'atualizada'} (${version}, ${staged.digest}), de ${staged.source}`)
    return this.installed(staged.manifest, staged.digest, from === undefined, alsoOn, 'foi instalada')
  }

  /** As the next start has it, from outside or of the product: what goes on with it, and which ones from outside run again. */
  private turningOn(id: string): Pick<Shown, 'run'> & { question: Question } {
    const questionNow = (): Question => {
      const now = this.deps.choices()
      const next: ChoicesNow = { ...now, catalog: this.nextCatalog(now.catalog) }
      if (!next.catalog.some(m => m.id === id)) throw new InstallError(GONE)
      const { catalog, choices, product, ...ctx } = next
      // The same choices back: it takes none (a builtin, a companion, one that is only for the source).
      if (chooseExtension(catalog, choices, product, id, true, ctx) === choices) throw new InstallError(NO_SWITCH)
      return { act: 'turn-on', outside: !this.taken.has(id), alsoOn: alsoOnOf(id, next), wakes: wokenOf(id, next).filter(w => !this.taken.has(w.id)) }
    }
    const question = questionNow()
    return {
      question,
      run: async () => {
        if (JSON.stringify(questionNow()) !== JSON.stringify(question)) throw unanswered('turn-on', CHOICES_CHANGED)
        if (!this.deps.choose(id, true)) throw new InstallError(NOT_WRITTEN)
        return { ok: true }
      },
    }
  }

  private async goingBack(id: string): Promise<Pick<Shown, 'run'> & { question: Question }> {
    const { before, manifest } = await this.folder.previous(id)
    const turnsOn = this.deps.choices().faults.includes(id) && !this.wouldTurnOn(manifest).length
    return {
      question: { act: 'revert', version: manifest.version, turnsOn },
      run: async () => {
        const { entry } = await this.folder.revert(id, before.digest)
        this.deps.log(`extensão ${id}: voltou à versão ${entry.version} (${entry.digest})`)
        return this.installed(manifest, entry.digest, false, [], 'voltou à versão anterior')
      },
    }
  }

  private async remove(id: string): Promise<InstallOutcome> {
    await this.folder.remove(id)
    this.deps.log(`extensão ${id}: tirada; a pasta foi para a Lixeira`)
    if (this.taken.has(id)) return { ok: true } // the switch of that id is the product's
    // Off, so a window loaded again before the next start keeps the place of its panes instead of asking for files that went.
    this.deps.choose(id, false)
    this.changed.set(id, undefined)
    this.deps.replaced(id, undefined)
    return { ok: true }
  }

  /**
   * The next start has this build: a new one goes on, and so does one that only a fault had turned off; one that was on has
   * what it needs turned on. One the person has off stays so. Nothing goes on that is not in `told`, what she was shown.
   */
  private installed(manifest: ExtensionManifest, digest: string, fresh: boolean, told: readonly AlsoOn[], did: string): InstallOutcome {
    const { id } = manifest
    this.changed.set(id, manifest)
    const wanted = this.isWanted(id)
    const wasFault = this.deps.replaced(id, digest)
    if (!fresh && !wasFault && !wanted) return { ok: true }
    const note = (why: string): InstallOutcome => ({ ok: true, note: `${plainName(manifest.displayName, id)} ${did}, mas ${why}` })
    const needs = this.wouldTurnOn(manifest)
    if (needs.some(n => !told.some(t => t.id === n.id))) return note(waits(needs, wanted))
    if (wanted && !needs.length) return { ok: true }
    if (this.deps.choose(id, true) && !this.wouldTurnOn(manifest).length) return { ok: true }
    return note(wanted ? STILL_STOPPED : STILL_OFF)
  }

  // ---------- one at a time ----------

  private async dropShown(): Promise<void> {
    const shown = this.shown
    this.shown = undefined
    shown?.hold.release()
    await shown?.drop?.()
  }

  private inOrder<T>(run: () => Promise<T>): Promise<T> {
    const done = this.last.then(run)
    this.last = done.catch(() => {})
    return done
  }
}
