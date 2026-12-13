// The background process recipes (`contributes.procRecipes`): the manifest's checks over the whole catalog and the bad cases,
// the placeholders `${port}` and `${home}` filled, the free port picked from the ports view, the core's registry, and the pad
// "Processos"' "Receitas" model (one row per recipe in its own group, ▶ Ligar the only action, the start with the recipe's lease).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { fillPlaceholders, fillProcRecipe, pickRecipePort, ProcRecipeRegistry, procRecipeProblems, recipeProcName, type ContributedProcRecipe } from '../../app/renderer/proc-recipes.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { isRecipeId, RECIPE_ACTIONS, recipeLine, recipeProcOf, recipeRecord, recipeRowId, RECIPES, recipesSummary, startRecipe } from '../../extensions/processes/pad-recipes.ts'
import { manifest as processes } from '../../extensions/processes/manifest.ts'
import type { ProcRecipeContribution } from '../../extensions/types.ts'

const base: ProcRecipeContribution = {
  id: 'srv', label: 'Servidor', command: 'node', args: ['serve.js', '--port', '${port}'], env: { DATA: '${home}/srv' }, port: 4000,
  lease: { duration: '8h', reason: 'teste' },
}
const c: ContributedProcRecipe = { extension: 'demo', recipe: base }

describe('procRecipes: the manifest checks', () => {
  test('every recipe of the catalog passes', () => {
    for (const m of manifests) assert.deepEqual(procRecipeProblems(m.id, m.contributes?.procRecipes ?? []), [], m.id)
    assert.ok(manifests.some(m => m.contributes?.procRecipes?.length), 'at least one extension contributes a recipe')
  })

  test('a good recipe passes; each bad field is named', () => {
    assert.deepEqual(procRecipeProblems('demo', [base]), [])
    const bad = (r: Partial<ProcRecipeContribution>): string[] => procRecipeProblems('demo', [{ ...base, ...r } as ProcRecipeContribution])
    assert.match(bad({ id: 'Srv' }).join(), /id inválido/)
    assert.match(bad({ id: 'x'.repeat(70) }).join(), /id inválido/)
    assert.match(bad({ label: ' ' }).join(), /sem label/)
    assert.match(bad({ command: '' }).join(), /sem command/)
    assert.match(bad({ args: ['${user}'] }).join(), /marcador desconhecido \$\{user\}/)
    assert.match(bad({ env: { 'A-B': 'x' } }).join(), /nome inválido/)
    assert.match(bad({ port: undefined }).join(), /usa \$\{port\} e precisa de port/)
    assert.match(bad({ args: ['x'], port: 4000 }).join(), /declara port sem usar/)
    assert.match(bad({ cwd: 'relativa' }).join(), /cwd precisa ser absoluto/)
    assert.deepEqual(bad({ cwd: '${home}/x' }), [])
    assert.match(bad({ lease: { duration: 'logo', reason: 'x' } }).join(), /lease.duration/)
    assert.match(bad({ lease: { duration: '24h', reason: '' } }).join(), /lease sem motivo/)
    assert.match(procRecipeProblems('demo', [base, base]).join(), /id repetido/)
  })
})

describe('procRecipes: filling', () => {
  test('${port} and ${home} everywhere they may be; the process name; cwd defaults to the home; the port declared', () => {
    const f = fillProcRecipe({ ...base, description: 'um servidor' }, { home: 'C:\\h', port: 4002 })
    assert.deepEqual(f, { command: 'node', args: ['serve.js', '--port', '4002'], cwd: 'C:\\h', env: { DATA: 'C:\\h/srv' }, ports: [4002], description: 'um servidor' })
    assert.equal(recipeProcName('demo', 'srv'), 'demo-srv')
  })

  test('one pass: a value holding a placeholder is not read again; no port, no ports', () => {
    assert.equal(fillPlaceholders('${home}:${port}', { home: '${port}', port: 1 }), '${port}:1')
    assert.deepEqual(fillProcRecipe({ ...base, args: ['x'], port: undefined }, { home: '/h' }).ports, [])
  })

  test('the free port: the preferred one, else the next nothing listens on nor another process declares', () => {
    assert.equal(pickRecipePort([], 4000, 'demo-srv'), 4000)
    assert.equal(pickRecipePort([{ port: 4000, listening: true }, { port: 4001, listening: false, declaredBy: [{ name: 'other' }] }], 4000, 'demo-srv'), 4002)
    assert.equal(pickRecipePort([{ port: 4000, listening: false, declaredBy: [{ name: 'demo-srv' }] }], 4000, 'demo-srv'), 4000, 'its own stopped process does not hold it')
    const all = Array.from({ length: 100 }, (_, i) => ({ port: 4000 + i, listening: true }))
    assert.equal(pickRecipePort(all, 4000, 'demo-srv'), undefined)
  })
})

