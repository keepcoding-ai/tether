// The channel commands' pure parts (U2): the manifest's commands, the argument, the picker's rows (the desk's channel featured, the
// members' count), the join's and the member gestures' second step, and the words of the confirmations.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CMD, manifest } from '../../extensions/channels/manifest.ts'
import { argOf } from '../../extensions/channels/renderer/commands.ts'
import type { ChannelSummary, MemberInfo } from '../../extensions/channels/daemon/requests.ts'
import { canModerate, isHers, ownerIdNow, ownerNow } from '../../extensions/channels/renderer/ownership.ts'
import { headerOf, memberRows, type MembersAnswer } from '../../extensions/channels/renderer/view-model.ts'
import {
  CHANNEL_MENU_ROW_ID, MEMBER_MENU_ROW_ID, agentNameMenu, channelDetail, channelItem, channelMenu, channelPick, closeDialog, createRow, failedDialog, findChannel, giveFolds, giveItems, inScope, joinItems, joinResultDialog, memberItems, memberMenu, muteDialog, openGroupFolds, pickFolds, PICK, refusedDialog, removeDialog, reopenDialog, renameRow, RENAME_NAME_PICK, takeDialog,
  type AgentChoice,
} from '../../extensions/channels/renderer/texts.ts'

const sum = (over: Partial<ChannelSummary> & { id: string; name: string }): ChannelSummary => ({
  title: over.name, owner: { kind: 'user' }, members: 2, seenByUser: 0, createdAt: '2026-11-23T10:00:00Z', ...over,
})
const OBRA = sum({ id: 'desk_desk-1', name: 'obra', desk: 'desk-1', owner: { kind: 'agent', id: 'a1', name: 'Atrium' }, members: 3 })
const CONF = sum({ id: 'c2', name: 'conferencia', members: 4 })
const OLD = sum({ id: 'c3', name: 'revisao', closed: { at: '2026-11-22T10:00:00Z', by: 'user' } as ChannelSummary['closed'] })
const LIST = [CONF, OLD, OBRA]

test('channelPick: groups in order, featured outside Mesas, linked in Efforts, closed in Encerrados', () => {
  const eff = sum({ id: 'c4', name: 'alfa', linked: true })
  const desk2 = sum({ id: 'd2', name: 'zeta', desk: 'desk-2' })
  const p = channelPick([OLD, eff, desk2, OBRA, CONF], 'all', 'desk-1')
  assert.equal(p.featured!.value, 'desk_desk-1')
  assert.deepEqual(p.items.map(i => [i.value, i.group]), [['c2', 'Conversas'], ['d2', 'Mesas'], ['c4', 'Efforts'], ['c3', 'Encerrados']])
})

test('pickFolds: labels map to ids; unknown label is open and set is a no-op', () => {
  const calls: [string, boolean][] = []
  const f = pickFolds({ isClosed: id => id === 'desk', set: (id, c) => { calls.push([id, c]) }, onDidChange: () => ({ dispose() {} }) })
  assert.equal(f.closed('Mesas'), true)
  assert.equal(f.closed('Conversas'), false)
  assert.equal(f.closed('Outro'), false)
  f.set('Efforts', true)
  f.set('Outro', true)
  assert.deepEqual(calls, [['effort', true]])
})

test('openGroupFolds: Encerrados starts open and nothing is kept', () => {
  const a = openGroupFolds()
  assert.equal(a.isClosed('closed'), false)
  a.set('closed', true)
  assert.equal(a.isClosed('closed'), true)
  assert.equal(openGroupFolds().isClosed('closed'), false)
})

test('joinResultDialog: tells who came in and who did not, each refusal in plain words', () => {
  const d = joinResultDialog([{ name: 'ana' }, { name: 'bia', code: 'removed' }, { name: 'caio', code: 'unknown-agent' }])
  assert.equal(d.title, 'Chamar agentes')
  assert.equal(d.message, 'Entraram: ana. Não entrou: bia (Esse agente foi tirado do canal e só volta se for chamado de novo); caio (Esse agente não existe mais).')
  const none = joinResultDialog([{ name: 'bia', code: 'closed' }, { name: 'caio', code: 'closed' }])
  assert.equal(none.message, 'Não entrou: bia (O canal está encerrado); caio (O canal está encerrado).')
})

test('manifest: the commands, category Canais, ids never change', () => {
  const cmds = manifest.contributes!.commands!
  assert.deepEqual(cmds.map(c => c.command), ['channels.open', 'channels.create', 'channels.create-broadcast', 'channels.join', 'channels.remove', 'channels.mute', 'channels.unmute', 'channels.deafen', 'channels.undeafen', 'channels.members', 'channels.close', 'channels.reopen', 'channels.rename', 'channels.give'])
  assert.equal(cmds.find(c => c.command === CMD.deafen)!.title, 'Ensurdecer agente…')
  assert.equal(cmds.find(c => c.command === CMD.undeafen)!.title, 'Devolver a audição…')
  assert.deepEqual(Object.values(CMD).sort(), cmds.map(c => c.command).sort())
  assert.ok(cmds.every(c => c.category === 'Canais' && c.icon !== '' && c.title !== ''))
  assert.equal(cmds.find(c => c.command === CMD.rename)!.title, 'Renomear canal')
})

