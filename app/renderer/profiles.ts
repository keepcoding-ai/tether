// Launch profiles in the UI: the grouped list of the manager (selects the profile being edited; the chooser of
// "Novo painel" / the empty pane has its own list, app/renderer/chooser.ts) and the manager itself
// (app/renderer/index.html #dlg-profiles): list on the left, one form on the right (name, agent, shell executable,
// args with a chips preview, env rows, default folder, default flag). Validation is the daemon's
// (src/core/profile.ts): every error it returns in Portuguese lands next to the field it is about; warnings do not block a save.
import { showToast } from './toast.ts'
import { createSelect, type SelectButton } from './select-button.ts'
import { agentTable, agentUi, ownAgentUi } from './agent-ui.ts'
import type { Profile, ProfileInput, SlotState } from '../../src/daemon/protocol.ts'
import type { ProfileAgent } from '../../src/core/profile.ts'
import type { AgentConductor } from '../../src/agents/derived-data.ts'
import type { DerivedAgent, DerivedAgentDeleted, DerivedAgentInput, DerivedAgentSaved, OriginalAgentEdit, OriginalAgentSaved, ProfileDeleted, ProfileSaved } from '../shared/api.ts'
import { DERIVABLE_BASES, FIXED_COMMAND_AGENTS } from '../../src/agents/derived-data.ts'
import { ConductorField, NO_CONDUCTOR, type ConductorAccount } from './derived-conductor.ts'
import { agentsInOrder, commandName, DERIVED_COLORS, DERIVED_ICON_GRID, derivedAgent, derivedIcon, fieldOfAgentError, originalEdit, type AgentField } from './derived-agents.ts'
import { formatArgs, parseArgs } from './args.ts'
import { askDialog } from './dialog.ts'
import { icon, KIND_ICON, type IconName } from './icons.ts'
import { profileOptions } from './profile-options.ts'
import { isRetiredMotor } from '../../src/core/motor-shown.ts'
import { isUnsafe, isUnsafeArg } from '../../src/core/unsafe.ts'
import { UNSAFE_LABEL, UNSAFE_TOOLTIP } from './panel.ts'
import { deleteDerivedAgentSituation, deleteProfileSituation } from './situations.ts'

/** The agents in the profile manager's order: the native agents, then the derived ones (alphabetical, each a top-level section), then the shell. */
export const agentOrder = (): ProfileAgent[] => [...agentsInOrder(), 'shell']

/** The agents a new profile may start from: one no longer offered is there only in a profile that already has it. */
const newProfileAgents = (): ProfileAgent[] => agentOrder().filter(a => !isRetiredMotor(a))

const isDerivable = (agent: string): boolean => (DERIVABLE_BASES as readonly string[]).includes(agent)
export const AGENT_LABEL: Record<ProfileAgent, string> = agentTable('Shell', ui => ui.label, n => n)

/** What the list shows for a profile's command line: shell profiles show the executable's args too. */
export function displayArgs(p: Profile): string[] {
  return p.agent === 'shell' && p.shell ? [...p.shell.args, ...p.args] : p.args
}

export function profileIsUnsafe(p: Profile): boolean {
  return isUnsafe(p.args)
}

export function defaultOf(profiles: Profile[], agent: ProfileAgent): Profile | undefined {
  return profiles.find(p => p.agent === agent && p.default) ?? profiles.find(p => p.agent === agent)
}

interface GroupOptions {
  /** `radio`: a form group named `profile`; `select`: buttons, the selected one pressed (manager). */
  mode: 'radio' | 'select'
  selectedId?: string
  onPick(id: string): void
  /** The manager: "+ Derivar agente" on the title of an agent that can be derived from. */
  onDerive?(base: string): void
  /** The manager: the title of an agent opens its fields (a derived agent's group shows even without profiles). */
  onEditAgent?(id: string): void
  /** The derived agent being edited (its title is marked). */
  selectedAgent?: string
}

/**
 * The title of an agent's group: icon and name; a derived agent's says what it comes from, an edited original says so, a base
 * offers to derive. In the manager every agent's title opens its fields.
 */
function groupTitle(agent: string, opts: GroupOptions): HTMLElement {
  const d = derivedAgent(agent)
  const h = document.createElement('h4')
  if ((d || ownAgentUi(agent)) && opts.onEditAgent) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'group-agent'
    b.title = `Editar o agente ${AGENT_LABEL[agent]}`
    if (opts.selectedAgent === agent) b.classList.add('selected')
    b.addEventListener('click', () => opts.onEditAgent!(agent))
    b.append(icon(KIND_ICON[agent] ?? 'terminal-window'), document.createTextNode(AGENT_LABEL[agent]!))
    h.append(b)
  } else {
    h.append(icon(KIND_ICON[agent] ?? 'terminal-window'), document.createTextNode(AGENT_LABEL[agent]!))
  }
  if (d) {
    const badge = document.createElement('span'); badge.className = 'g-derived'; badge.textContent = `derivado de ${AGENT_LABEL[d.base] ?? d.base}`
    h.append(badge)
    return h
  }
  const edit = originalEdit(agent)
  if (edit) {
    const badge = document.createElement('span'); badge.className = 'g-derived'; badge.textContent = 'editado'
    badge.title = `Você mudou ${[edit.name && 'o nome', edit.icon && 'o ícone', edit.command && 'o comando', edit.configDir && 'a pasta de config'].filter(Boolean).join(', ')} de ${ownAgentUi(agent)?.label ?? agent}`
    h.append(badge)
  }
  if (opts.onDerive && isDerivable(agent)) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'g-derive'
    b.title = `Criar um agente que herda tudo de ${AGENT_LABEL[agent]} e roda outro comando`
    b.append(icon('plus'), document.createTextNode('Derivar agente'))
    b.addEventListener('click', () => opts.onDerive!(agent))
    h.append(b)
  }
  return h
}

