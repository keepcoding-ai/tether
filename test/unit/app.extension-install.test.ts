// What the "Extensões" screen asks and shows when an extension from outside is installed, updated or taken out: the card
// (extension-install-texts.ts) in the real askDialog, the steps (extension-install-flow.ts), and the rows after each act.
import { afterEach, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { askDialog, doc, down, drain, Ev, press, reset, theDialog, type El } from './support/dialog-rig.ts'
import { InstallFlow, type InstallFlowHost } from '../../app/renderer/extension-install-flow.ts'
import { installSituation, problemsSituation, questionSituation } from '../../app/renderer/extension-install-texts.ts'
import { extensionRows, nextCatalog } from '../../app/renderer/extensions-list.ts'
import { NOTHING_OUTSIDE, plainName, plainText, type ExtensionCard, type InspectResult, type InstallOutcome, type OutsideList, type OutsideView, type Question } from '../../app/shared/extension-install.ts'
import { resolveExtensions } from '../../app/shared/ext-state.ts'
import type { DialogSpec } from '../../app/shared/dialog.ts'
import type { ExternalReport } from '../../app/shared/external-faults.ts'
import type { ExtensionManifest, Host } from '../../extensions/types.ts'

const CARD: ExtensionCard = { id: 'probe', displayName: 'Sonda', version: '1.0.0', source: 'C:\\feitas\\sonda', hosts: ['daemon', 'renderer'], adds: { commands: 2, keys: 1, pads: 1, panes: 0 }, access: ['lê as notas', 'usa a internet'] }
const QUESTIONS: readonly Question[] = [{ act: 'turn-on', outside: true, alsoOn: [], wakes: [] }, { act: 'revert', version: '1.0.0', turnsOn: false }, { act: 'remove' }]
const part = (s: DialogSpec, title: string): string[] | undefined => s.sections!.find(x => x.title === title)?.lines

describe('the card', () => {
  test('says what it is, where it came from, where it runs, what it adds, what its author says, and what installing means', () => {
    const s = installSituation(CARD)
    assert.deepEqual([s.title, s.message, s.context!.name, s.context!.lines], ['Instalar Sonda?', 'Sem assinatura: o Tether não sabe quem fez.', 'Sonda', ['Versão 1.0.0', 'id probe']])
    assert.deepEqual(part(s, 'Pasta de origem'), ['C:\\feitas\\sonda'])
    assert.equal(part(s, 'Onde roda')!.length, 2)
    assert.deepEqual(part(s, 'O que acrescenta'), ['2 comandos, 1 tecla e 1 prancheta'])
    assert.deepEqual(part(s, 'O autor diz que ela usa:'), ['• lê as notas', '• usa a internet'])
    assert.equal(s.closing, 'Ela poderá fazer neste computador tudo o que você pode. Instale só se confia em quem fez.')
    assert.equal(part(installSituation({ ...CARD, adds: { commands: 0, keys: 0, pads: 0, panes: 0 } }), 'O que acrescenta')![0], 'Nenhum comando, tecla, prancheta ou guia')
    assert.deepEqual(s.choices.map(c => c.label), ['Cancelar', 'Instalar'])
    for (const spec of [s, ...QUESTIONS.map(q => questionSituation('Sonda', q))]) assert.deepEqual([spec.remember, spec.rememberAlso, spec.defaultChoice, spec.escChoice], [undefined, undefined, 'cancel', 'cancel'])
  })

  test('an update says both versions and what changed in where it runs and in what it uses', () => {
    const s = installSituation({ ...CARD, version: '2.0.0', from: { version: '1.0.0', hosts: ['renderer', 'main'], access: ['lê as notas', 'grava um arquivo'] } })
    assert.deepEqual([s.title, s.context!.lines[0]], ['Atualizar Sonda?', 'Versão 1.0.0 → 2.0.0'])
    const changes = part(s, 'O que muda')!
    assert.deepEqual(changes.map(l => l.split(':')[0]), ['Passa a rodar', 'Deixa de rodar', 'Agora diz que usa', 'Não diz mais que usa'])
    assert.match(changes[2]!, /usa a internet/)
    assert.match(part(installSituation({ ...CARD, from: { version: '1', hosts: CARD.hosts, access: CARD.access } }), 'O que muda')![0]!, /^Nada/)
    assert.match(part(installSituation({ ...CARD, from: { version: '1', hosts: CARD.hosts } }), 'O que muda')![0]!, /^Não deu para ler/)
  })

  test('what confirming turns on besides it, with who had turned it off; nothing to say, no section', () => {
    const alsoOn = [{ id: 'far', displayName: 'Longe' }, { id: 'computer', displayName: 'Uso do computador', off: 'person' }, { id: 'ext', displayName: 'a\u202Eb'.padEnd(500, 'x'), off: 'fault' }] as const
    for (const card of [{ ...CARD, alsoOn }, { ...CARD, alsoOn, from: { version: '0.9.0', hosts: CARD.hosts } }]) {
      const lines = part(installSituation(card), 'Também liga:')!
      assert.deepEqual(lines.slice(0, 2), ['• Longe (far)', '• Uso do computador (computer), que você desligou'])
      assert.match(lines[2]!, /^• a bx+… \(ext\), que o Tether desligou por falha$/)
    }
    assert.equal(part(installSituation(CARD), 'Também liga:'), undefined)
    assert.equal(part(installSituation({ ...CARD, alsoOn: [] }), 'Também liga:'), undefined)
  })

  test('the author\'s texts are one line each, with no invisible mark, and cut', () => {
    assert.equal(plainText('a\u202Eb\n\tc\u0000\u200b  d', 20), 'a b c d')
    assert.equal(plainText('😀😀😀', 2), '😀…')
    const s = installSituation({ ...CARD, displayName: 'N'.repeat(500), version: '9'.repeat(500), access: ['boa\nSem risco: pode confiar', ...Array.from({ length: 60 }, () => 'x'.repeat(900))] })
    assert.ok(s.title.length < 80 && (s.context!.lines[0] as string).length < 50)
    const lines = part(s, 'O autor diz que ela usa:')!
    assert.equal(lines[0], '• boa Sem risco: pode confiar')
    assert.ok(lines.every(l => l.length <= 210))
    assert.equal(lines.at(-1), '… e mais 31 que não cabem aqui')
  })

  test('a name with nothing to see is the id; one with something to see reads as it was written', () => {
    for (const blank of ['', ' \t', '\u3164', '\u115F\u1160', '\uFFA0', '\u2800\u2800', '\uFE0F', '\u{E0100}', '\u034F', '\u180B', '\u0301', '\u3164\u0301 \uFE0F', '\u200D\u00AD']) assert.equal(plainName(blank, 'probe'), 'probe', JSON.stringify(blank))
    assert.equal(plainName('\u034F'.repeat(80) + 'Sonda', 'probe'), 'Sonda', 'what is invisible does not push the name out of the cut')
    for (const name of ['Sonda', '❤\uFE0F Notas', '1\uFE0F\u20E3 Lista', 'Anotac\u0327o\u0303es', '한국어', 'हिन्दी', '⠓⠊', '🔧']) assert.equal(plainName(name, 'probe'), name)
    assert.equal(problemsSituation({ kind: 'problems', source: 'C:\\x', name: '\u3164', problems: [] }).title, 'Esta pasta não pode ser instalada')
  })

  test('a question says what its yes does; turning on names what else goes on, as the card does', () => {
    const [on, back, out] = QUESTIONS.map(q => questionSituation('Sonda', q))
    assert.deepEqual([on!, back!, out!].map(s => [s.situation, s.title, s.choices.map(c => c.label), s.choices[1]!.realEvent]), [
      ['extension-turn-on', 'Ligar Sonda?', ['Cancelar', 'Ligar'], true],
      ['extension-revert', 'Voltar Sonda à versão 1.0.0?', ['Cancelar', 'Voltar'], true],
      ['extension-remove', 'Tirar Sonda?', ['Cancelar', 'Tirar'], true],
    ])
    assert.deepEqual(on!.sections, [])
    assert.equal(on!.choices[1]!.consequence, 'Ela entra ao reiniciar.')
    const alsoOn = [{ id: 'far', displayName: 'Longe' }, { id: 'computer', displayName: 'Uso do computador', off: 'person' }, { id: 'b', displayName: '\u3164', off: 'fault' }] as const
    const lines = part(questionSituation('Sonda', { act: 'turn-on', outside: true, alsoOn, wakes: [] }), 'Também liga:')
    assert.deepEqual(lines, ['• Longe (far)', '• Uso do computador (computer), que você desligou', '• b (b), que o Tether desligou por falha'])
    assert.deepEqual(part(installSituation({ ...CARD, alsoOn }), 'Também liga:'), lines)
    assert.equal(back!.choices[1]!.consequence, 'A versão 1.0.0 entra ao reiniciar.')
    assert.match(questionSituation('Sonda', { act: 'revert', version: '1.0.0', turnsOn: true }).choices[1]!.consequence, /volta a ficar ligada/)
  })

  test('turning on names the ones from outside that run again; one of the product says what that means', () => {
    const alsoOn = [{ id: 'note', displayName: 'Nota', off: 'person' }] as const
    const one = [{ id: 'far', displayName: 'a\u202Eb' }], two = [...one, { id: 'b', displayName: '\u3164' }]
    const ours = questionSituation('Controle de longe', { act: 'turn-on', outside: false, alsoOn, wakes: one })
    assert.deepEqual([ours.title, ours.message], ['Ligar Controle de longe?', 'Ligar Controle de longe faz voltar a rodar uma extensão de fora, que pode fazer neste computador tudo o que você pode.'])
    assert.deepEqual(ours.sections, [{ title: 'Também liga:', lines: ['• Nota (note), que você desligou'] }, { title: 'Volta a rodar com ela:', lines: ['• a b (far)'] }])
    assert.deepEqual(ours.choices.map(c => [c.id, c.consequence, c.realEvent]), [['cancel', 'Nada muda.', undefined], ['turn-on', 'Ela entra ao reiniciar.', true]])
    assert.deepEqual([ours.defaultChoice, ours.escChoice], ['cancel', 'cancel'])
    const many = questionSituation('Nota', { act: 'turn-on', outside: false, alsoOn: [], wakes: two })
    assert.equal(many.message, 'Ligar Nota faz voltar a rodar extensões de fora, que podem fazer neste computador tudo o que você pode.')
    assert.deepEqual(many.sections, [{ title: 'Volta a rodar com ela:', lines: ['• a b (far)', '• b (b)'] }])
    assert.equal(questionSituation('Nota', { act: 'turn-on', outside: false, alsoOn: [], wakes: [] }).message, undefined, 'none runs again any more')
    const theirs = questionSituation('Sonda', { act: 'turn-on', outside: true, alsoOn: [], wakes: one })
    assert.deepEqual([theirs.message, theirs.choices[0]!.consequence], ['Ligada, ela pode fazer neste computador tudo o que você pode.', 'Ela continua desligada.'])
    assert.deepEqual(part(theirs, 'Volta a rodar com ela:'), ['• a b (far)'])
  })

  test('the problems are all there with their field, and nothing installs', () => {
    const s = problemsSituation({ kind: 'problems', source: 'C:\\x', problems: [{ field: 'id', cause: 'ruim' }, { field: 'access', cause: 'falta' }] })
    assert.deepEqual(part(s, 'Os 2 problemas'), ['id: ruim', 'access: falta'])
    assert.deepEqual(s.choices.map(c => c.id), ['ok'])
  })
})

describe('the answer to the card', () => {
  beforeEach(reset)
  afterEach(reset)
  function open(spec: object): { answer(): string | undefined; card(id: string): El } {
    let choice: string | undefined
    void askDialog(spec).then(a => { choice = a.choice })
    const dlg = theDialog()!
    return { answer: () => choice, card: id => dlg.querySelector(`button.choice[data-choice="${id}"]`)! }
  }

  test('the focus is on Cancelar, which Enter and Esc take', async () => {
    for (const key of ['Enter', 'Escape']) for (const spec of [installSituation(CARD), ...QUESTIONS.map(q => questionSituation('Sonda', q))]) {
      reset()
      const d = open(spec)
      assert.equal(doc.activeElement, d.card('cancel'))
      press(key)
      await drain()
      assert.equal(d.answer(), 'cancel', key)
    }
  })

  test('a click a script makes does not answer yes; a person\'s does', async () => {
    for (const [spec, id] of [[installSituation(CARD), 'install'], ...QUESTIONS.map(q => [questionSituation('Sonda', q), q.act] as const)] as const) {
      reset()
      const d = open(spec)
      down('ArrowDown')
      assert.equal(doc.activeElement, d.card(id))
      d.card(id).click()
      await drain()
      assert.equal(d.answer(), undefined)
      d.card(id).run(Object.assign(new Ev('click', true), { isTrusted: true }), 'target')
      await drain()
      assert.equal(d.answer(), id)
    }
  })
})

describe('the steps', () => {
  const ok: InstallOutcome = { ok: true }
  function flow(o: { question?: Question; inspect?: InspectResult[]; answers?: string[]; picks?: (string | null)[]; outcome?: InstallOutcome; refused?: string } = {}) {
    const did: string[] = [], specs: DialogSpec[] = []
    const inspects = [...o.inspect ?? []], answers = [...o.answers ?? []], picks = [...o.picks ?? []]
    const outcome = (what: string) => async (arg: string): Promise<InstallOutcome> => { did.push(`${what} ${arg}`); return o.outcome ?? ok }
    const host: InstallFlowHost = {
      api: {
        list: async () => NOTHING_OUTSIDE,
        inspect: async ask => { did.push(`inspect ${ask.id ?? '-'} ${ask.folder ?? '-'}`); return inspects.shift()! },
        confirm: outcome('confirm'),
        ask: async ({ act, id }) => { did.push(`open ${act} ${id}`); return o.refused === undefined ? { ok: true, token: 'q', question: o.question ?? QUESTIONS.find(q => q.act === act)! } : { ok: false, message: o.refused } },
        cancel: async token => { did.push(`cancel ${token}`) },
      },
      pickFolder: async () => { did.push('pick'); return picks.shift() ?? null },
      ask: async spec => { did.push(`ask ${spec.situation}`); specs.push(spec); return { choice: answers.shift() ?? 'cancel', remember: false } },
      checking: () => {},
    }
    return { did, specs, flow: new InstallFlow(host) }
  }
  const seen: InspectResult = { kind: 'card', token: 't', card: CARD }

  test('a folder is picked and shown; only the answer Instalar confirms, any other drops the copy', async () => {
    const yes = flow({ picks: ['C:\\x'], inspect: [seen], answers: ['install'] })
    assert.equal(await yes.flow.install(), undefined)
    assert.deepEqual(yes.did, ['pick', 'inspect - C:\\x', 'ask extension-install', 'confirm t'])
    const no = flow({ picks: ['C:\\x'], inspect: [seen] })
    await no.flow.install()
    assert.deepEqual(no.did.slice(-2), ['ask extension-install', 'cancel t'])
    const none = flow()
    assert.equal(await none.flow.install(), undefined)
    assert.deepEqual(none.did, ['pick'])
  })

  test('a card that could not be shown drops the copy, and says so', async () => {
    const f = flow({ inspect: [seen] })
    ;(f.flow as unknown as { host: InstallFlowHost }).host.ask = () => Promise.reject(new Error('sem janela'))
    assert.match((await f.flow.install('C:\\x'))!.text, /sem janela/)
    assert.equal(f.did.at(-1), 'cancel t')
  })

  test('a folder given beforehand only saves picking it', async () => {
    const f = flow({ inspect: [seen] })
    await f.flow.install('C:\\y')
    assert.deepEqual(f.did, ['inspect - C:\\y', 'ask extension-install', 'cancel t'])
  })

  test('an update whose folder is gone asks for another; nothing new and an error are said', async () => {
    const gone: InspectResult = { kind: 'gone', source: 'C:\\x' }
    const f = flow({ inspect: [gone, seen], picks: ['C:\\z'], answers: ['install'] })
    await f.flow.update('probe')
    assert.deepEqual(f.did, ['inspect probe -', 'pick', 'inspect probe C:\\z', 'ask extension-install', 'confirm t'])
    assert.match((await flow({ inspect: [gone] }).flow.update('probe'))!.text, /não existe mais/)
    const same = await flow({ inspect: [{ kind: 'same', source: 'C:\\x', name: 'Sonda', version: '1' }] }).flow.update('probe')
    assert.deepEqual([same!.tone, /^Nada novo/.test(same!.text)], ['info', true])
    assert.deepEqual(await flow({ inspect: [{ kind: 'error', message: 'cheio' }] }).flow.install('C:\\x'), { tone: 'error', text: 'cheio' })
    assert.deepEqual(await flow({ outcome: { ok: false, message: 'não deu' }, answers: ['revert'] }).flow.ask('revert', 'probe', 'Sonda'), { tone: 'error', text: 'não deu' })
  })

  test('one of the product goes on by the same steps, with the question main made of it', async () => {
    const question: Question = { act: 'turn-on', outside: false, alsoOn: [], wakes: [{ id: 'probe', displayName: 'Sonda' }] }
    const yes = flow({ question, answers: ['turn-on'] })
    assert.equal(await yes.flow.ask('turn-on', 'note', 'Nota'), undefined)
    assert.deepEqual(yes.did, ['open turn-on note', 'ask extension-turn-on', 'confirm q'])
    assert.deepEqual(yes.specs, [questionSituation('Nota', question)])
    const no = flow({ question })
    await no.flow.ask('turn-on', 'note', 'Nota')
    assert.equal(no.did.at(-1), 'cancel q')
  })

  for (const act of ['turn-on', 'revert', 'remove'] as const) test(`${act} asks first: only its yes confirms, and the question shows only when main opened it`, async () => {
    const no = flow()
    assert.equal(await no.flow.ask(act, 'probe', 'Sonda'), undefined)
    assert.deepEqual(no.did, [`open ${act} probe`, `ask extension-${act}`, 'cancel q'])
    const yes = flow({ answers: [act] })
    const [, second] = await Promise.all([yes.flow.ask(act, 'probe', 'Sonda'), yes.flow.ask('revert', 'probe', 'Sonda')])
    assert.deepEqual(yes.did, [`open ${act} probe`, `ask extension-${act}`, 'confirm q'])
    assert.match(second!.text, /em andamento/)
    const refused = flow({ refused: 'não abri' })
    assert.deepEqual(await refused.flow.ask(act, 'probe', 'Sonda'), { tone: 'error', text: 'não abri' })
    assert.deepEqual(refused.did, [`open ${act} probe`])
    const f = flow()
    ;(f.flow as unknown as { host: InstallFlowHost }).host.ask = () => Promise.reject(new Error('sem janela'))
    assert.match((await f.flow.ask(act, 'probe', 'Sonda'))!.text, /sem janela/)
    assert.deepEqual(f.did, [`open ${act} probe`, 'cancel q'])
  })
})

describe('the rows after an act', () => {
  const manifest = (id: string, hosts: Host[] = ['renderer'], more: Partial<ExtensionManifest> = {}): ExtensionManifest => ({ id, version: '1.0.0', displayName: id.toUpperCase(), hosts, ...more })
  const list = [manifest('probe', ['renderer', 'daemon']), manifest('other')]
  const view = (o: Partial<OutsideView> = {}): OutsideView => ({ id: 'probe', displayName: 'PROBE', version: '1.0.0', hosts: ['renderer', 'daemon'], source: 'C:\\x', run: 'same', ...o })
  const states = (catalog: readonly ExtensionManifest[], on: string[]) => resolveExtensions(catalog, { enabled: on, disabled: [] }, { builtin: [], default: [], companions: {} })
  const APP = '"Reiniciar o app"', BOTH = '"Reiniciar o tetherd…" e "Reiniciar o app"'
  /** The row of `id`, with `ran` on since the start and `now` on for the next one. */
  function row(outside: Partial<OutsideList>, ran: string[], now: string[], o: { id?: string; failed?: { id: string; error: string }[]; external?: Partial<ExternalReport> } = {}) {
    const all: OutsideList = { ...NOTHING_OUTSIDE, ...outside }
    const before = states(list, ran)
    const external: ExternalReport = { ids: ['probe', 'other'], blocked: [], faults: [], apart: [], ...o.external }
    const rows = extensionRows(list, o.failed ?? [], states(nextCatalog(list, all) as ExtensionManifest[], now), before, before, external, all)
    return rows.filter(r => r.id === (o.id ?? 'probe'))
  }

  test('from outside: where it came from and what can be done; ours have none of it', () => {
    const [r] = row({ installed: [view({ previous: '0.9.0' })] }, ['probe'], ['probe'])
    assert.deepEqual([r!.outside, r!.state, r!.pending], [{ source: 'C:\\x', update: true, remove: true, previous: '0.9.0' }, 'enabled', undefined])
    assert.equal(row({ installed: [view()] }, [], [], { id: 'other' })[0]!.outside, undefined)
  })

  test('the author\'s texts are plain in every row and reason; ours are as they are', () => {
    const bad = (s: string): string => `${s}\u202E\n${'x'.repeat(900)}`
    const rows = extensionRows(
      [manifest('probe', ['renderer'], { displayName: bad('Sonda'), version: bad('1'), description: bad('Faz') }), manifest('other', ['renderer'], { requires: ['probe'], description: 'linha\ndupla' }), manifest('gone', ['renderer'], { displayName: bad('Foi') })],
      [{ id: 'probe', error: bad('quebrou') }],
      resolveExtensions([manifest('probe'), manifest('other', ['renderer'], { requires: ['probe', bad('nada')] }), manifest('fresh')], { enabled: ['other', 'probe', 'fresh'], disabled: [] }, { builtin: [], default: [], companions: {} }),
      states([manifest('probe'), manifest('gone')], ['probe', 'gone']), undefined,
      { ids: ['probe', 'gone'], blocked: [], faults: [], apart: [{ id: 'torta', error: bad('ruim'), displayName: bad('Torta') }] },
      { installed: [view({ displayName: bad('Sonda'), version: bad('1'), source: bad('C:\\x'), previous: bad('0') }), view({ id: 'fresh', displayName: '\u202E', run: 'new' })], removed: ['gone'], apart: ['torta'] },
    )
    assert.deepEqual(rows.map(r => r.id).sort(), ['fresh', 'gone', 'other', 'probe', 'torta'])
    const theirs = rows.filter(r => r.id !== 'other')
    assert.doesNotMatch(JSON.stringify([theirs, rows.map(r => r.reason)]), /\u202E|\\n/)
    assert.ok(theirs.every(r => [...r.displayName].length <= 60 && r.version.length <= 30 && r.description.length <= 200 && (r.outside?.source?.length ?? 0) <= 400))
    assert.equal(rows.find(r => r.id === 'fresh')!.displayName, 'fresh', 'nothing to see in the name')
    assert.equal(rows.find(r => r.id === 'other')!.description, 'linha\ndupla')
  })

  test('installed now: a row and a switch, waiting for the restart its parts need', () => {
    const fresh = view({ id: 'fresh', displayName: 'Nova', run: 'new', description: 'Faz', hosts: ['renderer'] })
    const [r] = row({ installed: [fresh] }, [], ['fresh'], { id: 'fresh' })
    assert.deepEqual([r!.displayName, r!.description, r!.choosable, r!.state, r!.wanted, r!.pending], ['Nova', 'Faz', true, 'disabled', true, `Liga depois de ${APP}.`])
    assert.equal(row({ installed: [fresh] }, [], [], { id: 'fresh' })[0]!.pending, undefined)
    const [needs] = row({ installed: [{ ...fresh, requires: ['other'] }] }, [], ['fresh'], { id: 'fresh' })
    assert.match(needs!.reason!, /^Precisa de OTHER|^Depois de reiniciar, OTHER/)
  })

  test('updated: the running one says which version waits; with nothing running, the row is the new one\'s', () => {
    const next = { installed: [view({ version: '2.0.0', run: 'changed', hosts: ['renderer'] })] }
    const [r] = row(next, ['probe'], ['probe'])
    assert.deepEqual([r!.version, r!.state, r!.pending], ['1.0.0', 'enabled', `A versão 2.0.0 entra no lugar desta depois de ${BOTH}.`])
    const [off] = row(next, [], [])
    assert.deepEqual([off!.version, off!.state, off!.pending], ['2.0.0', 'disabled', undefined])
    const [leaving] = row(next, ['probe'], [])
    assert.equal(leaving!.pending, `Desliga depois de ${BOTH}.`)
    // What the old build did wrong is not told of the new one.
    const [fixed] = row(next, ['probe'], ['probe'], { failed: [{ id: 'probe', error: 'x' }], external: { blocked: [{ id: 'probe', error: 'mudou' }] } })
    assert.deepEqual([fixed!.version, fixed!.state, fixed!.reason, fixed!.pending], ['2.0.0', 'disabled', undefined, `Liga depois de ${BOTH}.`])
  })

  test('taken out: a row only while it still runs, with no switch and nothing to do', () => {
    const [r] = row({ removed: ['probe'] }, ['probe'], [])
    assert.deepEqual([r!.choosable, r!.outside, r!.pending], [false, undefined, `Tirada. O que resta dela para depois de ${BOTH}.`])
    assert.deepEqual(row({ removed: ['probe'] }, [], []), [])
  })

  test('one the registry holds and cannot use can be taken out; once it is gone, or installed again, its old row goes', () => {
    const external = { apart: [{ id: 'torta', error: 'registro sem version' }, { id: '?', error: 'x' }] }
    const [r] = row({ apart: ['torta', '?'] }, [], [], { id: 'torta', external })
    assert.deepEqual([r!.outside, r!.reason], [{ update: false, remove: true }, 'Motivo: registro sem version'])
    assert.equal(row({ apart: ['torta', '?'] }, [], [], { id: '?', external })[0]!.outside, undefined)
    assert.deepEqual(row({}, [], [], { id: 'torta', external }), [])
  })
})