test('rename: the picker row of the new name says what it does and warns of a bad name', () => {
  assert.equal(renameRow('   '), undefined)
  assert.deepEqual([renameRow('#nova')!.value, renameRow('#nova')!.label, renameRow('nova')!.detail], ['nova', 'Renomear para #nova', undefined])
  assert.ok(renameRow('Nova Sala')!.detail)
  assert.equal(RENAME_NAME_PICK('obra').title, 'Novo nome de #obra')
  assert.equal(failedDialog('Renomear canal', 'name-taken').message, 'Já há um canal aberto com esse nome.')
})

test('argOf: a text is the channel; an object keeps only the texts it knows', () => {
  assert.deepEqual(argOf('obra'), { channel: 'obra' })
  assert.deepEqual(argOf(''), {})
  assert.deepEqual(argOf(undefined), {})
  assert.deepEqual(argOf({ channel: 'c1', agent: 's1', confirmed: true, junk: 1 }), { channel: 'c1', agent: 's1', confirmed: true })
  assert.deepEqual(argOf({ channel: 5, agent: '' }), {})
})

test('channelPick: the desk\'s channel on top, the open ones, then the closed ones apart; the scope decides who is listed', () => {
  const all = channelPick(LIST, 'all', 'desk-1')
  assert.equal(all.featured!.value, 'desk_desk-1')
  assert.deepEqual(all.items.map(i => [i.value, i.group]), [['c2', 'Conversas'], ['c3', 'Encerrados']])
  const open = channelPick(LIST, 'open', 'desk-1')
  assert.deepEqual(open.items.map(i => i.value), ['c2'])
  assert.equal(open.featured!.label, '#obra')
  // Another desk, or none: nothing is featured.
  assert.equal(channelPick(LIST, 'open', 'desk-2').featured, undefined)
  assert.equal(channelPick(LIST, 'open', undefined).featured, undefined)
  // Close lists common open channels only (C17); reopen only common closed ones.
  assert.deepEqual(channelPick(LIST, 'common-open', 'desk-1'), { items: [{ ...channelPick(LIST, 'all', undefined).items[0]! }] })
  assert.deepEqual(inScope(LIST, 'closed').map(c => c.id), ['c3'])
  // A closed desk channel is not featured.
  const gone = { ...OBRA, closed: OLD.closed }
  assert.equal(channelPick([gone], 'all', 'desk-1').featured, undefined)
})

test('channelPick with stars: Favoritos first, the desk\'s channel featured above and not repeated, closed ones stay in Encerrados', () => {
  const zeta = sum({ id: 'z', name: 'zeta', starred: true })
  const beta = sum({ id: 'b', name: 'beta', starred: true, linked: true })
  const deskStar = { ...OBRA, starred: true as const }
  const oldStar = { ...OLD, starred: true as const }
  const p = channelPick([CONF, zeta, beta, deskStar, oldStar, OLD], 'all', 'desk-1')
  assert.equal(p.featured!.value, 'desk_desk-1')
  assert.deepEqual(p.items.map(i => [i.value, i.group]), [['b', 'Favoritos'], ['z', 'Favoritos'], ['c2', 'Conversas'], ['c3', 'Encerrados'], ['c3', 'Encerrados']])
  assert.ok(!p.items.some(i => i.value === 'desk_desk-1'), 'not repeated in Favoritos')
  // "Reabrir": only closed channels, so only Encerrados, starred or not.
  const reopen = channelPick([CONF, zeta, oldStar, OLD], 'closed', 'desk-1')
  assert.deepEqual([...new Set(reopen.items.map(i => i.group))], ['Encerrados'])
})

test('menu row ids: every row of the channel and member menus has a "channels.<verb>" id, unique within a menu; toggles keep one id', () => {
  const rowIds = (m: (ReturnType<typeof channelMenu>[number] | ReturnType<typeof memberMenu>[number])[], map: Record<string, string>): string[] =>
    m.flatMap(e => (e === 'sep' || 'heading' in e ? [] : [map[e.id]!]))
  for (const id of [...Object.values(CHANNEL_MENU_ROW_ID), ...Object.values(MEMBER_MENU_ROW_ID)]) assert.match(id, /^channels.[a-z]+(-[a-z]+)*$/)
  for (const c of [CONF, OLD, OBRA]) {
    const ids = rowIds(channelMenu(c, { channel: c, members: [], removed: [] }, { membersOpen: true, star: { on: true } }), CHANNEL_MENU_ROW_ID)
    assert.equal(new Set(ids).size, ids.length)
  }
  // A broadcast has no members: the poll row follows the target.
  const all = { ...CONF, kind: 'broadcast' as const }
  const poll = (reachesNobody: boolean) => channelMenu(all, { channel: all, members: [], removed: [] }, { reachesNobody }).find((e): e is Extract<typeof e, { id: string }> => e !== 'sep' && 'id' in e && e.id === 'poll')!
  assert.equal(poll(false).disabled, undefined)
  assert.equal(poll(true).disabled, true)
  assert.equal(MEMBER_MENU_ROW_ID.mute, MEMBER_MENU_ROW_ID.unmute)
  for (const muted of [false, true]) {
    const ids = rowIds(memberMenu({ name: 'x', owner: false, muted, fromDesk: false }), MEMBER_MENU_ROW_ID)
    assert.equal(new Set(ids).size, ids.length)
  }
  assert.equal(CHANNEL_MENU_ROW_ID.close, CMD.close)
  assert.equal(CHANNEL_MENU_ROW_ID.reopen, CMD.reopen)
})