/** The profiles grouped by agent, each with its name, args (small, muted), default and unsafe marks. */
export function renderProfileGroups(host: HTMLElement, profiles: Profile[], opts: GroupOptions): void {
  host.replaceChildren()
  // Only the shown agents' groups (agent-ui.ts motorShown): a profile of an agent whose extension is off stays in the file, not here.
  const agents = agentOrder()
  for (const agent of agents) {
    const items = profiles.filter(p => p.agent === agent)
    const derived = derivedAgent(agent)
    if (items.length === 0 && !(derived && opts.onEditAgent)) continue
    const group = document.createElement('div')
    group.className = 'profile-group'
    group.dataset.agent = agent
    group.append(groupTitle(agent, opts))
    for (const p of items) {
      const row = opts.mode === 'radio' ? document.createElement('label') : document.createElement('button')
      row.className = 'profile-option'
      row.dataset.id = p.id
      row.dataset.agent = p.agent
      if (row instanceof HTMLButtonElement) {
        row.type = 'button'
        row.setAttribute('aria-pressed', String(p.id === opts.selectedId))
        if (p.id === opts.selectedId) row.classList.add('selected')
        row.addEventListener('click', () => opts.onPick(p.id))
      } else {
        const input = document.createElement('input')
        input.type = 'radio'; input.name = 'profile'; input.value = p.id
        input.checked = p.id === opts.selectedId
        input.addEventListener('change', () => { if (input.checked) opts.onPick(p.id) })
        row.append(input)
      }
      const ic = document.createElement('span'); ic.className = 'p-icon'; ic.append(icon(KIND_ICON[agent] ?? 'terminal-window'))
      const text = document.createElement('span'); text.className = 'p-text'
      const name = document.createElement('span'); name.className = 'p-name'; name.textContent = p.name
      if (p.default) { const d = document.createElement('span'); d.className = 'p-default'; d.textContent = 'padrão'; d.title = `Pré-selecionado para ${AGENT_LABEL[agent]} em Novo painel`; name.append(d) }
      text.append(name)
      const args = displayArgs(p)
      const a = document.createElement('span'); a.className = 'p-args'
      a.textContent = args.length ? formatArgs(args) : (p.agent === 'shell' && !p.shell ? 'shell padrão' : 'sem argumentos')
      if (args.length === 0) a.classList.add('none')
      if (args.length) a.title = formatArgs(args)
      text.append(a)
      row.append(ic, text)
      if (profileIsUnsafe(p)) {
        const u = document.createElement('span'); u.className = 'p-unsafe'; u.title = UNSAFE_TOOLTIP
        u.append(icon('shield-warning'), document.createTextNode(UNSAFE_LABEL))
        row.append(u)
      }
      group.append(row)
    }
    host.append(group)
  }
}

// ---------- the manager ----------

export interface ManagerHost {
  profiles(): Profile[]
  /** The file had to be repaired or had entries skipped: shown over the list. */
  problem(): string | undefined
  slots(): SlotState[]
  pickFolder(initial?: string): Promise<string | null>
  save(input: ProfileInput): Promise<ProfileSaved>
  delete(id: string): Promise<ProfileDeleted>
  /** After a save/delete without a daemon there is no `profiles` event: the host re-reads the list. */
  reload(): Promise<void>
  pickFile(initial?: string): Promise<string | null>
  saveAgent(input: DerivedAgentInput): Promise<DerivedAgentSaved>
  deleteAgent(id: string): Promise<DerivedAgentDeleted>
  /** After a derived agent is saved or deleted: the host reads the list again and registers it (derived-agents.ts). */
  reloadAgents(): Promise<void>
  /** An original agent's edit; every field blank gives the agent back as it comes. */
  saveOriginal(edit: OriginalAgentEdit): Promise<OriginalAgentSaved>
  /** The person's agents, for who conducts a derived one. */
  account: ConductorAccount
}

/** The value of the icon radio that stands for the picture the person sent. */
const UPLOADED = '__upload__'
/** The value of the icon radio that stands for an original agent's own icon. */
const OWN_ICON = '__own__'

type Field = 'name' | 'agent' | 'shell' | 'args' | 'env' | 'cwd' | 'general'

/** Which field a validator line (src/core/profile.ts, Portuguese) is about. */
export function fieldOfError(line: string): Field {
  if (/variável/i.test(line)) return 'env'
  if (/argumento|args /i.test(line)) return 'args'
  if (/precisa de um nome|já existe um perfil chamado/i.test(line)) return 'name'
  if (/agente/i.test(line)) return 'agent'
  if (/shell/i.test(line)) return 'shell'
  if (/cwd/i.test(line)) return 'cwd'
  return 'general'
}

/** The renderer's copy of the validator's one warning, so it shows while typing, not only after a save. */
export function envWarning(key: string): string | undefined {
  if (/^claude/i.test(key) && key !== 'CLAUDE_CONFIG_DIR') return `a variável ${key} pode impedir o Claude de gravar o transcript (o Tether remove as CLAUDE* herdadas por isso)`
  return undefined
}

export class ProfileManager {
  private readonly dlg: HTMLDialogElement
  private readonly form: HTMLFormElement
  private readonly list: HTMLElement
  private readonly host: ManagerHost
  /** The profile being edited (id), or undefined for a new one. */
  private editing: string | undefined
  /** The edited profile's `extensions` as stored: what the editor has no checkbox for (an extension that is off) is saved back as it was. */
  private extensions: NonNullable<Profile['extensions']> = {}
  /** The derived agent's form (index.html #form-derived), shown instead of the profile's while an agent is edited or made. */
  private readonly agentForm: HTMLFormElement
  /** The derived agent being edited (id), or undefined for a new one; meaningful while the agent's form shows. */
  private editingAgent: string | undefined
  /** The picture the person sent for the agent's icon (a data: URL), when one was sent. */
  private upload: string | undefined
  /** "Derivado de": the agents a new one can come from. */
  private readonly baseSelect: SelectButton
  /** "Quem conduz" a derived agent; an original agent has none. */
  private readonly conductor: ConductorField
  /** The agent's form edits an original agent (an extension's): the same fields, each one optional. */
  private original = false
  /** The derived form's hints as index.html has them, put back after an original agent's. */
  private readonly hints: { lead: string; command: string; config: string; args: string }

