// What the "Extensões" screen shows of the extensions she has on another machine (#84), and that the only thing it starts is
// today's installation, from its first step: she picks the folder, sees the card, says yes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FNode } from './issues-pane-rig.ts'
import { InstallFlow, type InstallFlowHost } from '../../app/renderer/extension-install-flow.ts'
import { installSituation } from '../../app/renderer/extension-install-texts.ts'
import { showElsewhere } from '../../app/renderer/extensions-elsewhere.ts'
import { extensionRows, hereOf, missingOf, type MissingRow } from '../../app/renderer/extensions-list.ts'
import { resolveExtensions } from '../../app/shared/ext-state.ts'
import { NOTHING_OUTSIDE, NOWHERE_ELSE, type Elsewhere, type ElsewhereItem, type ExtensionCard, type OutsideList, type OutsideView } from '../../app/shared/extension-install.ts'
import type { DialogSpec } from '../../app/shared/dialog.ts'

const item = (id: string, more: Partial<ElsewhereItem> = {}): ElsewhereItem => ({ id, name: 'Relatórios', versions: ['1.2.0'], on: 'on', ...more })
const there = (...items: ElsewhereItem[]): Elsewhere => ({ known: true, machines: 1, items })
const view = (id: string, more: Partial<OutsideView> = {}): OutsideView => ({ id, displayName: id, version: '1.0.0', hosts: ['main'], source: 'C:\\x', run: 'same', ...more })
const box = (): FNode => new FNode('section')
const show = (b: FNode, e: Elsewhere, pick: (r: MissingRow) => void = () => {}, here = new Set<string>()): void => { showElsewhere(b as unknown as HTMLElement, missingOf(e, here), pick) }

test('it names what is only there, with the version, how it is, and a labelled button; nothing to say hides it', () => {
  const b = box()
  show(b, there(item('relatorios'), item('agenda', { name: 'Agenda', versions: [], on: 'off' })))
  assert.equal(b.hidden, false)
  assert.equal(b.querySelector('h3')!.textContent, 'Na outra máquina você também tem:')
  assert.deepEqual(b.querySelectorAll('.ext-there-text').map((n) => n.textContent), ['Agenda agenda desligada', 'Relatórios relatorios 1.2.0, ligada'])
  assert.deepEqual(b.querySelectorAll('button').map((n) => [n.type, n.textContent, n.getAttribute('aria-label')]), [['button', 'Escolher a pasta…', 'Escolher a pasta de Agenda…'], ['button', 'Escolher a pasta…', 'Escolher a pasta de Relatórios…']])
  show(b, NOWHERE_ELSE)
  assert.deepEqual([b.hidden, b.nodes.length], [true, 0])
  const two = missingOf({ known: true, machines: 2, items: [item('relatorios', { versions: ['1.2.0', '1.3.0'], on: 'some' })] }, new Set())!
  assert.deepEqual([two.title, two.rows[0]!.says], ['Nas suas outras máquinas você também tem:', '1.2.0 ou 1.3.0, ligada em uma delas'])
})

test('what this computer has is not shown as missing: installed, installed and unusable, or of the tether; one taken out is', () => {
  const outside: OutsideList = { installed: [view('aqui')], removed: ['tirada'], apart: ['torta'] }
  const here = hereOf([{ id: 'note' }, { id: 'aqui' }, { id: 'tirada' }], outside)
  assert.deepEqual(missingOf(there(...['aqui', 'torta', 'note', 'tirada', 'falta'].map((id) => item(id, { name: id }))), here)!.rows.map((r) => r.id), ['falta', 'tirada'])
  assert.equal(missingOf(there(item('aqui')), here), undefined)
})

test('a hostile list is text, cut, and has no element of its own', () => {
  const b = box()
  const html = '<img src=x onerror=alert(1)><a href="https://mal">x</a>'
  show(b, there(item('ruim', { name: html }), item('vira', { name: 'a\u202Eb\n\u0000c' }), item('longa', { name: 'n'.repeat(5_000), versions: ['9'.repeat(500)] }), item('../x'), ...Array.from({ length: 2_000 }, (_, i) => item(`z${i}`, { name: `z${i}` }))))
  assert.deepEqual([...new Set(b.all().map((n) => n.tag))].sort(), ['#text', 'button', 'code', 'h3', 'li', 'p', 'path', 'section', 'span', 'svg', 'ul', 'div'].sort())
  assert.equal(b.querySelectorAll('li').length, 50)
  assert.match(b.textContent, /E mais 1953 que não cabem aqui/)
  const names = b.querySelectorAll('.ext-name').map((n) => n.textContent)
  assert.ok(names.includes(html) && names.includes('a b c') && names.every((n) => [...n].length <= 60))
  assert.doesNotMatch(b.textContent, /[\u202A-\u202E\u2066-\u2069\u0000]/)
})

