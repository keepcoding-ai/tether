// The "⋮" of the preview bars lists each action once: the bar's rows and the tab menu's rows of the same action share one id,
// one icon and one label (extensions/note/renderer.ts showPreviewMenu, app/renderer/{html,image}-preview-panel.ts barEntries).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { barMenuRows } from '../../app/renderer/bar-menu-rows.ts'

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const ACTIONS = ['Ver código', 'Abrir no navegador', 'Recarregar a página', 'Recarregar a imagem']

/** Every `{ id: …, icon: …, label: '…'` row of a source whose label is one of the preview actions: label → "id | icon". */
function rowsOf(src: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const m of src.matchAll(/\{ id: ([^,]+), icon: ([^,]+), label: '([^']+)'/g)) {
    if (!ACTIONS.includes(m[3] ?? '')) continue
    const set = out.get(m[3]!) ?? new Set<string>()
    set.add(`${m[1]} | ${m[2]}`)
    out.set(m[3]!, set)
  }
  return out
}

test('barMenuRows drops a tab row whose id is a bar row, keeps the rest and the separators', () => {
  const run = (): void => {}
  const rows = barMenuRows(
    [{ id: 'a', icon: 'x', label: 'A', run }, { id: 'b', icon: 'x', label: 'B', run }],
    [{ id: 'a', icon: 'x', label: 'A', run }, { id: 'c', icon: 'x', label: 'C', run }, 'sep', { id: 'd', icon: 'x', label: 'D', run }],
  )
  assert.deepEqual(rows.map(r => (typeof r === 'string' ? r : r.id)), ['a', 'b', 'sep', 'c', 'sep', 'd'])
})

test('the preview tab menu defines each bar action with the bar id and icon; each "⋮" goes through barMenuRows', () => {
  const bar = new Map<string, Set<string>>()
  for (const f of ['app/renderer/html-preview-panel.ts', 'app/renderer/image-preview-panel.ts']) {
    for (const [label, keys] of rowsOf(read(f))) bar.set(label, new Set([...(bar.get(label) ?? []), ...keys]))
  }
  const noteSrc = read('extensions/note/renderer.ts')
  const tab = rowsOf(noteSrc)
  assert.ok(tab.size >= 3, 'the tab menu actions were not found')
  for (const [label, keys] of tab) {
    for (const key of keys) {
      // "Ver código" is one row built per kind: its id is an expression over the kind, checked below.
      if (key.includes('preview.kind')) continue
      assert.ok(bar.get(label)?.has(key), `${label}: the tab menu row ${key} differs from the bar's ${[...(bar.get(label) ?? [])].join(' / ')}`)
    }
  }
  assert.match(noteSrc, /'note\.html-source' : 'note\.image-source', icon: preview\.kind === 'md' \? 'note-pencil' : 'brackets-curly'/)
  assert.equal([...noteSrc.matchAll(/rows \?\? all, opener/g)].length, 3, 'each "⋮" opens the rows its bar reads (barMenuRows, in the panel)')
  assert.doesNotMatch(noteSrc, /\[\.\.\.own, 'sep'/)
})