  constructor(host: ManagerHost) {
    this.host = host
    this.dlg = document.getElementById('dlg-profiles') as HTMLDialogElement
    this.form = document.getElementById('form-profile') as HTMLFormElement
    this.agentForm = document.getElementById('form-derived') as HTMLFormElement
    this.list = document.getElementById('profiles-list') as HTMLElement
    this.baseSelect = createSelect({ rows: [], value: 'claude', label: 'Derivado de', className: 'derived-base' })
    document.getElementById('derived-base')!.append(this.baseSelect.element)
    this.conductor = new ConductorField(document.getElementById('derived-conductor')!, host.account, () => { this.layoutConducted(); this.previewAgent() })
    this.hints = {
      lead: document.getElementById('derived-lead')!.innerHTML,
      command: document.getElementById('derived-command-hint')!.innerHTML,
      config: document.getElementById('derived-config-hint')!.innerHTML,
      args: this.af<HTMLInputElement>('args').placeholder,
    }
    this.wire()
    this.wireAgent()
  }

  private get agentShown(): boolean { return !this.agentForm.hidden }

  private showForm(which: 'profile' | 'agent'): void {
    this.form.hidden = which !== 'profile'
    this.agentForm.hidden = which !== 'agent'
    if (which === 'profile') this.editingAgent = undefined
  }

  get open(): boolean { return this.dlg.open }

  /** Opens on `id` (or the first profile; `'new'` starts a blank one); `duplicate` then starts a copy of it, as the button does. */
  show(id?: string, opts?: { duplicate?: boolean }): void {
    const profiles = this.host.profiles()
    this.showForm('profile')
    if (id === 'new') this.startNew()
    else this.edit(profiles.find(p => p.id === id)?.id ?? this.editing ?? profiles[0]?.id)
    if (!this.dlg.open) this.dlg.showModal()
    if (opts?.duplicate && id !== 'new' && this.editing) this.duplicate()
    this.field<HTMLInputElement>('name').focus()
  }

  close(): void { if (this.dlg.open) this.dlg.close() }

  /** The list changed (a `profiles` event or a reload): redraw it; the form keeps what is being typed. */
  refresh(): void {
    const profiles = this.host.profiles()
    renderProfileGroups(this.list, profiles, {
      mode: 'select',
      ...(this.agentShown ? {} : { selectedId: this.editing }),
      onPick: id => { this.showForm('profile'); this.edit(id) },
      onDerive: base => this.startDerive(base),
      onEditAgent: id => this.editAgent(id),
      ...(this.agentShown && this.editingAgent ? { selectedAgent: this.editingAgent } : {}),
    })
    const problem = this.host.problem()
    let note = this.list.querySelector<HTMLElement>('.profiles-problem')
    if (problem) {
      if (!note) { note = document.createElement('p'); note.className = 'profiles-problem' }
      note.replaceChildren(icon('warning'), document.createTextNode(problem))
      this.list.prepend(note)
    }
    if (!this.agentShown && this.editing && !profiles.some(p => p.id === this.editing)) this.startNew()
  }

  // ---- form ----

  private field<T extends HTMLElement>(name: string): T {
    const el = this.form.elements.namedItem(name)
    if (!el) throw new Error(`campo ${name} não existe`)
    return el as unknown as T
  }

  private agent(): ProfileAgent {
    return ((new FormData(this.form).get('agent') as ProfileAgent | null) ?? newProfileAgents()[0]!)
  }

  private edit(id: string | undefined): void {
    const p = id ? this.host.profiles().find(x => x.id === id) : undefined
    if (!p) { this.startNew(); return }
    this.editing = p.id
    this.fill({
      id: p.id, name: p.name, agent: p.agent, args: displayArgs(p), env: p.env ?? {}, cwd: p.cwd ?? '',
      shell: p.agent === 'shell' && p.shell ? p.shell.command : '', default: !!p.default, extensions: p.extensions ?? {},
    })
    this.refresh()
  }

  private startNew(agent: ProfileAgent = newProfileAgents()[0]!): void {
    this.editing = undefined
    this.fill({ id: '', name: '', agent, args: [], env: {}, cwd: '', shell: '', default: false, extensions: {} })
    this.refresh()
    this.field<HTMLInputElement>('name').focus()
  }

  private fill(v: { id: string; name: string; agent: ProfileAgent; args: string[]; env: Record<string, string>; cwd: string; shell: string; default: boolean; extensions: NonNullable<Profile['extensions']> }): void {
    this.clearErrors()
    this.extensions = structuredClone(v.extensions)
    this.field<HTMLInputElement>('id').value = v.id
    this.field<HTMLInputElement>('name').value = v.name
    this.renderAgentRadios(v.agent)
    for (const r of this.form.querySelectorAll<HTMLInputElement>('input[name=agent]')) r.checked = r.value === v.agent
    this.field<HTMLInputElement>('shell').value = v.shell
    this.field<HTMLInputElement>('args').value = formatArgs(v.args)
    this.field<HTMLInputElement>('cwd').value = v.cwd
    this.field<HTMLInputElement>('default').checked = v.default
    this.renderOptions()
    const env = document.getElementById('profile-env')!
    env.replaceChildren()
    for (const [k, val] of Object.entries(v.env)) this.addEnvRow(k, val)
    this.onAgentChange()
    this.previewArgs()
    this.previewEnv()
    const del = document.getElementById('btn-profile-delete') as HTMLButtonElement
    const dup = document.getElementById('btn-profile-duplicate') as HTMLButtonElement
    del.hidden = !v.id
    dup.hidden = !v.id
  }

