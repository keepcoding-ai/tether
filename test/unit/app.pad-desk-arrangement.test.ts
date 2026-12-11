// A desk's own side bars arrangement ("Arranjo próprio nesta mesa", app/renderer/sidebar-rules.ts):
//   - off (the default, and every new desk): the desk shows the general arrangement and a change there changes the general;
//   - on: the desk copies the general at that moment and keeps its own; changes there touch neither the general nor the
//     other desks; off again drops the copy and the desk shows the general;
//   - switching desks shows the right arrangement, and the same layout object when the look does not change;
//   - order and the pads' content stay of the window;
//   - layout.json round trip: the general one as `sidebars`, a desk's own in its entry (`padArrangement`), system desks too.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  arrangementOf, emptySideBars, generalSideBars, hasOwnArrangement, keepDeskArrangements, loadArrangements, readArrangement, readSideBars,
  reorderPad, sameArrangement, setOwnArrangement, setPadMode, setPadWidth, setWidth, settleArrangements, showDeskArrangement, togglePad, movePad,
  type DeskArrangements, type PadDescriptor, type SideBarsLayout,
} from '../../app/renderer/sidebar-rules.ts'
import { migrateLayout, readSystemDesks } from '../../app/renderer/layout.ts'

const notes: PadDescriptor = { id: 'notes', title: 'Notas', icon: 'note-pencil', defaultSide: 'right', scope: 'global' }
const files: PadDescriptor = { id: 'files', title: 'Arquivos', icon: 'files', defaultSide: 'right', scope: 'global' }
const pads = [notes, files]

/** The window as the SideBars class keeps it: the live layout of the desk shown and the records. */
interface Win { layout: SideBarsLayout; arr: DeskArrangements; shown: string }

function start(layout: SideBarsLayout = emptySideBars(), shown = 'A'): Win {
  const r = loadArrangements(layout, {}, shown)
  return { ...r, shown }
}
const edit = (w: Win, f: (l: SideBarsLayout) => SideBarsLayout): Win => ({ ...w, layout: f(w.layout) })
const go = (w: Win, to: string): Win => { const r = showDeskArrangement(w.arr, w.layout, w.shown, to); return { ...r, shown: to } }
const own = (w: Win, on: boolean): Win => { const r = setOwnArrangement(w.arr, w.layout, w.shown, on); return { ...w, ...r } }