test('channelMenu: the star row only where the host can star, by the current state, in open, closed and desk channels', () => {
  const ids = (m: ReturnType<typeof channelMenu>): string[] => m.flatMap(e => (e === 'sep' || 'heading' in e ? [] : [e.id]))
  const star = (m: ReturnType<typeof channelMenu>): { label: string; icon: string } | undefined => m.find((e): e is Extract<typeof e, { id: string }> => e !== 'sep' && 'id' in e && e.id === 'star')
  const ans = (c: ChannelSummary): MembersAnswer => ({ channel: c, members: [], removed: [] })
  // No act from the host: no row.
  assert.ok(!ids(channelMenu(CONF, ans(CONF))).includes('star'))
  const off = star(channelMenu(CONF, ans(CONF), { membersOpen: false, star: { on: false } }))!
  assert.deepEqual([off.label, off.icon], ['Pôr nos favoritos', 'star'])
  const on = star(channelMenu(CONF, ans(CONF), { membersOpen: false, star: { on: true } }))!
  assert.deepEqual([on.label, on.icon], ['Tirar dos favoritos', 'star-fill'])
  assert.deepEqual(ids(channelMenu(CONF, ans(CONF), { membersOpen: false, star: { on: false } })).slice(0, 5), ['join', 'members', 'toEnd', 'find', 'star'])
  assert.ok(star(channelMenu(OLD, ans(OLD), { membersOpen: false, star: { on: true } })), 'a closed channel keeps its row')
  assert.ok(star(channelMenu(OBRA, ans(OBRA), { membersOpen: false, star: { on: false } })), 'the desk\'s channel too')
})

test('refusedDialog: a refusal already in words is the dialog\'s message', () => {
  const d = refusedDialog('Favoritar canal', 'Esse canal não existe mais.')
  assert.deepEqual([d.title, d.message, d.choices[0]!.id], ['Favoritar canal', 'Esse canal não existe mais.', 'ok'])
})

test('channelDetail: the members\' count and the owner; the desk channel and the closed one say so', () => {
  assert.equal(channelDetail(CONF), '5 membros · dono: Você')
  assert.equal(channelDetail(OBRA), 'canal da mesa · 4 membros · dono: Atrium')
  assert.equal(channelDetail(OLD), 'encerrado · só leitura')
  assert.equal(channelDetail({ ...CONF, members: 1 }), '2 membros · dono: Você')
})

test('findChannel: by id, or by the name with or without #, the open one first', () => {
  const dup = [sum({ id: 'x1', name: 'obra', closed: OLD.closed }), sum({ id: 'x2', name: 'obra' })]
  assert.equal(findChannel(LIST, 'c2')?.name, 'conferencia')
  assert.equal(findChannel(LIST, '#conferencia')?.id, 'c2')
  assert.equal(findChannel(dup, 'obra')?.id, 'x2')
  assert.equal(findChannel(LIST, 'nada'), undefined)
})

const agent = (slotId: string, name: string, deskId: string | undefined, alive = true): AgentChoice => ({
  slotId, kind: 'claude', name, alive, ...(deskId !== undefined ? { deskId, deskTitle: deskId === 'desk-1' ? 'obra' : 'geral' } : {}),
})

test('joinItems: the active desk first, the other desks, the drawer, the stopped last; members never listed', () => {
  const items = joinItems([
    agent('s1', 'conferente', 'desk-2'), agent('s2', 'bancada', 'desk-1'), agent('s3', 'dentro', 'desk-1'),
    agent('s4', 'parado', 'desk-1', false), agent('s5', 'gaveta', undefined),
  ], new Set(['s3']), 'desk-1')
  assert.deepEqual(items.map(i => [i.value, i.label, i.group]), [
    ['s2', 'bancada · claude', 'Nesta mesa · obra'], ['s1', 'conferente · claude', 'Mesa · geral'],
    ['s5', 'gaveta · claude', 'Gaveta e blocos'], ['s4', 'parado · claude', 'Parados'],
  ])
  assert.equal(items[0]!.letter, 'B')
  assert.equal('detail' in items[0]!, false, 'nothing to say: no detail')
  assert.equal(items[3]!.detail, 'parado')
})

test('joinItems: removed, stopped and sleeping-desk marks; the sleeping desk\'s agents go last, in the queue\'s order', () => {
  const ctx = { removed: new Set(['s1', 's6']), desks: [{ id: 'desk-1', asleep: false }, { id: 'desk-2', asleep: true }, { id: 'desk-3', asleep: false }] }
  const items = joinItems([
    agent('s6', 'parado-tirado', 'desk-3', false), agent('s5', 'dorme', 'desk-2'), agent('s1', 'leitor', 'desk-3'),
    agent('s2', 'bancada', 'desk-1'), agent('s7', 'dorme-parado', 'desk-2', false),
  ], new Set(), 'desk-1', undefined, ctx)
  assert.deepEqual(items.map(i => [i.value, i.group, i.detail]), [
    ['s2', 'Nesta mesa · obra', undefined],
    ['s1', 'Mesa · geral', 'tirado deste canal'],
    ['s5', 'Parados', 'mesa hibernando'],
    ['s7', 'Parados', 'parado · mesa hibernando'],
    ['s6', 'Parados', 'tirado deste canal · parado'],
  ])
  assert.deepEqual(joinItems([], new Set(), 'desk-1'), [])
})

