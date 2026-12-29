// The code of an effort (extensions/efforts/daemon/{git,code}.ts, ops, verbs, requests) over REAL git: a repository, a bare remote,
// branches and a worktree made at once in a temporary folder (never the user's repositories, home or tether). The executor's own
// `gitRun` operation is the runner, so the operation is proved too.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { createCodeKit } from '../../extensions/efforts/daemon/code.ts'
import { createCodeReader, worktreesByBranch, type GitRunner } from '../../extensions/efforts/daemon/git.ts'
import { addCode, codeMany, codeOf, codeProbe, createEffort, readEffort, removeCode, setCode, type EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { EFFORT_REQUESTS, registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { EFFORT_VERBS } from '../../extensions/efforts/daemon/verbs.ts'
import { failOf } from '../../extensions/efforts/daemon/verbs/common.ts'
import type { Author } from '../../extensions/efforts/rules.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { gitOps } from '../../src/exec/ops-git.ts'

const GUGA: Author = { id: 'user', name: 'Guga' }
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const commit = async (cwd: string, file: string, msg: string): Promise<void> => { await writeFile(join(cwd, file), `${msg}\n`); git(cwd, 'add', file); git(cwd, 'commit', '-q', '-m', msg) }
const same = (a: string | undefined, b: string): boolean => a !== undefined && normalize(a).toLowerCase() === normalize(b).toLowerCase()
const slot = (slotId: string, name: string): SlotState => ({ slotId, kind: 'claude', name, cwd: '/x' }) as unknown as SlotState
const data = (r: { data?: unknown }): Record<string, any> => r.data as Record<string, any>

describe('efforts code, over real git', () => {
  let base: string
  let repo: string
  let wt: string
  let tetherHome: string
  let ctx: EffortsCtx
  let calls: string[][]
  let clock: { t: number }
  const homes: string[] = []

  before(async () => {
    base = await mkdtemp(join(tmpdir(), 'tether-efforts-code-'))
    homes.push(base)
    repo = join(base, 'repo')
    wt = join(base, 'wt')
    tetherHome = join(base, 'tetherhome')
    const remote = join(base, 'remote.git')
    await mkdir(repo, { recursive: true })
    git(base, 'init', '-q', '--bare', '-b', 'develop', remote)
    git(repo, 'init', '-q', '-b', 'develop')
    await commit(repo, 'a.txt', 'init')
    git(repo, 'remote', 'add', 'origin', remote)
    git(repo, 'push', '-q', '-u', 'origin', 'develop')
    git(repo, 'remote', 'set-head', 'origin', 'develop')
    // merged by history
    git(repo, 'checkout', '-q', '-b', 'agent/done')
    await commit(repo, 'd.txt', 'done 1')
    git(repo, 'checkout', '-q', 'develop')
    git(repo, 'merge', '-q', '--no-ff', 'agent/done', '-m', 'merge done')
    // merged by patches (cherry-picked: other hash)
    git(repo, 'checkout', '-q', '-b', 'agent/picked', 'develop')
    await commit(repo, 'p.txt', 'picked 1')
    git(repo, 'checkout', '-q', 'develop')
    await commit(repo, 'dev1.txt', 'develop moves on') // so the pick is a new commit, not the same one
    git(repo, 'cherry-pick', 'agent/picked')
    // local only, never pushed
    git(repo, 'checkout', '-q', '-b', 'agent/local', 'develop')
    await commit(repo, 'l.txt', 'local 1')
    git(repo, 'checkout', '-q', 'develop')
    // the work: open in a worktree, 4 commits (the last one not pushed), one uncommitted file
    git(repo, 'worktree', 'add', '-q', '-b', 'agent/work', wt, 'develop')
    for (const n of [1, 2, 3]) await commit(wt, `w${n}.txt`, `work ${n}`)
    git(wt, 'push', '-q', '-u', 'origin', 'agent/work')
    await commit(wt, 'w4.txt', 'work 4')
    await writeFile(join(wt, 'dirty.txt'), 'x')

    const store = openEffortsStore({ io: fsIo, home: tetherHome })
    await store.ready
    calls = []
    clock = { t: 1_000_000 }
    const run: GitRunner = (cwd, args) => { calls.push(args); return gitOps.gitRun(cwd, args) }
    const slots = new Map([['a1', slot('a1', 'Ana')]])
    ctx = {
      store, slots: { get: (id: string) => slots.get(id), list: () => [...slots.values()] } as never, channels: () => undefined, log: () => {},
      code: createCodeKit({ run, io: fsIo, home: tetherHome, place: { homedir: join(base, 'nohome') }, reader: { now: () => clock.t } }),
    }
  })
  after(async () => { for (const h of homes) await rm(h, { recursive: true, force: true }) })

  test('the executor operation answers, and never throws', async () => {
    assert.equal((await gitOps.gitRun(repo, ['rev-parse', '--is-inside-work-tree'])).out.trim(), 'true')
    assert.equal((await gitOps.gitRun(join(base, 'does-not-exist'), ['status'])).code, null)
    assert.notEqual((await gitOps.gitRun(base, ['rev-parse', '--git-dir'])).code, 0)
  })

  test('a worktree list is read by the branch each one has open', () => {
    const m = worktreesByBranch('worktree C:/r\nHEAD abc\nbranch refs/heads/develop\n\nworktree C:/w\nHEAD def\nbranch refs/heads/agent/x\n\nworktree C:/b\nbare\n\nworktree C:/gone\nHEAD 1\nbranch refs/heads/old\nprunable gitdir file points to non-existent location\n\nworktree C:/d\nHEAD 2\ndetached\n')
    assert.deepEqual([...m], [['refs/heads/develop', 'C:/r'], ['refs/heads/agent/x', 'C:/w']])
  })

  let effortId = ''

  test('a repository is added from a folder of its worktree and kept as a place, never as a path', async () => {
    const e = await createEffort(ctx, GUGA, { title: 'Código', owner: 'a1' })
    effortId = e.id
    const after = await addCode(ctx, GUGA, e.id, { repo: wt, branch: 'agent/work', pr: 'https://example.test/pr/1' })
    assert.deepEqual(after.code, [{ repo: { place: 'repo', rel: '' }, branch: 'agent/work', pr: 'https://example.test/pr/1' }], 'the main repository, not the worktree')
    const text = await readFile(join(tetherHome, 'efforts', e.id, 'EFFORT.md'), 'utf8')
    const flat = (s: string): string => s.replace(/\\\\/g, '/').replace(/\\/g, '/').toLowerCase()
    assert.ok(!flat(text).includes(flat(base)), 'no absolute path in the data')
    const places = JSON.parse(await readFile(join(tetherHome, 'places.json'), 'utf8')) as { places: Record<string, string> }
    assert.ok(same(places.places.repo, repo), 'the map of this machine knows where the place is')
    const act = await ctx.store.activity(e.id, {})
    assert.ok(act.some((a) => a.kind === 'change' && a.field === 'code' && a.to?.startsWith('repo · agent/work → padrão')))
    assert.deepEqual((await readEffort(ctx, e.id)).effort.code, after.code, 'read brings the stored list, without git')
  })

  test('what git says: ahead, subjects, not merged, pushed (one to push), the worktree and its changes', async () => {
    const r = await codeOf(ctx, effortId)
    assert.equal(r.effort, effortId)
    const s = r.code[0]!
    assert.equal(s.missing, undefined)
    assert.ok(same(s.path, repo))
    assert.equal(s.deliveryBranch, 'develop', "origin's HEAD")
    assert.equal(s.ahead, 4)
    assert.deepEqual(s.subjects, ['work 4', 'work 3', 'work 2', 'work 1'])
    assert.equal(s.merged, false)
    assert.equal(s.pushed, true)
    assert.equal(s.toPush, 1)
    assert.equal(s.toPull, 0)
    assert.ok(same(s.worktree?.path, wt), `worktree ${s.worktree?.path}`)
    assert.deepEqual({ dirty: s.worktree?.dirty, changes: s.worktree?.changes }, { dirty: true, changes: 1 })
    assert.equal(s.pr, 'https://example.test/pr/1')
  })

  test('from afar `fresh` is not heard: the cache answers', async () => {
    const handlers = new Map<string, (a: unknown, ctx: { client: string }) => Promise<any>>()
    registerEffortRequests({ requests: { handle: (name: string, fn: never) => { handlers.set(name, fn); return { dispose: () => {} } } } } as never, Promise.resolve(ctx))
    await codeOf(ctx, effortId)
    const n = calls.length
    await handlers.get('code')!({ effort: effortId, fresh: true }, { client: 'remote' })
    await handlers.get('code_many')!({ efforts: [effortId], fresh: true }, { client: 'remote' })
    assert.equal(calls.length, n, 'cached')
    await handlers.get('code')!({ effort: effortId, fresh: true }, { client: 'app' })
    assert.ok(calls.length > n, 'the app is heard')
  })

  test('the second read inside the validity runs no git; `fresh` and the end of the validity do', async () => {
    await codeOf(ctx, effortId)
    const n = calls.length
    await codeOf(ctx, effortId)
    await codeOf(ctx, effortId)
    assert.equal(calls.length, n, 'cached')
    await codeOf(ctx, effortId, true)
    assert.ok(calls.length > n, 'fresh asks again')
    const m = calls.length
    clock.t += 31_000
    await codeOf(ctx, effortId)
    assert.ok(calls.length > m, 'stale asks again')
  })

  test('merged by history, merged by patches (cherry-pick), and never pushed', async () => {
    const e = await createEffort(ctx, GUGA, { title: 'Outros', owner: 'a1' })
    await addCode(ctx, GUGA, e.id, { repo: join(repo, '.'), branch: 'agent/done' })
    const done = (await codeOf(ctx, e.id)).code[0]!
    assert.deepEqual({ ahead: done.ahead, merged: done.merged, by: done.mergedBy, wt: done.worktree }, { ahead: 0, merged: true, by: 'history', wt: undefined })
    await setCode(ctx, GUGA, e.id, { repo: repo, branch: 'agent/picked' })
    const picked = (await codeOf(ctx, e.id, true)).code[0]!
    assert.deepEqual({ ahead: picked.ahead, merged: picked.merged, by: picked.mergedBy }, { ahead: 1, merged: true, by: 'patches' })
    await setCode(ctx, GUGA, e.id, { repo: 'repo', branch: 'agent/local' })
    const local = (await codeOf(ctx, e.id, true)).code[0]!
    assert.deepEqual({ ahead: local.ahead, merged: local.merged, pushed: local.pushed, toPush: local.toPush }, { ahead: 1, merged: false, pushed: false, toPush: undefined })
    await setCode(ctx, GUGA, e.id, { repo: repo, branch: 'agent/nope' })
    assert.equal((await codeOf(ctx, e.id, true)).code[0]!.branchGone, true)
    const act = (await ctx.store.activity(e.id, {})).filter((a) => a.field === 'code')
    assert.equal(act.length, 4, 'one entry per change: the add and three sets')
    assert.ok(act.some((a) => a.from?.startsWith('repo · agent/picked') && a.to?.startsWith('repo · agent/local')))
  })

  test('the delivery branch is the effort\'s when it names one; one that does not exist is told', async () => {
    const e = await createEffort(ctx, GUGA, { title: 'Entrega', owner: 'a1' })
    await addCode(ctx, GUGA, e.id, { repo, branch: 'agent/work', delivery: 'agent/done' })
    const s = (await codeOf(ctx, e.id)).code[0]!
    assert.equal(s.deliveryBranch, 'agent/done')
    assert.equal(s.delivery, 'agent/done')
    await setCode(ctx, GUGA, e.id, { repo, delivery: 'nowhere' })
    const gone = (await codeOf(ctx, e.id, true)).code[0]!
    assert.deepEqual({ d: gone.deliveryBranch, g: gone.deliveryGone, ahead: gone.ahead }, { d: 'nowhere', g: true, ahead: undefined })
    await setCode(ctx, GUGA, e.id, { repo, delivery: null, pr: null })
    const back = (await codeOf(ctx, e.id, true)).code[0]!
    assert.deepEqual({ d: back.deliveryBranch, own: back.delivery }, { d: 'develop', own: undefined })
  })

  test('a repository that is not on this machine is `missing`, without error; a folder that went away too', async () => {
    const e = await createEffort(ctx, GUGA, { title: 'Ausente', owner: 'a1' })
    await addCode(ctx, GUGA, e.id, { repo: 'outro-pc:projetos/x', branch: 'agent/y' })
    const away = await codeOf(ctx, e.id)
    assert.deepEqual(away.code.map((c) => ({ place: c.repo.place, missing: c.missing })), [{ place: 'outro-pc', missing: true }])
    const gone = join(base, 'will-vanish')
    await mkdir(gone)
    git(gone, 'init', '-q')
    await addCode(ctx, GUGA, e.id, { repo: gone, branch: 'main' })
    await rm(gone, { recursive: true, force: true })
    const after = await codeOf(ctx, e.id, true)
    assert.deepEqual(after.code.map((c) => c.missing), [true, true])
    await assert.rejects(addCode(ctx, GUGA, e.id, { repo: base, branch: 'x' }), (er: { code?: string }) => er.code === 'not-a-repo')
  })

  test('the checks: duplicate repository, bad branch, no such repository in the effort, nothing to change', async () => {
    const e = await createEffort(ctx, GUGA, { title: 'Regras', owner: 'a1' })
    await addCode(ctx, GUGA, e.id, { repo, branch: 'agent/work' })
    const code = (er: unknown): string | undefined => (er as { code?: string }).code
    await assert.rejects(addCode(ctx, GUGA, e.id, { repo: wt, branch: 'x' }), (er) => code(er) === 'code-exists')
    await assert.rejects(addCode(ctx, GUGA, e.id, { repo: 'tether', branch: '--evil' }), (er) => code(er) === 'bad-branch')
    await assert.rejects(addCode(ctx, GUGA, e.id, { repo: 'Tether!', branch: 'x' }), (er) => code(er) === 'bad-repo')
    await assert.rejects(setCode(ctx, GUGA, e.id, { repo: 'tether', branch: 'x' }), (er) => code(er) === 'no-code')
    await assert.rejects(setCode(ctx, GUGA, e.id, { repo }), (er) => code(er) === 'bad-request')
    await assert.rejects(removeCode(ctx, GUGA, e.id, 'tether'), (er) => code(er) === 'no-code')
    const left = await removeCode(ctx, GUGA, e.id, wt)
    assert.equal(left.code, undefined, 'the last repository goes: the effort has no code')
    assert.equal((await codeOf(ctx, e.id)).code.length, 0)
    await assert.rejects(codeOf({ ...ctx, code: undefined }, e.id), (er) => code(er) === 'code-off')
  })

  test('code-probe tells the branch of a folder, none for a detached HEAD, and repo:false for a loose folder', async () => {
    const loose = join(base, 'loose')
    await mkdir(loose, { recursive: true })
    assert.deepEqual(await codeProbe(ctx, loose), { repo: false })
    assert.deepEqual(await codeProbe(ctx, join(base, 'nope')), { repo: false })
    assert.deepEqual(await codeProbe(ctx, wt), { repo: true, branch: 'agent/work' })
    const fresh = join(base, 'fresh')
    await mkdir(fresh, { recursive: true })
    git(fresh, 'init', '-q', '-b', 'agent/novo')
    assert.deepEqual(await codeProbe(ctx, fresh), { repo: true, branch: 'agent/novo' }, 'a repository with no commit yet')
    const det = join(base, 'det')
    git(repo, 'worktree', 'add', '-q', '--detach', det, 'develop')
    assert.deepEqual(await codeProbe(ctx, det), { repo: true })
    const caller = { slotId: 'a1', state: slot('a1', 'Ana'), proven: true, via: 'mcp' } as never
    const v = await EFFORT_VERBS.find((x) => x.name === 'code-probe')!.run(ctx, caller, { path: wt })
    assert.equal(data(v).branch, 'agent/work')
    const viaScreen = (await EFFORT_REQUESTS.find(([n]) => n === 'code_probe')![1](ctx, GUGA, { path: loose })) as { repo: boolean }
    assert.equal(viaScreen.repo, false)
  })

  test('code-many answers for several efforts, tells the unknown ones, and has a ceiling', async () => {
    const a = await createEffort(ctx, GUGA, { title: 'Sem código', owner: 'a1' })
    const r = await codeMany(ctx, [effortId, a.id, 'e_nope', effortId, '../x'])
    assert.deepEqual(r.efforts.map((x) => [x.id, x.code.length]), [[effortId, 1], [a.id, 0]])
    assert.deepEqual(r.unknown, ['e_nope', '../x'])
    await assert.rejects(codeMany(ctx, Array.from({ length: 51 }, (_, i) => `e_${i}`)), (er: { code?: string }) => er.code === 'too-many')
  })

  test('the verbs and the screen\'s requests do the same, and tell Activity', async () => {
    const def = (name: string) => EFFORT_VERBS.find((v) => v.name === name)!
    const caller = { slotId: 'a1', state: slot('a1', 'Ana'), proven: true, via: 'mcp' } as never
    // as the door runs a verb: an error with a code becomes the verb's error result
    const verb = (name: string) => ({ run: (c: EffortsCtx, who: never, args: Record<string, unknown>) => def(name).run(c, who, args).catch(failOf) })
    const req = (name: string) => EFFORT_REQUESTS.find(([n]) => n === name)![1]
    const e = await createEffort(ctx, GUGA, { title: 'Verbos', owner: 'a1' })
    for (const n of ['code-add', 'code-set', 'code-remove', 'code', 'code-many']) assert.ok(def(n), n)
    for (const n of ['code_add', 'code_set', 'code_remove', 'code', 'code_many']) assert.ok(EFFORT_REQUESTS.some(([x]) => x === n), n)

    const added = await verb('code-add').run(ctx, caller, { effort: e.id, repo, branch: 'agent/work', delivery: 'develop' })
    assert.equal(data(added).effort.code[0].delivery, 'develop')
    const set = await verb('code-set').run(ctx, caller, { effort: e.id, repo: 'repo', pr: 'https://example.test/pr/9' })
    assert.equal(data(set).effort.code[0].pr, 'https://example.test/pr/9')
    const read = await verb('code').run(ctx, caller, { effort: e.id })
    assert.equal(data(read).code[0].ahead, 4)
    assert.match(read.text, /repo · agent\/work → develop · 4 commits à frente · /)
    const many = await verb('code-many').run(ctx, caller, { efforts: [e.id] })
    assert.equal(data(many).efforts[0].code[0].worktree.dirty, true)
    const bad = await verb('code-add').run(ctx, caller, { effort: e.id, repo, branch: 'x' })
    assert.equal(data(bad).error, 'code-exists')
    const removed = await verb('code-remove').run(ctx, caller, { effort: e.id, repo })
    assert.equal(data(removed).effort.code, undefined)

    // the screen: the same names with `_`, the repository as a place object
    await req('code_add')(ctx, GUGA, { effort: e.id, repo: { place: 'repo', rel: '' }, branch: 'agent/done' })
    await req('code_set')(ctx, GUGA, { effort: e.id, repo: 'repo', delivery: 'main' })
    const viaScreen = (await req('code')(ctx, GUGA, { effort: e.id })) as Awaited<ReturnType<typeof codeOf>>
    assert.equal(viaScreen.code[0]!.delivery, 'main')
    assert.equal(viaScreen.code[0]!.deliveryGone, true)
    await req('code_remove')(ctx, GUGA, { effort: e.id, repo: { place: 'repo', rel: '' } })
    const fields = (await ctx.store.activity(e.id, {})).filter((a) => a.field === 'code').map((a) => `${a.byName}:${a.from ? 'from ' : ''}${a.to ? 'to' : 'gone'}`)
    assert.deepEqual([...fields].sort(), ['Ana:from gone', 'Ana:from to', 'Ana:to', 'Guga:from gone', 'Guga:from to', 'Guga:to'], 'every change names who did it')
  })
})

describe('efforts code, the cost', () => {
  /** A runner that answers like a small repository and records how many ran at once, in all and per folder. */
  function fake() {
    let active = 0
    let peak = 0
    const per = new Map<string, number>()
    let peakPer = 0
    const total = { n: 0 }
    const run: GitRunner = async (cwd, args) => {
      total.n++
      active++; peak = Math.max(peak, active)
      per.set(cwd, (per.get(cwd) ?? 0) + 1); peakPer = Math.max(peakPer, per.get(cwd)!)
      await new Promise((r) => setTimeout(r, 15))
      active--; per.set(cwd, per.get(cwd)! - 1)
      if (args[0] === 'for-each-ref') return { code: 0, out: args.filter((a) => a.startsWith('refs/') && !a.endsWith('/HEAD')).map((a) => `${a}\t`).join('\n') + '\n' }
      if (args[0] === 'rev-list' && args[1] === '--count') return { code: 0, out: '2\n' }
      if (args[0] === 'log') return { code: 0, out: 'two\none\n' }
      if (args[0] === 'cherry') return { code: 0, out: '+ a\n+ b\n' }
      if (args[0] === 'rev-list') return { code: 0, out: '0\t2\n' }
      return { code: 0, out: '' }
    }
    return { run, peak: () => peak, peakPer: () => peakPer, total }
  }

  test('at most 4 git processes at once in all, and one read at a time per repository', async () => {
    const f = fake()
    const reader = createCodeReader({ run: f.run })
    const reads = [
      ...Array.from({ length: 12 }, (_, i) => reader.read(`/r${i}`, 'b', undefined)),
      ...Array.from({ length: 5 }, (_, i) => reader.read('/same', `b${i}`, undefined)), // five branches of one repository
    ]
    const all = await Promise.all(reads)
    assert.ok(all.every((x) => x.ahead === 2 && x.pushed === true))
    assert.ok(f.peak() <= 4, `peak ${f.peak()}`)
    assert.ok(f.peak() > 1, 'but they do overlap')
    assert.equal(f.peakPer(), 1, 'a repository is read one at a time')
  })

  test('the answers kept are bounded, and reads of the same question at once share one', async () => {
    const f = fake()
    const reader = createCodeReader({ run: f.run, maxEntries: 5 })
    await Promise.all(Array.from({ length: 20 }, (_, i) => reader.read(`/r${i}`, 'b', undefined)))
    assert.ok(reader.size() <= 5, `size ${reader.size()}`)
    const f2 = fake()
    const r2 = createCodeReader({ run: f2.run })
    await Promise.all(Array.from({ length: 10 }, () => r2.read('/one', 'b', undefined)))
    const once = f2.total.n
    await Promise.all(Array.from({ length: 10 }, () => r2.read('/one', 'b', undefined)))
    assert.equal(f2.total.n, once)
  })
})
