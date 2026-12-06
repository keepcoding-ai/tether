// The desk-pill and tab menus aimed at a target for a manager (app/renderer/manager-menu-rules.ts): the same rows, reshaped
// by rule; with nothing asked of them, exactly the menus of today. The rules tell rows apart by id (the fixtures carry the
// ids main.ts gives them); the label counts only for a row without an id of its own, or with one derived from its label.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DESK_PLACE_LABEL, EMBLEM_LABEL, HUE_LABEL, GO_DESK_LABEL, GO_PANE_LABEL, WAKE_DESK_LABEL, WAKE_PANE_LABEL,
  AGENT_BLOCK, OWNER_BLOCK, PANE_BLOCK, managerDeskItems, managerDeskTail, managerGroupedEntries, managerPaneEntries,
} from '../../app/renderer/manager-menu-rules.ts'
import { withExtRowIds } from '../../app/renderer/menu-row-ids.ts'

type Item = { id?: string; label: string; pin?: 'primary'; children?: E[]; by?: string }
type E = Item | 'sep'
const SEP = 'sep' as E
const labelOf = (e: E): string | undefined => (e === 'sep' ? undefined : e.label)
const itemOf = (e: E): Item | undefined => (e === 'sep' ? undefined : e)
const labels = (es: readonly E[]): string[] => es.map(e => (e === 'sep' ? '—' : e.children ? `${e.label} › ${labels(e.children).join(' | ')}` : e.label))
const it = (label: string, extra: Partial<Item> = {}): Item => ({ label, ...extra })
/** A core row: its id and label, as main.ts builds it. */
const row = (id: string, label: string, extra: Partial<Item> = {}): Item => ({ id, label, ...extra })
const place = (children: E[]): E => ({ label: DESK_PLACE_LABEL, children })

/** The pill menu's items of a middle desk of four, awake (main.ts deskMenuEntries). */
const DESK = (): E[] => [
  row('desk.rename', 'Renomear'), row('desk.color', 'Cor…'), row('desk.new-before', 'Nova mesa antes'), row('desk.new', 'Nova mesa depois'),
  row('desk.move-left', 'Mover para a esquerda'), row('desk.move-right', 'Mover para a direita'), row('desk.move-first', 'Mover para o início'), row('desk.move-last', 'Mover para o fim'),
  row('desk.hibernate', 'Hibernar mesa'), row('desk.close', 'Fechar mesa…'),
]

describe('managerDeskItems', () => {
  test('the four move rows go under one submenu where the first was; the rest stays in order', () => {
    assert.deepEqual(labels(managerDeskItems(DESK(), { place }, itemOf)), [
      'Renomear', 'Cor…', 'Nova mesa antes', 'Nova mesa depois',
      'Mudar de lugar › Mover para a esquerda | Mover para a direita | Mover para o início | Mover para o fim',
      'Hibernar mesa', 'Fechar mesa…',
    ])
  })

  test('only the move rows the desk has; none: no submenu', () => {
    const first = DESK().filter(e => !['Mover para a esquerda', 'Mover para o início'].includes(labelOf(e) ?? ''))
    assert.deepEqual(labels(managerDeskItems(first, { place }, itemOf))[4], 'Mudar de lugar › Mover para a direita | Mover para o fim')
    const lone = DESK().filter(e => !(labelOf(e) ?? '').startsWith('Mover'))
    assert.ok(!labels(managerDeskItems(lone, { place }, itemOf)).some(l => l.startsWith(DESK_PLACE_LABEL)))
  })

  test('rename: the caller\'s row replaces the pill\'s, in its place', () => {
    const out = managerDeskItems(DESK(), { place, rename: row('desk.rename', 'Renomear', { by: 'manager' }) }, itemOf)
    assert.equal((out[0] as Item).by, 'manager')
    assert.equal(out.filter(e => labelOf(e) === 'Renomear').length, 1)
  })

  test('a sleeping desk: "Despertar mesa" before "Fechar mesa…" (the pill menu has no "Hibernar mesa" then)', () => {
    const asleep = DESK().filter(e => labelOf(e) !== 'Hibernar mesa')
    const out = labels(managerDeskItems(asleep, { place, wake: row('desk.wake', WAKE_DESK_LABEL) }, itemOf))
    assert.deepEqual(out.slice(-2), [WAKE_DESK_LABEL, 'Fechar mesa…'])
    const alone = labels(managerDeskItems([row('desk.rename', 'Renomear')], { place, wake: row('desk.wake', WAKE_DESK_LABEL) }, itemOf))
    assert.deepEqual(alone, ['Renomear', WAKE_DESK_LABEL])
  })

  test('the tail: the caller\'s rows, then "Ir até a mesa" alone and last; no extra and no go: as it was', () => {
    const base = [it('Renomear'), SEP, it('Dar a…'), SEP, it('Fechar mesa…')]
    assert.deepEqual(labels(managerDeskTail(base, [], undefined, SEP)), labels(base))
    const out = managerDeskTail(base, [it('Acompanhar #obra aqui')], it(GO_DESK_LABEL, { pin: 'primary' }), SEP)
    assert.deepEqual(labels(out), ['Renomear', '—', 'Dar a…', '—', 'Fechar mesa…', '—', 'Acompanhar #obra aqui', '—', GO_DESK_LABEL])
    assert.deepEqual(labels(managerDeskTail(base, [], it(GO_DESK_LABEL), SEP)).slice(-2), ['—', GO_DESK_LABEL])
    assert.deepEqual(labels(managerDeskTail([...base, SEP], [SEP], undefined, SEP)), labels(base), 'separators never trail nor double')
  })
})