test('joinItems: state of a hibernated pane (desk awake), of a pane of a sleeping desk, and of the others; none for a stopped one or one no pane shows', () => {
  const ctx = {
    desks: [{ id: 'desk-1', asleep: false }, { id: 'desk-2', asleep: true }],
    panes: new Map([
      ['s1', { asleep: true }], ['s2', { busy: true }], ['s3', { attention: 'waiting' as const }], ['s4', {}],
      ['s5', {}], ['s6', { exited: true }],
    ]),
  }
  const items = joinItems([
    agent('s1', 'guia-dormindo', 'desk-1', false), agent('s2', 'ocupado', 'desk-1'), agent('s3', 'espera', 'desk-1'), agent('s4', 'livre', 'desk-1'),
    agent('s5', 'da-mesa-dormindo', 'desk-2'), agent('s6', 'encerrado', 'desk-1', false), { slotId: 's7', kind: 'claude', name: 'solto', alive: true, placed: false },
  ], new Set(), 'desk-1', undefined, ctx)
  const by = Object.fromEntries(items.map(i => [i.value, i.state]))
  assert.deepEqual(by, { s1: 'asleep', s2: 'busy', s3: 'waiting', s4: 'idle', s5: 'asleep', s6: undefined, s7: undefined })
  assert.equal('state' in items.find(i => i.value === 's6')!, false)
  assert.equal(joinItems([agent('s1', 'a', 'desk-1')], new Set(), 'desk-1')[0]!.state, undefined, 'no tree facts: no state')
})

test('joinItems: a live agent with no pane goes to "Sem mesa" after the drawer and before the stopped, marked "sem mesa"', () => {
  const loose = (slotId: string, name: string): AgentChoice => ({ slotId, kind: 'claude', name, alive: true, placed: false })
  const items = joinItems([
    loose('l1', 'solto'), agent('s4', 'parado', 'desk-1', false), agent('s5', 'gaveta', undefined), agent('s2', 'bancada', 'desk-1'), loose('l2', 'outro'),
  ], new Set(), 'desk-1')
  assert.deepEqual(items.map(i => [i.value, i.group, i.detail]), [
    ['s2', 'Nesta mesa · obra', undefined], ['s5', 'Gaveta e blocos', undefined],
    ['l2', 'Sem mesa', 'sem mesa'], ['l1', 'Sem mesa', 'sem mesa'], ['s4', 'Parados', 'parado'],
  ])
})

test('memberMenu: a member with no pane has "Espiar" first and no "Ir para a guia"', () => {
  const ids = (m: ReturnType<typeof memberMenu>): string[] => m.map(e => (e === 'sep' ? '-' : 'heading' in e ? `# ${e.heading}` : e.id))
  assert.deepEqual(ids(memberMenu({ name: 'x', owner: false, muted: false, fromDesk: false, noDesk: true })), ['# x', 'peek', 'identity', '-', 'talk', 'mute', 'remove'])
  assert.deepEqual(ids(agentNameMenu('x', true)), ['# x', 'peek', 'identity', '-', 'copy'])
})

test('PICK.agentJoin: the empty texts tell nobody outside the channel from no agent pane at all', () => {
  assert.equal(PICK.agentJoin('obra').empty, 'Nenhum agente fora do canal.')
  assert.equal(PICK.agentJoin('obra', true).empty, 'Não há guia de agente aberta. Abra um agente numa mesa e ele aparece aqui.')
  assert.equal(PICK.agentJoin('obra').title, 'Chamar para #obra')
})

test('memberItems: the owner first; mute offers the ones who speak, unmute the muted, remove everyone', () => {
  const m = (id: string, name: string, muted: boolean, by = 'user'): MemberInfo => ({ id, name, muted, since: '', by, alive: true, path: 'inside' })
  const members = [m('b', 'bancada', true), m('a', 'Atrium', false, 'desk'), m('c', 'conferente', false)]
  assert.deepEqual(memberItems(members, 'a', 'remove').map(i => i.value), ['a', 'b', 'c'])
  assert.deepEqual(memberItems(members, 'a', 'mute').map(i => i.value), ['a', 'c'])
  assert.deepEqual(memberItems(members, 'a', 'unmute').map(i => i.value), ['b'])
  assert.equal(memberItems(members, 'a', 'remove')[0]!.detail, 'dono · da mesa')
  assert.equal(memberItems(members, 'a', 'remove')[1]!.detail, 'calado')
})

test('agent rows carry the engine: the join list from the pane\'s kind, the member list from the reader (none when it does not know)', () => {
  const join = joinItems([agent('s1', 'conferente', 'desk-1')], new Set(), 'desk-1')
  assert.equal(join[0]!.engine, agent('s1', 'conferente', 'desk-1').kind)
  const m = (id: string, name: string): MemberInfo => ({ id, name, muted: false, since: '', by: 'user', alive: true, path: 'inside' })
  const rows = memberItems([m('a', 'Atrium'), m('c', 'conferente')], 'a', 'remove', undefined, id => (id === 'a' ? 'soul' : undefined))
  assert.equal(rows[0]!.engine, 'soul')
  assert.equal('engine' in rows[1]!, false)
  // What each one is: declared, or told by the id.
  const kinds = memberItems([m('a', 'A'), m('being-b', 'B'), { ...m('being-c', 'C'), type: 'agent' }], undefined, 'remove')
  assert.deepEqual(kinds.map(i => i.type), ['agent', 'soul', 'agent'])
})

