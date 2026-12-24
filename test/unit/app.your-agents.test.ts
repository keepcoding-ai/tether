// "Seus agentes" (issue #78): what the group lists for each state of the account, its place, the pane of a conversation, and
// the window's controller, with a made-up account.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
// The agents first, through the loader, as in every real host: it reaches the daemon index (and the hands extension).
import '../../src/agents/load.ts'
import { handsProblem, type HandsAccountState } from '../../src/agents/hands-account.ts'
import { chooserRows, openLabel, type ChooserItem } from '../../app/renderer/chooser-rules.ts'
import { scopeItems } from '../../app/renderer/chooser-types.ts'
import type { Profile } from '../../src/core/profile.ts'
import { handsAgent } from '../../extensions/hands/daemon.ts'
import { registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { claudeUi } from '../../extensions/claude/ui.ts'
import { YourAgents, type AccountApi } from '../../app/renderer/your-agents.ts'
import { accountChoice, accountPick, accountView, agentLaunch, inWay, searchedItems, turnOnText, wayOf, withAccount } from '../../app/renderer/your-agents-rules.ts'

const ADDRESS = 'https://agentes.suaempresa.com'
const SARA = { id: 'ag-1', name: 'Sara' }
const JOSE = { id: 'ag-2', name: 'José do Suporte' }
const inside = (extra: Partial<Extract<HandsAccountState, { state: 'in' }>> = {}): HandsAccountState => ({ state: 'in', address: ADDRESS, agents: [SARA, JOSE], ...extra })
const said = (s: HandsAccountState | undefined, extra = {}) => { const v = accountView(s, extra); return { rows: v.items.map(i => [i.name, i.hint, i.act?.verb, !!i.act?.button]), notes: v.notes, foot: v.foot?.host } }

describe('the rows of each state', () => {
  test('out: one row to sign in, and what went wrong under it', () => {
    const row = ['Entrar na sua conta', 'Para usar os agentes da sua organização', 'Entrar', true]
    assert.deepEqual(said({ state: 'out' }), { rows: [row], notes: [], foot: undefined })
    assert.deepEqual(said({ state: 'out', problem: handsProblem('denied') }), { rows: [row], notes: [handsProblem('denied').message], foot: undefined })
    assert.deepEqual(said({ state: 'out' }, { note: 'não ligou' }).notes, ['não ligou'])
    assert.deepEqual(said(undefined).rows, [])
  })
  test('signing in: the row leads back to the code', () => {
    assert.deepEqual(said({ state: 'entering', address: ADDRESS, code: 'AB-12' }).rows, [['Entrando na sua conta', 'Esperando você confirmar em agentes.suaempresa.com', 'Continuar', true]])
  })
  test('in: one row per agent and the address; the list still coming, and none', () => {
    assert.deepEqual(said(inside()), { rows: [['Sara', '', 'Conversar', false], ['José do Suporte', '', 'Conversar', false]], notes: [], foot: 'agentes.suaempresa.com' })
    assert.deepEqual(said({ state: 'in', address: ADDRESS }).notes, ['Buscando os seus agentes…'])
    assert.deepEqual(said(inside({ agents: [] })), { rows: [], notes: ['Nenhum agente nesta conta. Peça acesso a quem cuida da sua organização.'], foot: 'agentes.suaempresa.com' })
    assert.deepEqual(accountView(inside({ agents: [SARA, { id: 'ag-9', name: 'Sara' }] })).items.map(i => i.hint), ['ag-1', 'ag-9'], 'the same name twice')
  })
  test('expired, not answering (the last list stays), and a sign-in again that failed', () => {
    assert.deepEqual(said(inside({ problem: handsProblem('expired') })).rows, [['A sua entrada venceu', 'Entre de novo para ver os seus agentes', 'Entrar', true]])
    const away = said(inside({ problem: handsProblem('unreachable') }))
    assert.deepEqual(away.rows[0], ['Não consegui falar com a sua organização', 'agentes.suaempresa.com não respondeu', 'Tentar de novo', true])
    assert.equal(away.rows.length, 3)
    const again = said(inside({ problem: handsProblem('other-person') }))
    assert.deepEqual([again.rows.map(r => r[2]), again.notes], [['Entrar'], [handsProblem('other-person').message]])
  })
  test('no text of the group says a word of the house', () => {
    const all = [undefined, { state: 'out' }, { state: 'entering', address: ADDRESS }, inside(), inside({ agents: [] }), ...(['expired', 'unreachable', 'not-understood', 'denied'] as const).map(k => inside({ problem: handsProblem(k) }))] as (HandsAccountState | undefined)[]
    const texts = [...all.map(s => JSON.stringify(said(s))), ...(['old-tetherd', 'not-saved', 'next-start', 'failed', 'window'] as const).map(turnOnText)]
    for (const t of texts) assert.doesNotMatch(t, /hands|supervisor|login/i)
  })
})

const profile = (id: string): ChooserItem => ({ id, kind: 'profile', group: id, name: id, hint: '', hintNone: false, icon: 'robot', keywords: [], unsafe: false, default: true })
const note: ChooserItem = { ...profile('kind:note'), kind: 'note', group: 'note', name: 'Nova nota' }

describe('the list', () => {
  test('the group comes before the rest, and the numbers follow the screen', () => {
    const rows = withAccount(chooserRows([profile('a'), profile('b'), note], '', []), accountView(inside()))
    const names = rows.map(r => (r.kind === 'sep' ? `# ${r.label}` : `${r.n} ${r.item.name}`))
    const at = names.indexOf('# Seus agentes')
    assert.deepEqual(names.slice(at, at + 3), ['# Seus agentes', '3 Sara', '4 José do Suporte'])
    assert.ok(names.findIndex(n => n.endsWith(' b')) < at && names.findIndex(n => n.endsWith('Nova nota')) > at)
    assert.ok(names.some(n => n === '5 Nova nota'))
  })
  test('after the agents and before the shells; the shells in Recentes do not count', () => {
    const off = registerAgentUi(claudeUi)
    const claude = profile('claude')
    const shell = { ...profile('ps'), group: 'shell' }
    const bash = { ...profile('bash'), group: 'shell' }
    const shown = (items: ChooserItem[], recent: string[] = []): string[] => withAccount(chooserRows(items, '', recent), accountView({ state: 'out' }))
      .flatMap(r => (r.kind === 'sep' ? (['Seus agentes', 'Shell', 'Recentes'].includes(r.label) ? [`# ${r.label}`] : []) : [`${r.n} ${r.item.name}`]))
    const me = ['# Seus agentes']
    assert.deepEqual(shown([claude, shell, note]), ['1 claude', ...me, '2 Entrar na sua conta', '# Shell', '3 ps', '4 Nova nota'])
    assert.deepEqual(shown([shell, note]), [...me, '1 Entrar na sua conta', '# Shell', '2 ps', '3 Nova nota'], 'no agent')
    assert.deepEqual(shown([claude, note]), ['1 claude', ...me, '2 Entrar na sua conta', '3 Nova nota'], 'no shell')
    assert.deepEqual(shown([claude, shell, bash], ['ps']), ['# Recentes', '1 ps', '2 claude', ...me, '3 Entrar na sua conta', '# Shell', '4 bash'])
    assert.deepEqual(shown([claude, shell], ['ps']), ['# Recentes', '1 ps', '2 claude', ...me, '3 Entrar na sua conta'], 'the only shell is in Recentes')
    off.dispose()
  })
  test('in Perfis too, found by the name without the accent, and opened by the verb', () => {
    const items = [profile('a'), note, ...accountView(inside()).items]
    assert.deepEqual(scopeItems(items, 'profile').map(i => i.name), ['a', 'Sara', 'José do Suporte'])
    const found = chooserRows(items, 'jose', []).flatMap(r => (r.kind === 'item' ? [r.item] : []))
    assert.equal(found[0]!.name, 'José do Suporte')
    assert.deepEqual(openLabel(found[0]!, false), { verb: 'Conversar', name: 'com José do Suporte' })
  })
})

describe('the conversation', () => {
  test('the choice of an agent becomes a pane: its name, and a list of arguments', () => {
    const [sara] = accountView(inside()).items
    const choice = accountChoice(sara!.id)
    assert.deepEqual(accountPick(sara!.id), { do: 'talk', agent: 'ag-1' })
    assert.deepEqual(agentLaunch(inside(), choice!.ref), { kind: 'hands', name: 'Sara', args: ['-H', ADDRESS, '-a', 'ag-1'] })
  })
  test('never for one that left the account, an id that reads as an option, or a row that is not an agent', () => {
    assert.equal(agentLaunch(inside({ agents: [] }), 'account:talk:ag-1'), undefined)
    assert.equal(agentLaunch({ state: 'out' }, 'account:talk:ag-1'), undefined)
    assert.equal(agentLaunch(inside({ agents: [{ id: '--yolo', name: 'X' }] }), 'account:talk:--yolo'), undefined)
    assert.equal(accountChoice('account:sign-in'), undefined)
    assert.equal(accountPick('account:erase:ag-1'), undefined)
  })
})

describe('working with Claude Code', () => {
  const CODE = 'account:code:ag-1'
  test('the two ways of an agent: talking is the row\'s own; the one chosen changes the main button', () => {
    const [sara, jose] = accountView(inside()).items
    assert.deepEqual(sara!.ways!.map(w => [w.id, w.label]), [['account:talk:ag-1', 'Conversar'], [CODE, 'Trabalhar com o Claude Code']])
    assert.equal(wayOf(sara, undefined)!.id, 'account:talk:ag-1')
    assert.deepEqual(openLabel(inWay(sara!, CODE), false), { verb: 'Trabalhar', name: 'com o Claude Code' })
    assert.equal(inWay(jose!, CODE).id, 'account:talk:ag-2', 'a way of another row says nothing here')
    assert.equal(accountView({ state: 'out' }).items[0]!.ways, undefined)
  })
  test('the search: "claude code" with the name of an agent finds that way; alone it brings no agent', () => {
    const items = accountView(inside()).items
    const found = (q: string) => chooserRows(searchedItems(items, q), q, []).flatMap(r => (r.kind === 'item' ? [r.item.id] : []))
    for (const q of ['claude code sara', 'sara claude', 'Sara trabalhar', 'trabalhar com sara']) assert.deepEqual(found(q), [CODE], q)
    assert.deepEqual(found('sara'), ['account:talk:ag-1'])
    assert.deepEqual(found('claude code'), [])
    const row = searchedItems(items, 'sara code')[0]!
    assert.equal(wayOf(row, undefined)!.id, CODE, 'Enter works with Claude Code')
    assert.equal(wayOf(row, 'account:talk:ag-1')!.id, 'account:talk:ag-1')
  })
  test('the pane: who conducts and the one license; without the person\'s yes there is none', async () => {
    assert.deepEqual(agentLaunch(inside(), CODE), { kind: 'led-claude', name: 'Sara', args: ['-H', ADDRESS, '-a', 'ag-1', '--allowedTools=mcp__tether'] })
    const a = new YourAgents(fake(inside()).api, async () => undefined)
    await a.opened()
    assert.ok('error' in await a.launch(CODE))
    assert.equal((await a.launch(CODE, true) as { kind: string }).kind, 'led-claude')
  })
  test('Claude Code on this machine: what main answers, and no answer is not "missing"; the page to install it', async () => {
    const f = fake(inside(), { claudeForHands: async () => false })
    const a = new YourAgents(f.api, async () => undefined)
    assert.equal(await a.claudeHere(), false)
    a.openClaudeInstall()
    assert.deepEqual(f.calls, ['open https://code.claude.com/docs/en/setup'])
    assert.equal(await new YourAgents(fake(inside(), { claudeForHands: async () => { throw new Error('gone') } }).api, async () => undefined).claudeHere(), true)
  })
})

function fake(first: HandsAccountState, over: Partial<AccountApi> = {}) {
  let tell: (s: HandsAccountState) => void = () => {}
  const calls: string[] = []
  const api: AccountApi = {
    getHandsAccount: async () => first,
    listHandsAgents: async () => { calls.push('list'); return { ok: true, address: ADDRESS, agents: [] } },
    signInHands: async a => { calls.push(`in ${a}`); return { ok: true } },
    cancelHandsSignIn: async () => { calls.push('cancel') },
    signOutHands: async () => { calls.push('out'); tell({ state: 'out' }); return { ok: true } },
    handsBySignIn: async () => false,
    claudeForHands: async () => true,
    onHandsAccount: l => { tell = l; return () => {} },
    openExternal: u => { calls.push(`open ${u}`) },
    ...over,
  }
  return { api, calls, tell: (s: HandsAccountState) => tell(s) }
}

describe('the profile the hands comes with', () => {
  const factory = handsAgent.defaultProfiles(process.env, process.platform)[0]!
  const claude: Profile = { id: 'claude', name: 'Claude', agent: 'claude', args: [], default: true }
  const make = async (over: Partial<AccountApi> = {}) => { const a = new YourAgents(fake({ state: 'out' }, over).api, async () => undefined); await a.load(); return a }
  const offered = (a: YourAgents, p: Profile): boolean => a.offered([claude, p]).includes(p)

  test('turned on by "Entrar" it is left out, from before the answer; the others stay', async () => {
    const a = await make()
    let meanwhile = true
    await a.turningOn(true, async () => { meanwhile = offered(a, factory); return { ok: true, ids: ['hands'], bySignIn: true } })
    assert.deepEqual([meanwhile, a.offered([claude, factory])], [false, [claude]])
    assert.equal(offered(a, JSON.parse(JSON.stringify({ args: [], agent: 'hands', name: 'hands', id: 'hands', default: false, env: {} })) as Profile), false, 'saved again with nothing changed')
    await a.turningOn(false, async () => ({ ok: true, ids: [] }))
    assert.equal(offered(a, factory), false, '"Entrar" again: the mark stays')
  })

  test('the profile claude-soul came with is never offered, with a mark or not; one the person made is', async () => {
    const a = await make()
    const old: Profile = { id: 'claude-pela-soul', name: 'Claude pela Soul', agent: 'claude-soul', args: [], default: true }
    const hers: Profile = { ...old, id: 'sara', name: 'Sara', args: ['-a', 'sara'] }
    assert.deepEqual(a.offered([claude, old, hers, factory]), [claude, hers, factory])
  })

  test('with no mark it stays: turned on elsewhere, already on, not written, not turned on', async () => {
    const a = await make()
    assert.equal(offered(a, factory), true)
    let meanwhile = false
    await a.turningOn(false, async () => { meanwhile = offered(a, factory); return { ok: true, ids: [] } })
    assert.deepEqual([meanwhile, offered(a, factory)], [true, true], 'already on: it never goes away')
    await a.turningOn(true, async () => ({ ok: true, ids: ['hands'] }))
    assert.equal(offered(a, factory), true, 'the mark was not written')
    await a.turningOn(true, async () => ({ ok: false, why: 'failed' }))
    await assert.rejects(a.turningOn(true, async () => { throw new Error('gone') }))
    assert.equal(offered(a, factory), true)
    assert.equal(offered(await make({ handsBySignIn: async () => { throw new Error('gone') } }), factory), true)
  })
  test('marked on another day: edited in any field, or made by the person, it stays', async () => {
    const a = await make({ handsBySignIn: async () => true })
    assert.equal(offered(a, factory), false)
    const edits: Partial<Profile>[] = [{ name: 'Mãos' }, { args: ['-a', 'sara'] }, { cwd: 'D:\\obra' }, { env: { X: '1' } }, { default: true }, { extensions: { pause: { on: true } } }]
    for (const e of edits) assert.equal(offered(a, { ...factory, ...e }), true, JSON.stringify(e))
    assert.equal(offered(a, { ...factory, id: 'hands-2', name: 'Minhas mãos' }), true)
  })
  test('only "Entrar" says it is the sign-in; a conversation does not', async () => {
    const asked: boolean[] = []
    const a = new YourAgents(fake(inside()).api, async bySignIn => { asked.push(bySignIn); return undefined })
    await a.ready()
    await a.launch('account:talk:ag-1')
    assert.deepEqual(asked, [true, false])
  })
})

describe('the controller', () => {
  test('opening asks for the list only inside, and the same state is not drawn twice', async () => {
    const out = fake({ state: 'out' })
    await new YourAgents(out.api, async () => undefined).opened()
    assert.deepEqual(out.calls, [])
    const f = fake(inside())
    const a = new YourAgents(f.api, async () => undefined)
    let draws = 0
    a.onDidChange(() => { draws++ })
    await a.opened()
    f.tell(inside())
    assert.deepEqual([f.calls, draws], [['list'], 1])
  })
  test('it could not be turned on: the reason is in the group, no conversation opens; on, it does', async () => {
    let why: string | undefined = turnOnText('old-tetherd')
    const a = new YourAgents(fake(inside()).api, async () => why)
    await a.opened()
    assert.equal(await a.ready(), false)
    assert.deepEqual(a.view().notes, [why])
    assert.deepEqual(await a.launch('account:talk:ag-1'), { error: why })
    why = undefined
    assert.equal(await a.ready(), true)
    assert.deepEqual(a.view().notes, [])
    assert.equal((await a.launch('account:talk:ag-1') as { name: string }).name, 'Sara')
  })
  test('leaving keeps the address for the next sign-in; one that failed does not count as out', async () => {
    const a = new YourAgents(fake(inside()).api, async () => undefined)
    await a.opened()
    assert.equal(await a.signOut(), true)
    assert.deepEqual([a.state?.state, a.lastAddress], ['out', ADDRESS])
    const b = new YourAgents(fake(inside(), { signOutHands: async () => ({ ok: false, problem: handsProblem('unreachable') }) }).api, async () => undefined)
    assert.equal(await b.signOut(), false)
  })
})