/** A slot pane's own menu (main.ts slotMenuEntries), its primaries already unpinned for the manager. */
const PANE = (): E[] => [
  row('pane.new', 'Novo painel…'), row('pane.duplicate.pane.right', 'Duplicar à direita'), SEP,
  row('pane.rename', 'Renomear…'), row('pane.switch-profile', 'Trocar perfil…'), row('pane.restart', 'Reiniciar agente'), row('pane.mark-unread', 'Marcar como não lida'), SEP,
  row('pane.copy-link', 'Copiar link do painel'), SEP,
  row('pane.close', 'Fechar painel…'),
]
const TOP = (): E[] => [row('tab.focus', 'Focar guia', { pin: 'primary' }), row('tab.close', 'Fechar guia', { pin: 'primary' })]
const full = (more: Partial<{ wake: E; emblem: E; hue: E }> = {}) => ({ go: row('tab.go', GO_PANE_LABEL, { pin: 'primary' }) as E, close: row('tab.close', 'Fechar guia') as E, ...more })

describe('managerPaneEntries', () => {
  test('nothing asked: "Focar guia", "Fechar guia", then the menu, exactly as before', () => {
    assert.deepEqual(labels(managerPaneEntries(PANE(), TOP(), { extra: [] }, SEP, itemOf)), labels([...TOP(), SEP, ...PANE()]))
  })

  test('rename and extra without goLast: the top stays, the rename row is the caller\'s, its rows at the end', () => {
    const out = managerPaneEntries(PANE(), TOP(), { rename: row('pane.rename', 'Renomear…', { by: 'manager' }), extra: [it('Visão rápida')] }, SEP, itemOf)
    assert.deepEqual(labels(out).slice(0, 2), ['Focar guia', 'Fechar guia'])
    assert.equal((out.find(e => labelOf(e) === 'Renomear…') as Item).by, 'manager')
    assert.deepEqual(labels(out).slice(-2), ['—', 'Visão rápida'])
  })

  test('goLast: "Ir até a guia" last and the only primary; "Focar guia" leaves the top; "Fechar guia" just before it', () => {
    const out = managerPaneEntries(PANE(), TOP(), { extra: [it('Visão rápida')], goLast: full() }, SEP, itemOf)
    const ls = labels(out)
    assert.ok(!ls.includes('Focar guia'))
    assert.equal(ls[0], 'Novo painel…')
    assert.deepEqual(ls.slice(-6), ['Fechar painel…', '—', 'Visão rápida', '—', 'Fechar guia', GO_PANE_LABEL])
    assert.equal(ls.indexOf('Visão rápida') < ls.indexOf(GO_PANE_LABEL), true, 'the caller\'s rows before "Ir até…"')
    assert.deepEqual(out.filter(e => e !== 'sep' && e.pin === 'primary').map(labelOf), [GO_PANE_LABEL])
    assert.equal(ls.filter(l => l === 'Fechar guia').length, 1)
  })

  test('goLast: "Despertar guia" after the name-and-process group, the identity block (name, emblem, colour) together', () => {
    const ls = labels(managerPaneEntries(PANE(), TOP(), { extra: [], goLast: full({ wake: row('tab.wake', WAKE_PANE_LABEL), emblem: row('tab.emblem', EMBLEM_LABEL), hue: row('tab.hue', HUE_LABEL) }) }, SEP, itemOf))
    assert.equal(ls[ls.indexOf('Reiniciar agente') + 1], WAKE_PANE_LABEL)
    // The identity block grows from the rename row, as on the tab (identity-menu-rules.ts withIdentityBlock).
    assert.deepEqual(ls.slice(ls.indexOf('Renomear…'), ls.indexOf('Renomear…') + 3), ['Renomear…', EMBLEM_LABEL, HUE_LABEL])
    assert.equal(ls.filter(l => l === EMBLEM_LABEL).length, 1)
    assert.equal(ls.at(-1), GO_PANE_LABEL)
  })

  test('without groups, the menu of the prancheta and of a plain manager call is the one of before (no block titles)', () => {
    const ls = labels(managerPaneEntries(PANE(), TOP(), { extra: [], goLast: full() }, SEP, itemOf))
    assert.deepEqual(ls, ['Novo painel…', 'Duplicar à direita', '—', 'Renomear…', 'Trocar perfil…', 'Reiniciar agente', 'Marcar como não lida', '—', 'Copiar link do painel', '—', 'Fechar painel…', '—', 'Fechar guia', GO_PANE_LABEL])
  })

  test('goLast on a menu without the name group nor separators: wake first, emblem in a group of its own', () => {
    const ls = labels(managerPaneEntries([it('Recarregar')], TOP(), { extra: [], goLast: full({ wake: row('tab.wake', WAKE_PANE_LABEL), emblem: row('tab.emblem', EMBLEM_LABEL) }) }, SEP, itemOf))
    assert.deepEqual(ls, [WAKE_PANE_LABEL, 'Recarregar', '—', EMBLEM_LABEL, '—', 'Fechar guia', GO_PANE_LABEL])
  })
})