test('agent rows carry the emblem the reader gives, and none when it gives none', () => {
  const deploy = { name: 'Deploy', color: 'teal', icon: 'rocket-launch' } as const
  const reader = (id: string) => (id === 's2' || id === 'a' ? deploy : undefined)
  const join = joinItems([agent('s1', 'zelador', 'desk-1'), agent('s2', 'bancada', 'desk-1')], new Set(), 'desk-1', reader)
  assert.deepEqual(join[0]!.emblem, deploy)
  assert.equal('emblem' in join[1]!, false)
  assert.equal('emblem' in joinItems([agent('s2', 'bancada', 'desk-1')], new Set(), 'desk-1')[0]!, false, 'no reader: no emblem')
  const m = (id: string, name: string): MemberInfo => ({ id, name, muted: false, since: '', by: 'user', alive: true, path: 'inside' })
  const rows = memberItems([m('a', 'Atrium'), m('c', 'conferente')], 'a', 'remove', reader)
  assert.deepEqual(rows[0]!.emblem, deploy)
  assert.equal('emblem' in rows[1]!, false)
  // The state rides at the row's right end, as in the join's list; none when the reader says nothing.
  const withState = memberItems([m('a', 'Atrium'), m('c', 'conferente')], 'a', 'remove', undefined, undefined, id => (id === 'a' ? 'busy' : undefined))
  assert.equal(withState[0]!.state, 'busy')
  assert.equal('state' in withState[1]!, false)
  // Channel rows never carry one.
  assert.equal('emblem' in channelItem(sum({ id: 'c9', name: 'obra' })), false)
})

test('the confirmations say the consequence; remove, mute and close are declared situations with one act each', () => {
  const rm = removeDialog({ channel: 'obra', member: 'soul · bancada', fromDesk: true })
  assert.equal(rm.situation, 'channels.remove')
  assert.equal(rm.title, 'Tirar soul · bancada de #obra?')
  assert.match(rm.message!, /recebe um aviso da sala/)
  assert.match(rm.message!, /ou até sair da mesa e voltar/)
  assert.equal(rm.choices[0]!.id, 'remove')
  assert.equal(rm.choices[0]!.tone, 'destructive')
  assert.doesNotMatch(removeDialog({ channel: 'obra', member: 'x', fromDesk: false }).message!, /da mesa/)

  const mu = muteDialog({ channel: 'obra', member: 'soul · bancada', fromDesk: false })
  assert.equal(mu.situation, 'channels.mute')
  assert.match(mu.message!, /continua ouvindo tudo/)
  assert.deepEqual(mu.choices.map(c => c.id), ['mute'])

  const cl = closeDialog({ channel: 'conferencia', members: 4 })
  assert.equal(cl.situation, 'channels.close')
  assert.match(cl.message!, /os 4 membros recebem um aviso/)
  assert.match(closeDialog({ channel: 'x', members: 1 }).message!, /o 1 membro recebe/)
  assert.deepEqual(cl.choices.map(c => c.id), ['close'])
  // With nobody inside there is no "0 membros".
  const cl0 = closeDialog({ channel: 'x', members: 0 }).message!
  assert.equal(cl0, 'Ninguém mais fala nele. A conversa fica guardada e legível; você pode reabrir o canal depois.')
})

test('reopenDialog: says who is told (plural, singular, nobody) and offers one neutral choice', () => {
  const r = reopenDialog({ channel: 'revisao', members: 3 })
  assert.equal(r.situation, 'channels.reopen')
  assert.equal(r.title, 'Reabrir #revisao?')
  assert.equal(r.message, 'Os 3 membros voltam a ouvir e a falar, e recebem um aviso da sala. A conversa continua de onde parou.')
  assert.deepEqual(r.choices.map(c => [c.id, c.label, c.consequence, c.tone]), [['reopen', 'Reabrir canal', '#revisao volta a aceitar falas.', 'neutral']])
  assert.equal(r.cancelLabel, 'Cancelar')
  assert.equal(reopenDialog({ channel: 'x', members: 1 }).message, 'O 1 membro volta a ouvir e a falar, e recebe um aviso da sala. A conversa continua de onde parou.')
  assert.equal(reopenDialog({ channel: 'x', members: 0 }).message, 'O canal volta a aceitar falas. A conversa continua de onde parou.')
})

test('removeDialog: three variants of the consequence (member, owner of a common channel, owner of the desk)', () => {
  const plain = removeDialog({ channel: 'obra', member: 'x', fromDesk: false, isOwner: false, desk: false }).message!
  assert.doesNotMatch(plain, /dono/)
  const own = removeDialog({ channel: 'obra', member: 'Atrium', fromDesk: false, isOwner: true, desk: false }).message!
  assert.match(own, /Ele é o dono deste canal\. Ao sair deixa de ser dono, e o canal passa para você\. Se for chamado de novo, volta como os demais\./)
  const desk = removeDialog({ channel: 'obra', member: 'Atrium', fromDesk: true, isOwner: true, desk: true }).message!
  assert.match(desk, /Ele é o dono da mesa\. O canal segue com você até a mesa trocar de dono\./)
  assert.doesNotMatch(desk, /passa para você/)
})