describe('arranjo da prancheta por mesa', () => {
  test('desligado: a mesa usa e muda o geral; as outras acompanham', () => {
    let w = start()
    w = edit(w, l => togglePad(l, pads, 'notes'))
    w = edit(w, l => setPadWidth(l, 'right', 'notes', 500))
    w = go(w, 'B')
    assert.equal(w.layout.right.open, 'notes')
    assert.equal(w.layout.widths?.notes, 500)
    assert.equal(hasOwnArrangement(w.arr, 'A'), false)
  })

  test('mesa nova segue o geral', () => {
    let w = own(start(), true)
    w = edit(w, l => togglePad(l, pads, 'files'))
    w = go(w, 'Nova')
    assert.equal(hasOwnArrangement(w.arr, 'Nova'), false)
    assert.equal(w.layout.right.open, undefined)
    assert.ok(sameArrangement(arrangementOf(w.layout), w.arr.general))
  })

  test('ligar copia o geral naquele instante, e o que muda nela não toca o geral nem as outras', () => {
    let w = edit(start(), l => setWidth(togglePad(l, pads, 'notes'), 'right', 420))
    const before = w.layout
    w = own(w, true)
    assert.equal(w.layout, before, 'ligar não muda o que se vê')
    assert.equal(hasOwnArrangement(w.arr, 'A'), true)
    w = edit(w, l => togglePad(l, pads, 'notes')) // fecha só nesta mesa
    w = edit(w, l => setPadWidth(l, 'right', 'files', 600))
    w = edit(w, l => movePad(l, pads, 'files', 'left'))
    w = edit(w, l => setPadMode(l, pads, 'notes', 'float'))
    w = go(w, 'B')
    assert.equal(w.layout.right.open, 'notes', 'a B segue o geral, com a prancheta aberta')
    assert.equal(w.layout.right.width, 420)
    assert.equal(w.layout.placement.files, undefined)
    assert.equal(w.layout.modes, undefined)
    assert.equal(w.layout.widths, undefined)
    w = go(w, 'A')
    assert.equal(w.layout.placement.files, 'left')
    assert.equal(w.layout.modes?.notes, 'float')
    assert.equal(w.layout.widths?.files, 600)
  })

  test('mudar o geral depois não alcança a mesa personalizada', () => {
    let w = own(start(), true)
    w = go(w, 'B')
    w = edit(w, l => togglePad(l, pads, 'notes'))
    w = go(w, 'A')
    assert.equal(w.layout.right.open, undefined)
    w = go(w, 'C')
    assert.equal(w.layout.right.open, 'notes')
  })

  test('desligar volta a mesa ao geral e descarta a personalização', () => {
    let w = own(start(), true)
    w = edit(w, l => togglePad(l, pads, 'files'))
    w = own(w, false)
    assert.equal(hasOwnArrangement(w.arr, 'A'), false)
    assert.equal(w.layout.right.open, undefined, 'mostra o geral de novo')
    w = own(w, true)
    assert.equal(w.layout.right.open, undefined, 'ligar de novo copia o geral, não a personalização antiga')
  })

  test('ligar ou desligar no mesmo valor não muda nada', () => {
    const w = start()
    const r = setOwnArrangement(w.arr, w.layout, 'A', false)
    assert.equal(r.arr, w.arr)
    assert.equal(r.layout, w.layout)
  })

  test('troca de mesa: o mesmo objeto quando a aparência não muda; o da mesa quando muda', () => {
    let w = edit(start(), l => togglePad(l, pads, 'notes'))
    const l0 = w.layout
    w = go(w, 'B')
    assert.equal(w.layout, l0, 'duas mesas no geral: nada a refazer')
    w = own(w, true)
    w = edit(w, l => togglePad(l, pads, 'notes'))
    const l1 = w.layout
    w = go(w, 'A')
    assert.notEqual(w.layout, l1)
    assert.equal(w.layout.right.open, 'notes')
    w = go(w, 'B')
    assert.equal(w.layout.right.open, undefined)
  })

  test('uma flutuante aberta fica quando a aparência não muda e fecha quando muda', () => {
    let w = edit(start(), l => setPadMode(l, pads, 'files', 'float'))
    w = edit(w, l => togglePad(l, pads, 'files'))
    assert.equal(w.layout.right.float, 'files')
    w = go(w, 'B')
    assert.equal(w.layout.right.float, 'files')
    w = own(w, true)
    w = edit(w, l => setPadWidth(l, 'right', 'notes', 700))
    w = go(w, 'A')
    assert.equal(w.layout.right.float, undefined)
  })

  test('ordem e conteúdo das pranchetas ficam da janela', () => {
    let w = own(start(), true)
    w = edit(w, l => reorderPad({ ...l, pads: { notes: { text: 'oi' } } }, pads, 'right', 'files', 0))
    w = go(w, 'B')
    assert.deepEqual(w.layout.order?.right, ['files', 'notes'])
    assert.deepEqual(w.layout.pads, { notes: { text: 'oi' } })
    const saved = generalSideBars(w.arr, w.layout, w.shown)
    assert.deepEqual(saved.order?.right, ['files', 'notes'])
  })

  test('mesa que some leva o seu arranjo; a que estava na tela não contamina o geral', () => {
    let w = own(start(), true)
    w = edit(w, l => togglePad(l, pads, 'notes'))
    const settled = keepDeskArrangements(settleArrangements(w.arr, w.layout, w.shown), new Set(['B']))
    assert.equal(hasOwnArrangement(settled, 'A'), false)
    const r = showDeskArrangement(settled, w.layout, undefined, 'B')
    assert.equal(r.layout.right.open, undefined)
    assert.equal(r.arr.general.right.open, undefined)
  })

  test('persistência: geral em sidebars, o próprio na entrada da mesa, ida e volta', () => {
    let w = edit(start(), l => setWidth(l, 'left', 300))
    w = own(w, true)
    w = edit(w, l => togglePad(setPadWidth(l, 'right', 'notes', 640), pads, 'notes'))
    w = go(w, 'B')
    // What layoutJSON writes: the general side bars and the desk's own record, through a JSON trip.
    const general = generalSideBars(w.arr, w.layout, w.shown)
    const deskA = settleArrangements(w.arr, w.layout, w.shown).own.A
    const file = JSON.parse(JSON.stringify({ sidebars: general, desks: [{ id: 'A', padArrangement: deskA }, { id: 'B' }] }))
    const sidebars = readSideBars(file.sidebars)
    const ownMap = Object.fromEntries((file.desks as { id: string; padArrangement?: unknown }[]).flatMap(d => { const a = readArrangement(d.padArrangement); return a ? [[d.id, a]] : [] }))
    const back = loadArrangements(sidebars, ownMap, 'A')
    assert.equal(back.layout.right.open, 'notes')
    assert.equal(back.layout.widths?.notes, 640)
    assert.equal(back.layout.left.width, 300)
    assert.equal(sidebars.right.open, undefined, 'o geral não guardou a personalização')
    assert.equal(hasOwnArrangement(back.arr, 'B'), false)
    const onB = loadArrangements(sidebars, ownMap, 'B')
    assert.equal(onB.layout, sidebars)
  })

  test('arranjo malformado na mesa: lido com tolerância, ou ignorado', () => {
    assert.equal(readArrangement('lixo'), undefined)
    const a = readArrangement({ right: { open: 'notes', width: 'x' }, placement: { files: 'cima' } })
    assert.equal(a?.right.open, 'notes')
    assert.equal(typeof a?.right.width, 'number')
    assert.deepEqual(a?.placement, {})
  })

  test('layout.json v4: o arranjo próprio de uma mesa e de uma mesa de sistema sobrevivem à leitura', () => {
    const arrangement = arrangementOf(togglePad(emptySideBars(), pads, 'notes'))
    const frames = { grid: { root: { type: 'branch', data: [] }, width: 1, height: 1, orientation: 'HORIZONTAL' }, views: {} }
    const raw = {
      v: 4, activeDesk: 'A', drawer: null, sidebars: emptySideBars(),
      desks: [{ id: 'A', name: 'A', color: 'blue', frames, padArrangement: arrangement }],
      systemDesks: { 'ext.sys': { frames, padArrangement: arrangement } },
    }
    const read = migrateLayout(JSON.parse(JSON.stringify(raw)))
    assert.ok(read)
    assert.deepEqual(read.layout.desks[0]!.padArrangement, JSON.parse(JSON.stringify(arrangement)))
    assert.deepEqual(readSystemDesks(raw.systemDesks)['ext.sys']?.padArrangement, arrangement)
  })
})