  /** The agent options, from the AgentUi registry (plus the edited profile's agent when its extension is off). */
  private renderAgentRadios(current: ProfileAgent): void {
    const row = this.form.querySelector<HTMLElement>('.row.agents')!
    const names = newProfileAgents()
    if (!names.includes(current)) names.splice(names.length - 1, 0, current)
    // The key holds each agent's icon and label too: an edited derived agent redraws its option.
    const key = names.map(n => `${n}:${KIND_ICON[n]}:${AGENT_LABEL[n]}`).join(',')
    if (row.dataset.agents === key) return
    row.dataset.agents = key
    row.replaceChildren(...names.map(name => {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'radio'
      input.name = 'agent'
      input.value = name
      label.append(input, ' ', icon(KIND_ICON[name] ?? 'terminal-window'), ` ${AGENT_LABEL[name]}`)
      return label
    }))
    const bases = DERIVABLE_BASES.filter(b => agentUi(b))
    if (bases.length) {
      const derive = document.createElement('button')
      derive.type = 'button'
      derive.className = 'derive-link'
      derive.title = 'Criar um agente que herda tudo de outro e roda outro comando'
      derive.append(icon('plus'), document.createTextNode('Derivar…'))
      derive.addEventListener('click', () => {
        const agent = this.agent()
        const d = derivedAgent(agent)
        this.startDerive(d ? d.base : (bases as readonly string[]).includes(agent) ? agent : bases[0]!)
      })
      row.append(derive)
    }
  }

  private onAgentChange(): void {
    const agent = this.agent()
    for (const el of this.form.querySelectorAll<HTMLElement>('[data-only]')) el.hidden = el.dataset.only !== agent
    document.getElementById('profile-default-label')!.textContent = `Perfil padrão de ${AGENT_LABEL[agent]} (pré-selecionado em Novo painel)`
    document.getElementById('profile-ext-options')!.hidden = agent === 'shell'
    this.field<HTMLInputElement>('args').placeholder = agent === 'shell' ? '--login -i' : agentUi(agent)?.argsPlaceholder ?? ''
    const d = derivedAgent(agent)
    document.getElementById('profile-cwd-hint')!.textContent = d
      ? `Sugerida ao abrir um painel novo com este perfil. ${d.name} trabalha aqui; a identidade vem da pasta de config do agente.`
      : 'Sugerida ao abrir um painel novo com este perfil.'
  }

  /** The chips of an args field: the profile's, or (`input`, `chips`) the agent form's. */
  private previewArgs(input = this.field<HTMLInputElement>('args'), chips = document.getElementById('profile-args-preview')!): void {
    const args = parseArgs(input.value)
    chips.replaceChildren()
    for (const a of args) {
      const c = document.createElement('span'); c.className = 'chip'; c.textContent = a
      if (isUnsafeArg(a)) { c.classList.add('unsafe'); c.title = UNSAFE_TOOLTIP; c.prepend(icon('shield-warning')) }
      chips.append(c)
    }
    chips.hidden = args.length === 0
  }

  /** One NOME = valor row of an env list: the profile's, or (`rows`, `onChange`) the agent form's. */
  private addEnvRow(key = '', value = '', rows = document.getElementById('profile-env')!, onChange = () => this.previewEnv()): HTMLElement {
    const row = document.createElement('div'); row.className = 'env-row'
    const k = document.createElement('input'); k.type = 'text'; k.className = 'env-key'; k.placeholder = 'NOME'; k.value = key; k.spellcheck = false; k.setAttribute('aria-label', 'Nome da variável')
    const eq = document.createElement('span'); eq.className = 'eq'; eq.textContent = '='
    const v = document.createElement('input'); v.type = 'text'; v.className = 'env-value'; v.placeholder = 'valor'; v.value = value; v.spellcheck = false; v.setAttribute('aria-label', 'Valor da variável')
    const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'env-remove'; rm.title = 'Remover variável'; rm.setAttribute('aria-label', 'Remover variável'); rm.append(icon('minus'))
    rm.addEventListener('click', () => { row.remove(); onChange() })
    k.addEventListener('input', () => onChange())
    row.append(k, eq, v, rm)
    rows.append(row)
    return row
  }

  private envEntries(scope: ParentNode = this.form): Array<[string, string]> {
    const out: Array<[string, string]> = []
    for (const row of scope.querySelectorAll<HTMLElement>('.env-row')) {
      const k = row.querySelector<HTMLInputElement>('.env-key')!.value.trim()
      const v = row.querySelector<HTMLInputElement>('.env-value')!.value
      if (k || v) out.push([k, v])
    }
    return out
  }

  /** The CLAUDE_* warning, live (the daemon repeats it on save). */
  private previewEnv(): void {
    const warn = this.form.querySelector<HTMLElement>('.field-warning[data-for=env]')!
    const lines = this.envEntries().map(([k]) => envWarning(k)).filter((w): w is string => !!w)
    warn.textContent = lines.join('\n')
    warn.hidden = lines.length === 0
  }

  private readForm(): ProfileInput {
    const agent = this.agent()
    const args = parseArgs(this.field<HTMLInputElement>('args').value)
    const env: Record<string, string> = {}
    for (const [k, v] of this.envEntries()) env[k] = v
    const input: ProfileInput = { name: this.field<HTMLInputElement>('name').value, agent, args }
    const id = this.field<HTMLInputElement>('id').value
    if (id) input.id = id
    if (Object.keys(env).length) input.env = env
    const cwd = this.field<HTMLInputElement>('cwd').value.trim()
    if (cwd) input.cwd = cwd
    if (agent === 'shell') {
      const command = this.field<HTMLInputElement>('shell').value.trim()
      // The executable's args and the profile's are one list for the user; they all go with the executable.
      if (command) { input.shell = { command, args }; input.args = [] }
    }
    if (this.field<HTMLInputElement>('default').checked) input.default = true
    const extensions = this.readOptions()
    if (Object.keys(extensions).length) input.extensions = extensions
    return input
  }

  /** One checkbox per option the extensions that are on declared (AI-agent profiles only). */
  private renderOptions(): void {
    const box = document.getElementById('profile-ext-options')!
    box.replaceChildren()
    for (const o of profileOptions()) {
      const label = document.createElement('label')
      label.className = 'field check'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.name = `ext:${o.extensionId}.${o.key}`
      input.checked = this.extensions[o.extensionId]?.[o.key] === true
      label.append(input, document.createTextNode(' '), Object.assign(document.createElement('span'), { textContent: o.label }))
      if (o.hint) label.append(Object.assign(document.createElement('span'), { className: 'hint', textContent: o.hint }))
      box.append(label)
    }
  }