test('memberMenu: member, muted, owner and desk member; the rows and their order', () => {
  const ids = (m: ReturnType<typeof memberMenu>): string[] => m.map(e => (e === 'sep' ? '-' : 'heading' in e ? `# ${e.heading}` : e.id))
  assert.deepEqual(ids(memberMenu({ name: 'claude · conferente', owner: false, muted: false, fromDesk: false })),
    ['# claude · conferente', 'go', 'peek', 'identity', '-', 'talk', 'mute', 'remove'])
  assert.deepEqual(ids(memberMenu({ name: 'codex · conferência', owner: false, muted: true, fromDesk: false })),
    ['# codex · conferência · calado', 'go', 'peek', 'identity', '-', 'talk', 'unmute', 'remove'])
  // The way to the pane comes first and names its gestures; a name that is no longer a member has only the way and the link.
  const way = memberMenu({ name: 'x', owner: false, muted: false, fromDesk: false }).filter((e): e is Exclude<typeof e, 'sep' | { heading: string }> => e !== 'sep' && 'id' in e)
  assert.deepEqual(way.slice(0, 2).map(e => [e.label, e.hint]), [['Ir para a guia', 'Clique'], ['Espiar', 'Alt+clique']])
  assert.deepEqual(ids(agentNameMenu('claude · conferente')), ['# claude · conferente', 'go', 'peek', 'identity', '-', 'copy'])
  // The identity block (Renomear…, Emblema…, Cor…) is the core's: the menu carries one place for it, which the pane swaps for those rows.
  assert.equal(agentNameMenu('x').filter(e => e !== 'sep' && 'id' in e && e.id === 'identity').length, 1)
  assert.equal((memberMenu({ name: 'Atrium', owner: true, muted: false, fromDesk: true })[0] as { heading: string }).heading, 'Atrium · dono · da mesa')
  const rows = memberMenu({ name: 'soul · bancada', owner: false, muted: false, fromDesk: true })
  const talk = rows.find(e => e !== 'sep' && 'id' in e && e.id === 'talk') as { label: string }
  assert.equal(talk.label, 'Falar com soul · bancada')
  const rm = rows.find(e => e !== 'sep' && 'id' in e && e.id === 'remove') as { danger?: boolean; label: string }
  assert.equal(rm.label, 'Tirar do canal')
  assert.equal(rm.danger, true)
})

test('channelMenu: open channel, with a muted member, desk channel and closed channel; rows and order', () => {
  const ids = (m: ReturnType<typeof channelMenu>): string[] => m.map(e => (e === 'sep' ? '-' : 'heading' in e ? `# ${e.heading}` : e.id))
  const member = (id: string, muted: boolean): MemberInfo => ({ id, name: id, muted, since: '', by: 'user', alive: true, path: 'inside' }) as MemberInfo
  const ans = (c: ChannelSummary, ms: MemberInfo[]): MembersAnswer => ({ channel: c, members: ms, removed: [] })

  // Open, loose, nobody muted: no "Devolver a voz…"; "Encerrar canal…" last.
  const open = ans(CONF, [member('a', false), member('b', false)])
  assert.deepEqual(ids(channelMenu(CONF, open)),
    ['# Dono: Você · 3 membros', 'join', 'members', 'toEnd', 'find', 'mute', 'remove', 'poll', '-', 'link', 'channelLink', 'move', 'rename', 'give', 'closePane', '-', 'close'])
  const close = channelMenu(CONF, open).at(-1) as { label: string; danger?: boolean }
  assert.deepEqual([close.label, close.danger], ['Encerrar canal…', true])

  // With a muted member: the info line counts it and "Devolver a voz…" enters after "Calar agente…".
  const muted = ans(CONF, [member('a', false), member('b', true)])
  const withMuted = channelMenu(CONF, muted, { membersOpen: true })
  assert.equal((withMuted[0] as { heading: string }).heading, 'Dono: Você · 3 membros · 1 calado')
  assert.deepEqual(ids(withMuted).slice(5, 8), ['mute', 'unmute', 'remove'])
  assert.equal((withMuted.find(e => e !== 'sep' && 'id' in e && e.id === 'unmute') as { label: string }).label, 'Devolver a voz…')
  assert.equal((withMuted.find(e => e !== 'sep' && 'id' in e && e.id === 'members') as { checked?: boolean }).checked, true)

  // The desk's channel: no "Encerrar" and no "Reabrir"; the second line says it follows the desk.
  const desk = channelMenu(OBRA, ans(OBRA, [member('a', false)]))
  assert.ok(ids(desk).includes('rename'), 'a desk channel is renamed too')
  assert.ok(!ids(desk).includes('give'), 'a desk channel is never given by hand')
  assert.equal((desk[0] as { heading: string }).heading, 'Dono: Atrium · 2 membros')
  assert.match((desk[1] as { heading: string }).heading, /^canal da mesa · segue a mesa/)
  assert.ok(!ids(desk).includes('close') && !ids(desk).includes('reopen'))
  const deskClosed = channelMenu({ ...OBRA, closed: OLD.closed }, ans({ ...OBRA, closed: OLD.closed }, []))
  assert.ok(!ids(deskClosed).includes('close') && !ids(deskClosed).includes('reopen'))

  // Closed loose channel: the gestures go, reading stays, "Reabrir canal" takes the last place.
  const closed = channelMenu(OLD, ans(OLD, [member('a', true)]))
  assert.deepEqual(ids(closed), ['# Dono: Você · 2 membros · 1 calado', '# encerrado', 'members', 'toEnd', 'find', '-', 'link', 'channelLink', 'move', 'closePane', '-', 'reopen'])

  // Empty open channel: nothing to mute or take out (disabled); "Membros" stays (it is a pin of the bar, and a pin does not come and go).
  const empty = channelMenu(CONF, ans(CONF, []))
  assert.ok(ids(empty).includes('members'))
  assert.equal((empty.find(e => e !== 'sep' && 'id' in e && e.id === 'remove') as { disabled?: boolean }).disabled, true)
})

