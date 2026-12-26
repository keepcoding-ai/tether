// The shared workflow's screens, pure (renderer/swf-rules.ts): which workflow a pane holds, the chip's words, the text form the person
// edits and what refuses it, the stable ids and states of the ⋯ rows, the list's rows and the question "Apagar" asks.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  chipText, EMPTY_LIST, GONE_TEXT, isListPane, issueChoice, listRow, listRows, NEW_TEXT, NO_NAME_SAY, NO_RULES_SAY, readEdit, REMOVE_GO, REMOVE_KEEP, removeDialog, rulesWord,
  sharedText, SWF_ROW, swfRows, tabTitle, workflowIdOf, workflowPaneId, workflowParams, workflowQuote,
} from '../../extensions/issues/renderer/swf-rules.ts'

const W = { id: 'w_ab12cd3', name: 'Entrega', line: 'Para entregar com prova', rules: ['Testar antes', 'Mostrar a prova'] }

describe('the pane of a workflow', () => {
  test('the id is in the pane id and in the saved params; the list has none', () => {
    assert.equal(workflowPaneId(W.id), 'workflow:w_ab12cd3')
    assert.equal(workflowIdOf(workflowParams(W.id), 'x'), W.id)
    assert.equal(workflowIdOf(undefined, 'workflow:w_ab12cd3'), W.id)
    assert.equal(workflowIdOf(undefined, 'workflow:all'), undefined)
    assert.equal(workflowIdOf(undefined, 'issue:i_abc1234'), undefined)
    assert.equal(workflowIdOf({ workflowId: '' }, 'workflow:'), undefined)
    assert.equal(isListPane('workflow:all'), true)
    assert.equal(isListPane(workflowPaneId(W.id)), false)
  })

  test('the tab says the name once known, else "Workflow"', () => {
    assert.equal(tabTitle('Entrega'), 'Entrega')
    assert.equal(tabTitle(undefined), 'Workflow')
    assert.equal(tabTitle('  '), 'Workflow')
  })
})

describe('the words', () => {
  test('the chip: "workflow compartilhado · name · N regras"', () => {
    assert.equal(chipText('Entrega', 3), 'workflow compartilhado · Entrega · 3 regras')
    assert.equal(chipText('Rápido', 1), 'workflow compartilhado · Rápido · 1 regra')
    assert.equal(rulesWord(0), '0 regras')
  })
  test('the gone notice and the empty list', () => {
    assert.equal(GONE_TEXT, 'Esse workflow não existe mais')
    assert.equal(EMPTY_LIST, 'Nenhum workflow ainda')
  })
  test('"Discutir" quotes the workflow with the address "Copiar link" gives', () => {
    assert.deepEqual(workflowQuote(W), { label: 'workflow · Entrega', link: 'tether://workflow/w_ab12cd3', text: 'Entrega' })
  })
})

describe('the text form', () => {
  test('writes # name, the line and "- rule", and reads it back', () => {
    const text = sharedText(W)
    assert.equal(text, '# Entrega\nPara entregar com prova\n- Testar antes\n- Mostrar a prova')
    assert.deepEqual(readEdit(text), { ok: true, name: 'Entrega', line: 'Para entregar com prova', rules: ['Testar antes', 'Mostrar a prova'] })
    assert.equal(sharedText({ ...W, line: '' }), '# Entrega\n- Testar antes\n- Mostrar a prova', 'no line, no empty line')
  })
  test('bullets of any kind, numbers and blank lines are read; the line is whatever is neither title nor rule', () => {
    const r = readEdit('\n## Revisão\n\nPara revisar\ne conferir\n* um\n2) dois\n+ três\n')
    assert.deepEqual(r, { ok: true, name: 'Revisão', line: 'Para revisar e conferir', rules: ['um', 'dois', 'três'] })
  })
  test('no name says so and what to do; no rules says so and what to do', () => {
    assert.deepEqual(readEdit('Só uma linha\n- uma regra'), { ok: false, say: NO_NAME_SAY })
    assert.deepEqual(readEdit('#   \n- uma regra'), { ok: false, say: NO_NAME_SAY })
    assert.deepEqual(readEdit(''), { ok: false, say: NO_NAME_SAY })
    assert.deepEqual(readEdit('# Nome\nSó a linha'), { ok: false, say: NO_RULES_SAY })
    assert.match(NO_NAME_SAY, /# nome/)
    assert.match(NO_RULES_SAY, /"- "/)
  })
  test('the text a new workflow starts with is a valid one', () => {
    assert.equal(readEdit(NEW_TEXT).ok, true)
  })
})

describe('the ⋯ rows', () => {
  test('ids are stable, in this order, and the person can act on a ready workflow', () => {
    const rows = swfRows('ready', false, false)
    assert.deepEqual(rows.map((r) => r.id), [SWF_ROW.edit, SWF_ROW.apply, SWF_ROW.discuss, SWF_ROW.copy, SWF_ROW.remove])
    assert.deepEqual(rows.map((r) => r.label), ['Editar', 'Aplicar numa issue', 'Discutir', 'Copiar link', 'Apagar'])
    assert.equal(rows.some((r) => r.disabled), false)
    assert.equal(rows.find((r) => r.id === SWF_ROW.remove)?.danger, true)
    assert.equal(rows.every((r) => r.id.startsWith('issues.swf-')), true)
  })
  test('while editing, busy or not read yet, the acts are off and the link still copies', () => {
    for (const rows of [swfRows('ready', true, false), swfRows('ready', false, true), swfRows('loading', false, false), swfRows('failed', false, false)]) {
      assert.equal(rows.find((r) => r.id === SWF_ROW.copy)?.disabled, undefined)
      for (const id of [SWF_ROW.edit, SWF_ROW.apply, SWF_ROW.discuss, SWF_ROW.remove]) assert.equal(rows.find((r) => r.id === id)?.disabled, true, id)
    }
  })
  test('a workflow that is gone has no rows', () => {
    assert.deepEqual(swfRows('gone', false, false), [])
  })
  test('the list has one row, "Novo workflow", off while the editor is open', () => {
    assert.deepEqual(listRows(false), [{ id: SWF_ROW.new, icon: 'plus', label: 'Novo workflow' }])
    assert.equal(listRows(true)[0]!.disabled, true)
  })
})

describe('the list and the apply pick', () => {
  test('a row is the name, the line and the count', () => {
    assert.deepEqual(listRow({ id: W.id, name: 'Entrega', line: 'Para entregar', rules: 2 }), { id: W.id, name: 'Entrega', line: 'Para entregar', count: '2 regras' })
  })
  test('an issue to apply to: its number and title', () => {
    assert.deepEqual(issueChoice({ id: 'i_abc1234', title: 'Ligar a faixa', number: 12 }), { value: 'i_abc1234', label: '#12 Ligar a faixa' })
  })
})

describe('"Apagar" asks first', () => {
  test('the default is to keep; removing is the destructive choice and says what happens to the issues', () => {
    const d = removeDialog('Entrega')
    assert.equal(d.defaultChoice, REMOVE_KEEP)
    const go = d.choices.find((c) => c.id === REMOVE_GO)!
    assert.equal(go.tone, 'destructive')
    assert.match(go.consequence, /continua guardado no arquivo dele/)
    assert.match(go.consequence, /issues que o copiaram ficam com as regras/)
    assert.match(d.title, /Entrega/)
  })
})