  /** The stored `extensions` with the checkboxes' values laid over it; an option turned off is removed, not stored as false. */
  private readOptions(): NonNullable<Profile['extensions']> {
    const out = structuredClone(this.extensions)
    if (this.agent() !== 'shell') {
      for (const o of profileOptions()) {
        const on = this.form.querySelector<HTMLInputElement>(`input[name="ext:${o.extensionId}.${o.key}"]`)?.checked === true
        const own = { ...out[o.extensionId] }
        if (on) own[o.key] = true
        else delete own[o.key]
        if (Object.keys(own).length) out[o.extensionId] = own
        else delete out[o.extensionId]
      }
    }
    return out
  }

  private clearErrors(): void {
    for (const el of this.form.querySelectorAll<HTMLElement>('.field-error')) { el.textContent = ''; el.hidden = true }
    for (const el of this.form.querySelectorAll<HTMLElement>('.field.invalid')) el.classList.remove('invalid')
  }

  private showErrors(message: string): void {
    this.clearErrors()
    const byField = new Map<Field, string[]>()
    for (const line of message.split('\n').map(l => l.trim()).filter(Boolean)) {
      const f = fieldOfError(line)
      byField.set(f, [...(byField.get(f) ?? []), line])
    }
    let first: HTMLElement | undefined
    for (const [f, lines] of byField) {
      const el = this.form.querySelector<HTMLElement>(`.field-error[data-for=${f}]`)!
      el.textContent = lines.join('\n')
      el.hidden = false
      const field = el.closest<HTMLElement>('.field')
      field?.classList.add('invalid')
      const input = field?.querySelector<HTMLElement>('input:not([type=hidden])')
      if (!first && input) first = input
    }
    first?.focus()
  }

  private async save(): Promise<void> {
    const input = this.readForm()
    const r = await this.host.save(input)
    if (!r.ok) { this.showErrors(r.message); return }
    this.clearErrors()
    this.editing = r.profile.id
    await this.host.reload()
    this.edit(r.profile.id)
    const warn = this.form.querySelector<HTMLElement>('.field-warning[data-for=env]')!
    if (r.warnings.length) { warn.textContent = r.warnings.join('\n'); warn.hidden = false }
    showToast({ text: 'Perfil salvo.', ms: 2500 })
  }

  private duplicate(): void {
    const src = this.readForm()
    this.editing = undefined
    this.fill({
      id: '', name: `${src.name.trim()} (cópia)`, agent: src.agent, args: src.shell ? src.shell.args : src.args, env: src.env ?? {},
      cwd: src.cwd ?? '', shell: src.shell?.command ?? '', default: false, extensions: src.extensions ?? {},
    })
    this.refresh()
    this.field<HTMLInputElement>('name').focus()
  }

  private async remove(): Promise<void> {
    const id = this.editing
    const p = id ? this.host.profiles().find(x => x.id === id) : undefined
    if (!p) return
    const users = this.host.slots().filter(s => s.profileId === p.id)
    const answer = await askDialog(deleteProfileSituation(p, users))
    if (answer.choice !== 'delete') return
    const r = await this.host.delete(p.id)
    if (!r.ok) { this.showErrors(r.message); return }
    await this.host.reload()
    this.editing = undefined
    this.refresh()
    const next = this.host.profiles().find(x => x.agent === p.agent) ?? this.host.profiles()[0]
    this.edit(next?.id)
  }

  // ---- the derived agent's form ----

  private af<T extends HTMLElement>(name: string): T {
    const el = this.agentForm.elements.namedItem(name)
    if (!el) throw new Error(`campo ${name} não existe`)
    return el as unknown as T
  }

  /** A new agent derived from `base`; `from` (Duplicar) starts it as a copy of another derived agent. */
  startDerive(base: string, from?: DerivedAgent): void {
    this.editingAgent = undefined
    this.original = false
    this.fillAgent({
      id: '', base: from?.base ?? base, name: from ? `${from.name} (cópia)` : '', command: from?.command ?? '', configDir: from?.configDir ?? '',
      args: from?.args ?? [], env: from?.env ?? {}, icon: from?.icon ?? DERIVED_ICON_GRID[1]!, color: from?.color ?? DERIVED_COLORS[1]!, conductor: from?.conductor,
    })
    this.showForm('agent')
    this.refresh()
    this.af<HTMLInputElement>('name').focus()
  }

  /** The fields of an agent (its title in the list): command, config folder, icon, colour, name. */
  editAgent(id: string): void {
    const a = derivedAgent(id)
    if (!a) { this.editOriginal(id); return }
    this.original = false
    this.fillAgent({ id: a.id, base: a.base, name: a.name, command: a.command, configDir: a.configDir ?? '', args: a.args ?? [], env: a.env ?? {}, icon: a.icon, color: a.color ?? '', conductor: a.conductor })
    this.showForm('agent')
    this.editingAgent = a.id
    this.refresh()
  }

  /**
   * The fields of an original agent (an extension's), in the derived agent's form: every one optional, blank = the agent's own.
   * No base, no delete: "Voltar ao padrão" drops the whole edit.
   */
  private editOriginal(id: string): void {
    const own = ownAgentUi(id)
    if (!own) return
    const e = originalEdit(id)
    this.original = true
    this.fillAgent({ id, base: isDerivable(id) ? id : DERIVABLE_BASES[0], name: e?.name ?? '', command: e?.command ?? '', configDir: e?.configDir ?? '', args: e?.args ?? [], env: e?.env ?? {}, icon: e?.icon ?? OWN_ICON, color: e?.color ?? '' })
    this.showForm('agent')
    this.editingAgent = id
    this.refresh()
  }

