// The code on the screen (extensions/efforts/renderer/code-rules.ts): the words of a repository's line, the sign on a card, the
// reminder at "Concluir" and the arguments of the acts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  addArgs, addMissing, alignStates, codeBits, codeLine, concludeReminder, leftovers, removeArgs, setArgs, signalOf, terminalFolder,
  type CodeState,
} from '../../extensions/efforts/renderer/code-rules.ts'

const base = { repo: { place: 'tether', rel: '' }, branch: 'agent/x', deliveryBranch: 'develop' }
const st = (o: Partial<CodeState> = {}): CodeState => ({ ...base, ...o }) as CodeState

describe('efforts code on the screen', () => {
  test('the line: ahead, no push, clean worktree', () => {
    const s = st({ ahead: 3, merged: false, pushed: false, worktree: { path: 'C:/wt', dirty: false, changes: 0 } })
    assert.equal(codeLine(s), 'tether · agent/x → develop · 3 à frente · sem push · worktree limpo')
  })

  test('the line: delivered says where, by cherry-pick too; pushed, to push, dirty', () => {
    assert.deepEqual(codeBits(st({ ahead: 0, merged: true, mergedBy: 'history', pushed: true, toPush: 0 })), ['no develop', 'enviado'])
    assert.deepEqual(codeBits(st({ ahead: 2, merged: true, mergedBy: 'patches', pushed: true, toPush: 2 })), ['no develop por cherry-pick', '2 a enviar'])
    assert.deepEqual(codeBits(st({ ahead: 1, merged: false, pushed: true, toPush: 0, worktree: { path: 'x', dirty: true, changes: 1 } })), ['1 à frente', 'enviado', '1 alteração'])
    assert.deepEqual(codeBits(st({ ahead: 1, merged: false, pushed: true, worktree: { path: 'x', dirty: true, changes: 4 } })).slice(-1), ['4 alterações'])
  })

  test('the line: missing, gone branch, gone delivery', () => {
    assert.deepEqual(codeBits(st({ missing: true })), ['não está nesta máquina'])
    assert.deepEqual(codeBits(st({ branchGone: true })), ['ramo sumiu'])
    assert.deepEqual(codeBits(st({ deliveryGone: true, deliveryBranch: undefined, pushed: false })), ['ramo de entrega sumiu', 'sem push'])
    assert.equal(codeLine(st({ deliveryBranch: undefined, delivery: 'main', missing: true })), 'tether · agent/x → main · não está nesta máquina')
  })

  test('states line up with the effort\'s references; a reference not read yet stays', () => {
    const refs = [{ repo: { place: 'tether', rel: '' }, branch: 'agent/x', pr: 'https://x.test/1' }, { repo: { place: 'tether', rel: 'pkg' }, branch: 'b' }]
    const got = alignStates(refs, [st({ ahead: 1 })])
    assert.equal(got[0]!.read, true)
    assert.equal(got[0]!.state.pr, 'https://x.test/1')
    assert.equal(got[1]!.read, false)
    assert.equal(got[1]!.state.branch, 'b')
  })

  test('the card sign: ready outranks unsent; delivered or unread says nothing', () => {
    assert.equal(signalOf(undefined), undefined)
    assert.equal(signalOf([]), undefined)
    assert.equal(signalOf([st({ ahead: 0, merged: true, pushed: false })]), undefined, 'a delivered branch needs no copy at the remote')
    assert.equal(signalOf([st({ missing: true })]), undefined)
    assert.equal(signalOf([st({ ahead: 2, merged: false, pushed: true, toPush: 0 })])?.text, 'pronto, não entregue')
    assert.equal(signalOf([st({ ahead: 2, merged: false, pushed: false })])?.kind, 'ready')
    const u = signalOf([st({ ahead: 0, merged: false, pushed: true, toPush: 2 })])
    assert.equal(u?.kind, 'unsent')
    assert.equal(u?.text, 'não enviado')
    assert.equal(signalOf([st({ ahead: 0, merged: true }), st({ branch: 'y', ahead: 1, merged: false, pushed: true, toPush: 0 })])?.kind, 'ready', 'one repository is enough')
  })

  test('the reminder at Concluir names what is left, and is silent when all is delivered', () => {
    assert.equal(concludeReminder(undefined), undefined)
    assert.equal(concludeReminder([st({ ahead: 0, merged: true, pushed: true, worktree: { path: 'C:/wt', dirty: false, changes: 0 } })]), undefined)
    const l = leftovers([st({ ahead: 2, merged: false, pushed: false, worktree: { path: 'C:/wt', dirty: true, changes: 3 } })])
    assert.deepEqual(l, [
      'tether · agent/x: ramo não mesclado em develop (2 à frente)',
      'tether · agent/x: sem push',
      'tether · agent/x: worktree com 3 alterações em C:/wt',
    ])
    assert.match(concludeReminder([st({ ahead: 1, merged: false, pushed: true, toPush: 0, worktree: { path: 'C:/wt', dirty: false, changes: 0 } })])!, /^Sobrou: .*worktree aberto em C:\/wt/)
    assert.equal(concludeReminder([st({ missing: true })]), undefined)
    assert.match(concludeReminder([st({ ahead: 0, merged: true, worktree: { path: 'C:/wt', dirty: true, changes: 1 } })])!, /1 alteração em C:\/wt/, 'dirty remains even when delivered')
  })

  test('the acts: add, set and remove carry only what the person said', () => {
    assert.equal(addArgs('e_1', ' ', 'b', ''), undefined)
    assert.equal(addMissing('', 'b'), 'Escolha a pasta do repositório.')
    assert.equal(addMissing('C:/r', ' '), 'Diga o ramo do trabalho.')
    assert.deepEqual(addArgs('e_1', ' C:/r ', ' agent/x ', ' develop '), { effort: 'e_1', repo: 'C:/r', branch: 'agent/x', delivery: 'develop' })
    assert.deepEqual(addArgs('e_1', 'C:/r', 'b', ''), { effort: 'e_1', repo: 'C:/r', branch: 'b' })
    const c = { repo: { place: 'tether', rel: '' }, branch: 'a', delivery: 'develop', pr: 'https://x.test/1' }
    assert.equal(setArgs('e_1', c, { branch: 'a', delivery: 'develop', pr: 'https://x.test/1' }), undefined)
    assert.deepEqual(setArgs('e_1', c, { branch: 'b', delivery: '', pr: 'https://x.test/1' }), { effort: 'e_1', repo: { place: 'tether', rel: '' }, branch: 'b', delivery: '' })
    assert.deepEqual(setArgs('e_1', c, { branch: '', delivery: 'develop', pr: '' }), { effort: 'e_1', repo: { place: 'tether', rel: '' }, pr: '' })
    assert.deepEqual(removeArgs('e_1', c), { effort: 'e_1', repo: { place: 'tether', rel: '' } })
  })

  test('the terminal opens in the worktree, else in the repository', () => {
    assert.equal(terminalFolder({ path: 'C:/r', worktree: { path: 'C:/wt', dirty: false, changes: 0 } }), 'C:/wt')
    assert.equal(terminalFolder({ path: 'C:/r' }), 'C:/r')
    assert.equal(terminalFolder({}), undefined)
  })
})