test('createRow: the typed text makes the row "Criar #nome"; the rule shows while it is not a name; nothing for blank text', () => {
  assert.deepEqual(createRow('sala-nova'), { value: 'sala-nova', label: 'Criar #sala-nova', icon: 'chats-circle' })
  assert.equal(createRow('  #sala  ')!.value, 'sala', 'trimmed, one leading # dropped')
  assert.equal(createRow('  '), undefined)
  assert.equal(createRow('#'), undefined)
  const bad = createRow('Nova Sala!')!
  assert.equal(bad.value, 'Nova Sala!', 'the daemon judges: it goes as typed')
  assert.match(bad.detail!, /minúsculas, números e hífen/)
  assert.equal(createRow('a'.repeat(41))!.detail !== undefined, true)
  assert.equal(createRow('#16')!.detail, 'Um canal não pode ter só números no nome: #16 é a issue 16.')
  assert.equal(renameRow('16')!.detail, createRow('16')!.detail)
})

test('failedDialog: the daemon\'s own message is told with the words', () => {
  assert.match(failedDialog('Criar canal', 'bad-name', 'recusado: bad-name').message!, /letras minúsculas.*O tetherd respondeu: recusado: bad-name/)
  assert.doesNotMatch(failedDialog('Criar canal', 'bad-name').message!, /tetherd respondeu/)
  const digits = createRow('16')!.detail!
  assert.equal(failedDialog('Criar canal', 'bad-name', digits).message, digits, 'digits alone: that reason, and only it')
})

test('failedDialog: a refusal in plain words, an unknown code still says something', () => {
  assert.match(failedDialog('Encerrar canal', 'desk').message!, /segue a mesa/)
  assert.match(failedDialog('Chamar agente', 'removed').message!, /foi tirado do canal/)
  assert.match(failedDialog('Chamar agente', 'weird').message!, /\(weird\)/)
  assert.equal(failedDialog('x', 'closed').choices[0]!.id, 'ok')
})

test('giveItems: Você, then "No canal" (members, no owner), then "Outros agentes" with the desk in the row', () => {
  const agents = [
    agent('s1', 'dono', 'desk-1'), agent('s2', 'membro', 'desk-2'), agent('s3', 'fora', 'desk-1'), agent('s4', 'parado', 'desk-2', false),
  ]
  const items = giveItems(agents, new Set(['s1', 's2']), 's1', 'desk-1')
  assert.deepEqual(items.map(i => [i.value, i.group, i.detail]), [
    ['user', undefined, 'a pessoa retoma o canal'],
    ['s2', 'No canal', undefined],
    ['s3', 'Outros agentes', 'Nesta mesa · obra'],
    ['s4', 'Outros agentes', 'parado'],
  ])
  assert.deepEqual(items.map(i => i.type), ['human', undefined, undefined, undefined], 'her row is the person')
  assert.equal(giveItems(agents, new Set(['s1']), undefined, 'desk-1')[0]!.value, 's1', 'no owner agent: no Você row, members lead')
})

test('giveItems: a being outside the channel is in its own open group with whether it is connected; a member is with the members', () => {
  const being = (slotId: string, name: string, online: boolean) => ({ slotId, kind: '', name, alive: true, type: 'soul' as const, online })
  const items = giveItems([agent('s3', 'fora', 'desk-1'), being('being-nic', 'Nic', false), being('being-kai', 'Kai', true)], new Set(['being-kai']), undefined, 'desk-1')
  assert.deepEqual(items.map(i => [i.value, i.label, i.group, i.type, i.engine, i.detail]), [
    ['being-kai', 'Kai', 'No canal', 'soul', undefined, 'no ar'],
    ['being-nic', 'Nic', 'Almas', 'soul', undefined, 'fora do ar'],
    ['s3', items[2]!.label, 'Outros agentes', undefined, 'claude', 'Nesta mesa · obra'],
  ])
})

test('giveFolds: only "Outros agentes" folds, starts folded, and the choice is kept', () => {
  const mem = new Map<string, string>()
  const store = () => ({ getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) } })
  const f = giveFolds(store)
  assert.equal(f.closed('No canal'), false)
  assert.equal(f.closed('Outros agentes'), true)
  f.set('No canal', true)
  assert.equal(f.closed('No canal'), false)
  f.set('Outros agentes', false)
  assert.equal(giveFolds(store).closed('Outros agentes'), false, 'kept')
  f.set('Outros agentes', true)
  assert.equal(giveFolds(store).closed('Outros agentes'), true)
})

test('channelPick joinable: a broadcast is never offered to call an agent into', () => {
  const room = sum({ id: 'b1', name: 'todos', kind: 'broadcast' })
  const p = channelPick([...LIST, room], 'joinable', 'desk-1')
  assert.deepEqual([p.featured!.value, ...p.items.map(i => i.value)], ['desk_desk-1', 'c2'])
})