  private fillAgent(v: { id: string; base: string; name: string; command: string; configDir: string; args: string[]; env: Record<string, string>; icon: string; color: string; conductor?: AgentConductor | undefined }): void {
    this.clearAgentErrors()
    this.conductor.fill(v.conductor)
    this.layoutAgentForm(v.id)
    this.layoutConducted()
    this.upload = v.icon.startsWith('data:') ? v.icon : undefined
    this.af<HTMLInputElement>('id').value = v.id
    const bases = DERIVABLE_BASES.filter(b => agentUi(b) || b === v.base)
    this.baseSelect.setOptions(bases.map(b => ({ value: b, label: AGENT_LABEL[b] ?? b, icon: KIND_ICON[b] ?? 'terminal-window' })))
    this.baseSelect.value = v.base
    // The base of an agent that exists stays: its profiles and sessions were made for it.
    this.baseSelect.disabled = !!v.id
    this.af<HTMLInputElement>('name').value = v.name
    this.af<HTMLInputElement>('command').value = v.command
    this.af<HTMLInputElement>('configDir').value = v.configDir
    this.af<HTMLInputElement>('args').value = formatArgs(v.args)
    this.previewAgentArgs()
    document.getElementById('derived-env')!.replaceChildren()
    for (const [k, val] of Object.entries(v.env)) this.addAgentEnvRow(k, val)
    this.renderIconGrid(this.upload ? UPLOADED : v.icon)
    this.renderColors(v.color)
    document.getElementById('derived-title')!.textContent = this.original ? `Agente ${ownAgentUi(v.id)?.label ?? v.id}` : v.id ? `Agente ${v.name}` : 'Novo agente derivado'
    document.querySelector<HTMLElement>('#btn-derived-save .label')!.textContent = v.id ? 'Salvar agente' : 'Criar agente'
    ;(document.getElementById('btn-derived-delete') as HTMLButtonElement).hidden = !v.id || this.original
    // An original's "Duplicar" derives from it: only where an agent can be derived.
    ;(document.getElementById('btn-derived-duplicate') as HTMLButtonElement).hidden = !v.id || (this.original && !isDerivable(v.id))
    ;(document.getElementById('btn-derived-reset') as HTMLButtonElement).hidden = !this.original || !originalEdit(v.id)
    this.previewAgent()
  }

  /** What the form shows for a derived agent or for an original one: its fields, placeholders and hints. */
  private layoutAgentForm(id: string): void {
    const own = this.original ? ownAgentUi(id) : undefined
    const label = own?.label ?? id
    document.getElementById('derived-base-field')!.hidden = this.original
    document.getElementById('derived-command-field')!.hidden = this.original && FIXED_COMMAND_AGENTS.includes(id)
    document.getElementById('derived-config-field')!.hidden = this.original && !isDerivable(id)
    this.af<HTMLInputElement>('name').placeholder = own ? label : 'Meu agente'
    this.af<HTMLInputElement>('command').placeholder = own ? '(vazio: o Tether procura no PATH)' : 'C:\\Users\\voce\\meu-agente\\bin\\agent.exe'
    const lead = document.getElementById('derived-lead')!
    const commandHint = document.getElementById('derived-command-hint')!
    const configHint = document.getElementById('derived-config-hint')!
    if (!own) {
      lead.innerHTML = this.hints.lead
      commandHint.innerHTML = this.hints.command
      configHint.innerHTML = this.hints.config
      return
    }
    lead.textContent = `${label} vem com o Tether. O que você mudar aqui vale para todos os perfis e painéis de ${label}, a partir do próximo início de cada um. Campo vazio = o padrão.`
    commandHint.textContent = `O executável que o Tether roda no lugar do ${label} que ele acharia no PATH (útil quando o ${label} está instalado fora do PATH). Recebe os mesmos argumentos. Vazio = o Tether procura sozinho.`
    configHint.textContent = `Onde ${label} guarda sessões e login: o Tether passa esta pasta ao ${label} (quando o perfil não define a sua) e procura aqui para retomar a conversa. Vazio = a pasta de sempre.`
  }

  /** Conducted by one of the person's agents, the hands sets the command and the config folder: their fields go away, with what they hold. */
  private layoutConducted(): void {
    document.getElementById('derived-conductor')!.hidden = this.original
    if (this.original) return
    const led = this.conductor.led
    document.getElementById('derived-command-field')!.hidden = led
    document.getElementById('derived-config-field')!.hidden = led
    this.af<HTMLInputElement>('args').placeholder = led ? '--model opus' : this.hints.args
  }

  private renderIconGrid(selected: string): void {
    const host = document.getElementById('derived-icons')!
    const color = this.agentColor()
    const option = (value: string, el: SVGSVGElement, title: string): HTMLLabelElement => {
      const label = document.createElement('label')
      label.className = 'ico'
      label.title = title
      const input = document.createElement('input')
      input.type = 'radio'; input.name = 'icon'; input.value = value; input.checked = value === selected
      label.append(input, el)
      return label
    }
    const own = this.original && this.editingAgentId() ? ownAgentUi(this.editingAgentId()!) : undefined
    const mine = own ? [option(OWN_ICON, icon(own.icon as IconName), `O ícone de ${own.label}`)] : []
    const grid = [...mine, ...DERIVED_ICON_GRID.map(name => option(name, derivedIcon({ icon: name, ...(color ? { color } : {}) }), name))]
    const sent = this.upload ? [option(UPLOADED, derivedIcon({ icon: this.upload }), 'Imagem enviada')] : []
    const send = document.createElement('button')
    send.type = 'button'
    send.className = 'ico up'
    send.title = 'Usar um SVG ou PNG seu como ícone'
    send.append(icon('tray-arrow-up'), document.createTextNode('Enviar…'))
    send.addEventListener('click', () => (document.getElementById('derived-icon-file') as HTMLInputElement).click())
    host.replaceChildren(...grid, ...sent, send)
  }

  private renderColors(selected: string): void {
    const host = document.getElementById('derived-colors')!
    host.replaceChildren(...DERIVED_COLORS.map(c => {
      const label = document.createElement('label')
      label.className = 'sw'
      label.title = c
      const input = document.createElement('input')
      input.type = 'radio'; input.name = 'color'; input.value = c; input.checked = c === selected.toLowerCase()
      const dot = document.createElement('span'); dot.style.background = c
      label.append(input, dot)
      return label
    }))
  }

  private agentColor(): string | undefined {
    return (new FormData(this.agentForm).get('color') as string | null) ?? undefined
  }

  private agentIcon(): string {
    const v = (new FormData(this.agentForm).get('icon') as string | null) ?? (this.original ? OWN_ICON : DERIVED_ICON_GRID[0]!)
    return v === UPLOADED && this.upload ? this.upload : v
  }