describe('procRecipes: the registry', () => {
  test('declares, tells, takes back; refuses an invalid recipe', () => {
    const reg = new ProcRecipeRegistry()
    let told = 0
    reg.onDidChange(() => { told++ })
    const d = reg.declare('demo', [base])
    assert.deepEqual(reg.all(), [c])
    d.dispose()
    assert.deepEqual(reg.all(), [])
    assert.equal(told, 2)
    assert.throws(() => reg.declare('demo', [{ ...base, port: undefined }]), /receitas de processo inválidas/)
    assert.deepEqual(reg.all(), [])
  })
})

describe('the pad\'s "Receitas"', () => {
  test('a recipe is an active row of its own group, the command line with env names only, ▶ Ligar its only action', () => {
    const r = recipeRecord({ extension: 'demo', recipe: { ...base, env: { DATA: '${home}/srv', SECRET_LOOKING: 'v4lue' } } }, undefined)
    assert.equal(r.owner, RECIPES)
    assert.equal(r.state, 'active')
    assert.equal(r.title, 'Servidor')
    assert.equal(r.sub, 'node serve.js --port ${port} · + DATA, SECRET_LOOKING')
    assert.ok(!r.sub!.includes('v4lue'))
    assert.ok(isRecipeId(r.id) && r.id === recipeRowId(c) && recipeProcOf(r.id) === 'demo-srv')
    assert.ok(!isRecipeId('demo-srv'))
    assert.deepEqual(RECIPE_ACTIONS.map(a => [a.id, a.tip]), [['recipe-start', 'Ligar']])
    assert.equal(recipeRecord(c, { busy: true }).sub, 'Ligando…')
    assert.equal(recipeRecord(c, { error: 'porta ocupada' }).sub, 'porta ocupada')
    assert.notEqual(recipeRecord(c, { error: 'x' }).sig, recipeRecord(c, undefined).sig)
    assert.equal(recipesSummary(1), '1 receita')
    assert.equal(recipesSummary(2), '2 receitas')
    assert.equal(recipeLine({ extension: 'x', recipe: { ...base, env: {} } }), 'node serve.js --port ${port}')
  })

  test('Ligar: home and a free port filled, one create with the recipe\'s lease; a refusal comes back as text', async () => {
    const created: unknown[] = []
    const deps = {
      home: async () => 'C:\\h',
      ports: async () => ({ rows: [{ port: 4000, listening: true }] }),
      create: async (name: string, recipe: unknown, lease: unknown) => { created.push({ name, recipe, lease }); return {} },
    }
    assert.deepEqual(await startRecipe(c, deps), { ok: true, name: 'demo-srv', port: 4001 })
    assert.deepEqual(created, [{ name: 'demo-srv', recipe: { command: 'node', args: ['serve.js', '--port', '4001'], cwd: 'C:\\h', env: { DATA: 'C:\\h/srv' }, ports: [4001] }, lease: { duration: '8h', reason: 'teste' } }])
    assert.deepEqual(await startRecipe(c, { ...deps, create: async () => ({ error: 'já rodando' }) }), { ok: false, error: 'já rodando' })
    assert.deepEqual(await startRecipe(c, { ...deps, ports: async () => ({ error: 'sem tetherd' }) }), { ok: false, error: 'sem tetherd' })
    const noHome = await startRecipe(c, { ...deps, home: async () => { throw new Error('off') } })
    assert.equal(noHome.ok, false)
    assert.equal(created.length, 1, 'nothing created after the first')
  })

  test('the processes extension has a daemon half (the home for ${home})', () => {
    assert.deepEqual(processes.hosts, ['renderer', 'daemon'])
  })
})