// ---- a channel of another: the person commands it as she does hers; only giving it is not there, and she may take it ----

const THEIRS = sum({ id: 't1', name: 'alheia', owner: { kind: 'agent', id: 'a1', name: 'Atrium' } })
const THEIRS_CLOSED: ChannelSummary = { ...THEIRS, id: 't2', closed: OLD.closed }
/** The agent owner left: the channel is the person's, also when the agent comes back as a member. */
const LEFT: ChannelSummary = { ...THEIRS, id: 't3', ownerEnded: { at: '2026-11-22T10:00:00Z', name: 'Atrium', why: 'left' } }

test('ownership: hers where no agent owns it, in every desk channel and once the agent owner left', () => {
  assert.deepEqual([CONF, OLD, OBRA, THEIRS, THEIRS_CLOSED, LEFT].map(isHers), [true, true, true, false, false, true])
  assert.ok([CONF, OLD, OBRA, THEIRS, THEIRS_CLOSED, LEFT].every(canModerate), 'and she commands every one')
  assert.ok(canModerate({ ...THEIRS, person: { state: 'removed', by: 'a1' } } as ChannelSummary), 'removed from it too')
  assert.deepEqual(ownerNow(LEFT), { kind: 'user' })
  assert.deepEqual([THEIRS, LEFT, { ...THEIRS, owner: { kind: 'user' as const }, createdAt: '' }].map(ownerIdNow), ['a1', null, undefined], 'a summary with no date was filled in: its owner is not known')
  const a1 = { id: 'a1', name: 'Atrium', muted: false, since: '', by: 'user', alive: true, path: 'inside' } as MemberInfo
  const back: MembersAnswer = { channel: LEFT, members: [a1], removed: [] }
  assert.equal(memberRows(back)[0]!.role, '')
  assert.equal(headerOf(back).ownerName, 'Você')
})

test('channelMenu: a channel of another offers to take it and every row of command but giving it, open or closed', () => {
  const ids = (c: ChannelSummary, view: Parameters<typeof channelMenu>[2] = {}): string[] => channelMenu(c, { channel: c, members: [], removed: [] }, { membersOpen: true, ...view }).flatMap(e => (e === 'sep' || 'heading' in e ? [] : [e.id]))
  assert.deepEqual(ids(THEIRS), ['take', 'join', 'members', 'toEnd', 'find', 'mute', 'remove', 'poll', 'link', 'channelLink', 'move', 'rename', 'closePane', 'close'])
  assert.deepEqual(ids(THEIRS_CLOSED), ['take', 'members', 'toEnd', 'find', 'link', 'channelLink', 'move', 'closePane', 'reopen'])
  assert.deepEqual(ids(THEIRS, { ownerUnknown: true }), ['members', 'toEnd', 'find', 'poll', 'link', 'channelLink', 'move', 'closePane'], 'nobody said whose it is')
  assert.ok(ids(CONF).includes('give'), 'hers is given')
  for (const c of [CONF, OLD, OBRA, LEFT]) assert.ok(!ids(c).includes('take'), c.id)
})

test('memberMenu: where she does not command, the member keeps the ways to it and no row of command; without a voice, no "Falar com"', () => {
  const m = { name: 'x', owner: false, muted: true, fromDesk: false, canDeafen: true, interrupt: true }
  const ids = (over: Partial<Parameters<typeof memberMenu>[0]>): string[] => memberMenu({ ...m, ...over }).flatMap(e => (e === 'sep' || 'heading' in e ? [] : [e.id]))
  assert.deepEqual(ids({ powerless: true, give: true }), ['go', 'peek', 'identity', 'talk', 'interrupt'])
  assert.deepEqual(ids({ voiceless: true }), ['go', 'peek', 'identity', 'interrupt', 'unmute', 'deafen', 'remove'], 'in a channel of another, muted there: she still commands')
})

test('the pickers of the gestures list every channel she commands, of another too; "Dar canal" lists only hers', () => {
  const all = [CONF, THEIRS, THEIRS_CLOSED, LEFT]
  assert.deepEqual(inScope(all, 'all').length, 4)
  for (const scope of ['open', 'common-open', 'joinable'] as const) assert.deepEqual(inScope(all, scope).map(c => c.id), ['c2', 't1', 't3'], scope)
  assert.deepEqual(inScope(all, 'closed').map(c => c.id), ['t2'])
  assert.deepEqual(inScope([...all, OBRA], 'givable').map(c => c.id), ['c2', 't3'])
})

test('takeDialog: says what changes, who goes on as a member, and that a closed channel stays closed', () => {
  const d = takeDialog({ channel: 'alheia', owner: 'Atrium', closed: false })
  assert.equal(d.message, 'O canal passa a ser seu. Atrium deixa de ser dono e continua como membro.')
  assert.deepEqual(d.choices.map(c => c.id), ['take'])
  assert.match(takeDialog({ channel: 'alheia', owner: 'Atrium', closed: true }).choices[0]!.consequence, /continua encerrado/)
})

test('no refusal sends her to own the channel first', () => {
  for (const code of ['not-owner', 'muted', 'person']) assert.doesNotMatch(failedDialog('x', code).message!, /dono/, code)
})