  /** The id in the agent's form (an original agent's name, or a derived agent being edited). */
  private editingAgentId(): string | undefined {
    return this.af<HTMLInputElement>('id').value || undefined
  }

  /** An icon of the form as it is drawn: an original's own, a picture, or a grid icon in its colour. */
  private lookIcon(look: { icon: string; color?: string }): SVGSVGElement {
    const own = look.icon === OWN_ICON ? ownAgentUi(this.editingAgentId() ?? '') : undefined
    return own ? icon(own.icon as IconName) : derivedIcon(look)
  }

  /** How the agent shows in the list and on a tab, as it is being filled. */
  private previewAgent(): void {
    const own = this.original ? ownAgentUi(this.editingAgentId() ?? '') : undefined
    const name = this.af<HTMLInputElement>('name').value.trim() || own?.label || 'Novo agente'
    const led = !this.original && this.conductor.led
    const command = led ? `com ${this.conductor.read()?.agentName ?? 'um dos seus agentes'}` : commandName(this.af<HTMLInputElement>('command').value.trim()) || (own ? 'procura no PATH' : 'comando')
    const color = this.agentColor()
    const look = { icon: this.agentIcon(), ...(color ? { color } : {}) }
    const item = document.createElement('span'); item.className = 'profile-option selected preview-item'
    const ic = document.createElement('span'); ic.className = 'p-icon'; ic.append(this.lookIcon(look))
    const text = document.createElement('span'); text.className = 'p-text'
    text.append(Object.assign(document.createElement('span'), { className: 'p-name', textContent: name }), Object.assign(document.createElement('span'), { className: 'p-args', textContent: command }))
    item.append(ic, text)
    const tab = document.createElement('span'); tab.className = 'preview-tab'
    tab.append(this.lookIcon(look), document.createTextNode(`${name} · projeto`))
    document.getElementById('derived-preview')!.replaceChildren(item, tab)
  }

  private previewAgentArgs(): void {
    this.previewArgs(this.af<HTMLInputElement>('args'), document.getElementById('derived-args-preview')!)
  }

  private addAgentEnvRow(key = '', value = ''): HTMLElement {
    return this.addEnvRow(key, value, document.getElementById('derived-env')!, () => {})
  }

  /** The agent's own args and env as the form has them: each one left out when empty. */
  private readAgentLaunch(): { args?: string[]; env?: Record<string, string> } {
    const out: { args?: string[]; env?: Record<string, string> } = {}
    const args = parseArgs(this.af<HTMLInputElement>('args').value)
    if (args.length) out.args = args
    const env = Object.fromEntries(this.envEntries(this.agentForm))
    if (Object.keys(env).length) out.env = env
    return out
  }

  private readAgentForm(): DerivedAgentInput {
    const input: DerivedAgentInput = {
      base: this.baseSelect.value as DerivedAgentInput['base'],
      name: this.af<HTMLInputElement>('name').value,
      icon: this.agentIcon(),
    }
    const conductor = this.conductor.read()
    if (conductor) input.conductor = conductor
    else input.command = this.af<HTMLInputElement>('command').value.trim()
    const id = this.af<HTMLInputElement>('id').value
    if (id) input.id = id
    const color = this.agentColor()
    if (color && !input.icon.startsWith('data:')) input.color = color
    const configDir = this.af<HTMLInputElement>('configDir').value.trim()
    if (configDir && !conductor) input.configDir = configDir
    return { ...input, ...this.readAgentLaunch() }
  }

  /** An original agent's edit as the form has it: blank fields left out (the agent's own). */
  private readOriginalForm(): OriginalAgentEdit {
    const edit: OriginalAgentEdit = { id: this.af<HTMLInputElement>('id').value }
    const name = this.af<HTMLInputElement>('name').value.trim()
    if (name) edit.name = name
    const ico = this.agentIcon()
    if (ico !== OWN_ICON) {
      edit.icon = ico
      const color = this.agentColor()
      if (color && !ico.startsWith('data:')) edit.color = color
    }
    const command = this.af<HTMLInputElement>('command').value.trim()
    if (command) edit.command = command
    const configDir = this.af<HTMLInputElement>('configDir').value.trim()
    if (configDir) edit.configDir = configDir
    return { ...edit, ...this.readAgentLaunch() }
  }

  /** Saves an original agent's edit (`reset`: drops it, the agent is back as it comes). */
  private async saveOriginal(reset = false): Promise<void> {
    const id = this.af<HTMLInputElement>('id').value
    const r = await this.host.saveOriginal(reset ? { id } : this.readOriginalForm())
    if (!r.ok) { this.showAgentErrors(r.message); return }
    await this.host.reloadAgents()
    this.editOriginal(id)
    showToast({ text: r.edit ? 'Agente salvo. Vale no próximo início de cada painel.' : `${ownAgentUi(id)?.label ?? id} voltou ao padrão.`, ms: 2500 })
  }

  private clearAgentErrors(): void {
    for (const el of this.agentForm.querySelectorAll<HTMLElement>('.field-error')) { el.textContent = ''; el.hidden = true }
    for (const el of this.agentForm.querySelectorAll<HTMLElement>('.field.invalid')) el.classList.remove('invalid')
  }

  private showAgentErrors(message: string): void {
    this.clearAgentErrors()
    const byField = new Map<AgentField, string[]>()
    for (const line of message.split('\n').map(l => l.trim()).filter(Boolean)) {
      const f = fieldOfAgentError(line)
      byField.set(f, [...(byField.get(f) ?? []), line])
    }
    for (const [f, lines] of byField) {
      const el = this.agentForm.querySelector<HTMLElement>(`.field-error[data-for=${f}]`)!
      el.textContent = lines.join('\n')
      el.hidden = false
      el.closest<HTMLElement>('.field')?.classList.add('invalid')
    }
  }