describe('managerGroupedEntries (the Regency\'s menu in blocks)', () => {
  type G = Item | 'sep' | { heading: string }
  const gLabel = (e: G): string | undefined => (e === 'sep' || 'heading' in e ? undefined : e.label)
  const gItem = (e: G): Item | undefined => (e === 'sep' || 'heading' in e ? undefined : e)
  const gText = (es: readonly G[]): string[] => es.map(e => (e === 'sep' ? '—' : 'heading' in e ? `# ${e.heading}` : e.label))
  const groupsOf = (more: Partial<{ agent: string; owner: string; peek: G }> = {}) => ({
    heading: (t: string): G => ({ heading: t }), headingOf: (e: G) => (e !== 'sep' && 'heading' in e ? e.heading : undefined), owner: 'você', ...more,
  })
  /** The slot menu of an agent as the core gives it (main.ts slotMenuEntries), its own rows before the floor. */
  const SLOT = (): G[] => [
    row('pane.new', 'Novo painel…'), row('pane.duplicate.pane.right', 'Duplicar painel à direita'), row('pane.duplicate.pane.below', 'Duplicar painel abaixo'),
    row('pane.new-at-frame-edge', 'Novo painel na borda do quadro…'), row('frame.new', 'Novo quadro…'), 'sep',
    row('pane.rename', 'Renomear…'), row('pane.switch-profile', 'Trocar perfil…'), row('pane.restart', 'Reiniciar agente'), row('pane.hibernate', 'Hibernar guia'), row('pane.mark-unread', 'Marcar como não lido'), 'sep',
    row('pane.details', 'Mostrar barra de status'), row('pane.copy-link', 'Copiar link do painel'), row('pane.copy-folder', 'Copiar pasta'), row('pane.open-folder', 'Abrir pasta no Explorer'), 'sep',
    row('tab.peek', 'Espiar'), row('pane.move', 'Mover…'), 'sep', row('channels.join', 'Chamar para um canal…'), 'sep', row('pane.close', 'Fechar painel…'),
  ]
  const OWNED = (): G[] => [{ heading: 'Comandada por conferente, pela mesa' }, it('Tomar'), it('Pausar conferente nesta guia'), it('Dar esta guia a outro agente…')]
  const fullG = { go: row('tab.go', GO_PANE_LABEL, { pin: 'primary' }) as G, close: row('tab.close', 'Fechar guia') as G, emblem: row('tab.emblem', EMBLEM_LABEL) as G }
  const EXTRA = (): G[] => [it('Falar com bancada'), it('O que bancada tem'), it('Dar uma mesa nova…')]

  test('an agent: three blocks with titles, in order; no frame gestures; one close; "Ir até a guia" last', () => {
    const out = gText(managerGroupedEntries<G>(SLOT(), OWNED(), { extra: EXTRA(), goLast: fullG }, groupsOf({ agent: 'bancada', owner: 'conferente' }), 'sep', gItem))
    assert.deepEqual(out, [
      `# ${AGENT_BLOCK('bancada')}`, 'Falar com bancada', 'O que bancada tem', 'Chamar para um canal…', 'Dar uma mesa nova…', 'Trocar perfil…', 'Reiniciar agente', '—',
      `# ${PANE_BLOCK}`, 'Espiar', 'Renomear…', EMBLEM_LABEL, 'Mover…', 'Hibernar guia', 'Marcar como não lido', 'Copiar link do painel', '—', 'Copiar pasta', 'Abrir pasta no Explorer', '—', 'Fechar guia', '—',
      `# ${OWNER_BLOCK('conferente')}`, 'Tomar', 'Pausar conferente nesta guia', 'Dar esta guia a outro agente…', '—',
      GO_PANE_LABEL,
    ])
  })

  test('the caller\'s "Espiar" replaces the tab\'s; a status line of ownership that says more than the title stays', () => {
    const peek = row('tab.peek', 'Espiar', { by: 'regency' }) as G
    const top: G[] = [{ heading: 'Pausada às 10:00 · conferente não age aqui até você retomar' }, it('Retomar conferente nesta guia')]
    const out = managerGroupedEntries<G>(SLOT(), top, { extra: [], goLast: fullG }, groupsOf({ agent: 'bancada', owner: 'conferente', peek }), 'sep', gItem)
    assert.equal(out.filter(e => gLabel(e) === 'Espiar').length, 1)
    assert.equal((out.find(e => gLabel(e) === 'Espiar') as Item).by, 'regency')
    assert.ok(gText(out).includes('# Pausada às 10:00 · conferente não age aqui até você retomar'))
  })

  test('what the agent owns goes to its block; a plain pane (no agent) has no agent block; no ownership rows: no owner block', () => {
    const top: G[] = [{ heading: 'É dono de 1 mesa (obra)' }, it('Pausar bancada em tudo'), 'sep', it('Dar esta guia a um agente…')]
    const out = gText(managerGroupedEntries<G>(SLOT(), top, { extra: EXTRA(), goLast: fullG }, groupsOf({ agent: 'bancada' }), 'sep', gItem))
    assert.ok(out.indexOf('# É dono de 1 mesa (obra)') < out.indexOf(`# ${PANE_BLOCK}`))
    assert.ok(out.indexOf('Dar esta guia a um agente…') > out.indexOf(`# ${OWNER_BLOCK('você')}`))
    const channel: G[] = [{ heading: 'Dono: Você · 2 membros' }, it('Juntar agente…'), 'sep', it('Copiar link do painel'), it('Mover…'), it('Espiar'), it('Fechar painel'), 'sep', it('Encerrar canal…')]
    const plain = gText(managerGroupedEntries<G>(channel, [], { extra: [], goLast: fullG }, groupsOf(), 'sep', gItem))
    assert.equal(plain[0], `# ${PANE_BLOCK}`)
    assert.ok(!plain.some(l => l.startsWith('# O agente') || l.startsWith('# Quem manda')))
    assert.ok(!plain.includes('Fechar painel'))
    assert.deepEqual(plain.slice(-4), ['—', 'Fechar guia', '—', GO_PANE_LABEL], 'the close in a group of its own, after "Encerrar canal…"')
    assert.ok(plain.includes('Encerrar canal…') && plain.includes('# Dono: Você · 2 membros'))
  })
})
describe('the rules read ids, not labels', () => {
  test('a core row is found by id whatever its label; a row with an id of its own is never taken by its label', () => {
    const desk: E[] = [row('desk.rename', 'Dar nome'), row('desk.move-left', '←'), row('desk.move-right', '→'), row('ext.x', 'Mover para o fim'), row('desk.close', 'Encerrar')]
    const out = managerDeskItems(desk, { place, rename: row('desk.rename', 'Renomear', { by: 'manager' }), wake: row('desk.wake', WAKE_DESK_LABEL) }, itemOf)
    assert.deepEqual(labels(out), ['Renomear', 'Mudar de lugar › ← | →', 'Mover para o fim', WAKE_DESK_LABEL, 'Encerrar'])
  })
  test('an extension row without an id, or with one derived from its label, falls back to the label', () => {
    const [derived] = withExtRowIds([{ icon: 'x', label: 'Chamar para um canal…', run: () => {} }], 'channels', () => {}) as Item[]
    type G = Item | 'sep' | { heading: string }
    const gItem = (e: G): Item | undefined => (e === 'sep' || 'heading' in e ? undefined : e)
    const base: G[] = [row('pane.restart', 'Reiniciar agente'), it('Ver guias do bancada'), derived!, row('browser.reload', 'Falar com alguém')]
    const out = managerGroupedEntries<G>(base, [], { extra: [], goLast: { go: row('tab.go', GO_PANE_LABEL) as G, close: row('tab.close', 'Fechar guia') as G } }, {
      heading: t => ({ heading: t }), headingOf: e => (e !== 'sep' && 'heading' in e ? e.heading : undefined), owner: 'você', agent: 'bancada',
    }, 'sep', gItem)
    const text = out.map(e => (e === 'sep' ? '—' : 'heading' in e ? `# ${e.heading}` : e.label))
    assert.deepEqual(text.slice(0, 4), [`# ${AGENT_BLOCK('bancada')}`, 'Chamar para um canal…', 'Ver guias do bancada', 'Reiniciar agente'])
    assert.ok(text.indexOf('Falar com alguém') > text.indexOf(`# ${PANE_BLOCK}`), 'a declared id outside the agent rows stays in the tab block')
  })
})