const CARD: ExtensionCard = { id: 'relatorios', displayName: 'Relatórios', version: '1.3.0', source: 'C:\\r', hosts: ['main'], adds: { commands: 0, keys: 0, pads: 0, panes: 0 }, access: [] }
function flowOver(folder: string | null, answer: string, card: ExtensionCard = CARD) {
  const log: unknown[] = []
  let spec: DialogSpec | undefined
  const host: InstallFlowHost = {
    api: {
      list: async () => NOTHING_OUTSIDE,
      inspect: async (ask) => { log.push(['inspect', ask]); return { kind: 'card', token: 't', card } },
      ask: async (ask) => { log.push(['ask', ask]); return { ok: false, message: '' } },
      confirm: async (t) => { log.push(['confirm', t]); return { ok: true } },
      cancel: async (t) => { log.push(['cancel', t]) },
    },
    pickFolder: async (initial) => { log.push(['pick', initial]); return folder }, ask: async (s) => { spec = s; log.push('card'); return { choice: answer } as never }, checking: () => {},
  }
  return { log, flow: new InstallFlow(host), spec: () => spec }
}

test('showing asks main for nothing; the button starts with her pick of a folder, and the card and its yes come as always', async () => {
  for (const [folder, answer, expected] of [
    [null, 'cancel', [['pick', undefined]]],
    ['C:\\r', 'cancel', [['pick', undefined], ['inspect', { folder: 'C:\\r' }], 'card', ['cancel', 't']]],
    ['C:\\r', 'install', [['pick', undefined], ['inspect', { folder: 'C:\\r' }], 'card', ['confirm', 't']]],
  ] as const) {
    const t = flowOver(folder, answer)
    const b = box()
    let done: Promise<unknown> | undefined
    show(b, there(item('relatorios')), (row) => { done = t.flow.install(undefined, row) })
    await new Promise((r) => { setTimeout(r, 5) })
    assert.deepEqual(t.log, [], 'the list alone does nothing')
    b.querySelector('button')!.fire('click')
    await done
    assert.deepEqual(t.log, expected)
  }
})

test('the card says which version was there, as information; a folder of another extension says so; the rest is the card of always', () => {
  const said = (s: DialogSpec): readonly unknown[] | undefined => s.sections!.find((x) => x.title === 'Na outra máquina')?.lines
  const row = { id: 'relatorios', name: 'Relatórios', versions: ['1.2.0'] }
  const s = installSituation(CARD, row)
  assert.deepEqual(said(s), ['Versão 1.2.0, pelo que diz a lista que veio de lá.'])
  assert.deepEqual({ ...s, sections: s.sections!.filter((x) => x.title !== 'Na outra máquina') }, installSituation(CARD))
  assert.deepEqual(said(installSituation({ ...CARD, id: 'outra' }, row)), ['Você escolheu a pasta para Relatórios (id relatorios). Esta pasta é de outra extensão.'])
  assert.equal(said(installSituation(CARD, { ...row, versions: [] })), undefined)
})

test('"only on this computer" only when the other machines are known, none has it, and its folder is in no other place', () => {
  const acts = (e: Elsewhere, more: Partial<OutsideView> = {}) => {
    const m = { id: 'minha', version: '1.0.0', displayName: 'Minha', hosts: ['main' as const] }
    const states = resolveExtensions([m], { enabled: ['minha'], disabled: [] }, { builtin: [], default: [], companions: {} })
    return extensionRows([m], [], states, states, states, undefined, { installed: [view('minha', more)], removed: [], apart: [] }, e)[0]!.outside!
  }
  const at = (e: Elsewhere, more?: Partial<OutsideView>): boolean => acts(e, more).onlyHere === true
  assert.equal(at(there()), true)
  assert.equal(at(there(item('outra'))), true)
  assert.equal(at(there(item('minha'))), false)
  assert.equal(at(NOWHERE_ELSE), false)
  assert.equal(at(there(), { mayBeElsewhere: true }), false)
  // The folder it came from is gone: the copy, in its own words and place.
  const copy = 'C:\\casa\\extensions\\minha\\abc'
  assert.deepEqual([acts(there(), { onlyCopy: copy }).onlyCopy, at(there(), { onlyCopy: copy })], [copy, false])
  assert.equal(acts(there(item('minha')), { onlyCopy: copy }).onlyCopy, undefined)
})