  private async saveAgent(): Promise<void> {
    if (this.original) { await this.saveOriginal(); return }
    if (this.conductor.led && !this.conductor.read()) { this.showAgentErrors(NO_CONDUCTOR); return }
    const input = this.readAgentForm()
    const r = await this.host.saveAgent(input)
    if (!r.ok) { this.showAgentErrors(r.message); return }
    await this.host.reloadAgents()
    if (!input.id) {
      // A new agent starts with its default profile (no args): the person picks it in Novo painel at once.
      const p = await this.host.save({ name: r.agent.name, agent: r.agent.id, args: [], default: true })
      await this.host.reload()
      if (p.ok) {
        this.showForm('profile')
        this.edit(p.profile.id)
        showToast({ text: `Agente ${r.agent.name} criado.`, ms: 2500 })
        return
      }
    } else {
      await this.host.reload()
    }
    this.editAgent(r.agent.id)
    showToast({ text: input.id ? 'Agente salvo.' : `Agente ${r.agent.name} criado.`, ms: 2500 })
  }

  private async removeAgent(): Promise<void> {
    const a = this.editingAgent ? derivedAgent(this.editingAgent) : undefined
    if (!a) return
    const profiles = this.host.profiles().filter(p => p.agent === a.id)
    if (profiles.length) {
      const users = this.host.slots().filter(s => s.kind === a.id)
      const answer = await askDialog(deleteDerivedAgentSituation(a, profiles, users))
      if (answer.choice !== 'delete') return
    }
    for (const p of profiles) {
      const r = await this.host.delete(p.id)
      if (!r.ok) { this.showAgentErrors(r.message); return }
    }
    const r = await this.host.deleteAgent(a.id)
    if (!r.ok) { this.showAgentErrors(r.message); return }
    await this.host.reloadAgents()
    await this.host.reload()
    this.showForm('profile')
    const next = this.host.profiles().find(x => x.agent === a.base) ?? this.host.profiles()[0]
    this.edit(next?.id)
    showToast({ text: `Agente ${a.name} apagado.`, ms: 2500 })
  }

  private wireAgent(): void {
    const f = this.agentForm
    f.addEventListener('submit', ev => { ev.preventDefault(); void this.saveAgent() })
    f.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.ctrlKey) { ev.preventDefault(); void this.saveAgent() } })
    f.addEventListener('input', () => this.previewAgent())
    f.addEventListener('change', ev => {
      // A colour paints the grid's icons too.
      if ((ev.target as HTMLInputElement).name === 'color') this.renderIconGrid((new FormData(f).get('icon') as string | null) ?? '')
      this.previewAgent()
    })
    document.getElementById('btn-derived-cancel')!.addEventListener('click', () => {
      this.showForm('profile')
      this.edit(this.editing ?? this.host.profiles()[0]?.id)
    })
    document.getElementById('btn-derived-delete')!.addEventListener('click', () => { void this.removeAgent() })
    document.getElementById('btn-derived-reset')!.addEventListener('click', () => { if (this.original) void this.saveOriginal(true) })
    document.getElementById('btn-derived-duplicate')!.addEventListener('click', () => {
      if (this.original && this.editingAgent) { this.startDerive(this.editingAgent); return }
      const a = this.editingAgent ? derivedAgent(this.editingAgent) : undefined
      if (a) this.startDerive(a.base, a)
    })
    document.getElementById('btn-derived-command-browse')!.addEventListener('click', async () => {
      const input = this.af<HTMLInputElement>('command')
      const picked = await this.host.pickFile(input.value.trim() || undefined)
      if (picked) { input.value = picked; this.previewAgent() }
    })
    this.af<HTMLInputElement>('args').addEventListener('input', () => this.previewAgentArgs())
    document.getElementById('btn-derived-env-add')!.addEventListener('click', () => { this.addAgentEnvRow().querySelector<HTMLInputElement>('.env-key')!.focus() })
    document.getElementById('btn-derived-config-browse')!.addEventListener('click', async () => {
      const input = this.af<HTMLInputElement>('configDir')
      const picked = await this.host.pickFolder(input.value.trim() || undefined)
      if (picked) input.value = picked
    })
    const file = document.getElementById('derived-icon-file') as HTMLInputElement
    file.addEventListener('change', () => {
      const picked = file.files?.[0]
      file.value = ''
      if (!picked) return
      if (!/\.(svg|png)$/i.test(picked.name)) { this.showAgentErrors('ícone inválido: envie um SVG ou PNG'); return }
      const reader = new FileReader()
      reader.onload = () => {
        const url = String(reader.result ?? '')
        // Some systems name an SVG's type differently: the data URL says what the extension says.
        const data = url.replace(/^data:[^;,]*;base64,/, `data:image/${/\.svg$/i.test(picked.name) ? 'svg+xml' : 'png'};base64,`)
        this.upload = data
        this.renderIconGrid(UPLOADED)
        this.previewAgent()
      }
      reader.readAsDataURL(picked)
    })
  }

  private wire(): void {
    document.getElementById('btn-profiles-close')!.addEventListener('click', () => this.close())
    document.getElementById('btn-profile-new')!.addEventListener('click', () => { const agent = this.agent(); this.showForm('profile'); this.startNew(agent) })
    document.getElementById('btn-profile-duplicate')!.addEventListener('click', () => this.duplicate())
    document.getElementById('btn-profile-delete')!.addEventListener('click', () => { void this.remove() })
    document.getElementById('btn-profile-env-add')!.addEventListener('click', () => { this.addEnvRow().querySelector<HTMLInputElement>('.env-key')!.focus() })
    document.getElementById('btn-profile-cwd-browse')!.addEventListener('click', async () => {
      const input = this.field<HTMLInputElement>('cwd')
      const picked = await this.host.pickFolder(input.value.trim() || undefined)
      if (picked) input.value = picked
    })
    // The radios are rebuilt from the AgentUi registry (renderAgentRadios): listen on their row.
    this.form.querySelector<HTMLElement>('.row.agents')!.addEventListener('change', ev => { if ((ev.target as HTMLInputElement).name === 'agent') this.onAgentChange() })
    this.field<HTMLInputElement>('args').addEventListener('input', () => this.previewArgs())
    this.form.addEventListener('submit', ev => { ev.preventDefault(); void this.save() })
    this.form.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.ctrlKey) { ev.preventDefault(); void this.save() } })
    // Esc: the browser raises `cancel`; the dialog closes but stays in the DOM for the next time.
    this.dlg.addEventListener('cancel', ev => { ev.preventDefault(); this.close() })
  }
}
