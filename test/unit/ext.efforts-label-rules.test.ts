// The label editor's pure rules: the palette as hex, the free colour field, the icon search, the counts and the removal's words.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contrastRatio, isColor } from '../../extensions/efforts/rules.ts'
import {
  effortsCount, hueHex, ICON_CAP, iconChoices, INK, matchLabels, readHex, removeQuestion, TONES, toneName, usesByLabel, WHITE,
} from '../../extensions/efforts/renderer/label-rules.ts'

test('the palette: the 12 tones plus white and near-black, all valid #rrggbb', () => {
  assert.equal(TONES.length, 14)
  assert.ok(TONES.every(t => isColor(t.hex)))
  assert.equal(new Set(TONES.map(t => t.hex)).size, 14, 'no two tones are the same colour')
  assert.deepEqual(TONES.slice(-2).map(t => t.hex), [WHITE, INK])
  assert.equal(WHITE, '#ffffff')
  assert.equal(INK, '#16181d')
  assert.ok(contrastRatio(WHITE, INK) > 12)
  assert.equal(toneName(hueHex('blue')), 'azul')
  assert.equal(toneName('#123456'), '#123456')
})

test('the free colour field reads #rrggbb with or without the hash and refuses the rest', () => {
  assert.equal(readHex('#FFAA00'), '#ffaa00')
  assert.equal(readHex(' 12ab34 '), '#12ab34')
  assert.equal(readHex('#fff'), undefined)
  assert.equal(readHex('#12ab3'), undefined)
  assert.equal(readHex('verde'), undefined)
  assert.equal(readHex(''), undefined)
})

test('icons: an empty search shows the first ones, a search narrows, and the cap holds', () => {
  const catalog = Array.from({ length: 300 }, (_, i) => ({ n: `icon-${i}`, pt: i === 7 ? 'coração' : `ícone ${i}`, en: i === 7 ? 'heart' : `icon ${i}` }))
  assert.equal(iconChoices(catalog, '').length, ICON_CAP)
  assert.equal(iconChoices(catalog, '')[0], 'icon-0')
  assert.equal(iconChoices(catalog, 'coracao')[0], 'icon-7', 'accents do not matter')
  assert.deepEqual(iconChoices(catalog, 'zzzz'), [])
})

test('uses: the efforts per label, and the words that say it', () => {
  const m = usesByLabel([{ labels: ['a', 'b'] }, { labels: ['a'] }, { labels: [] }])
  assert.equal(m.get('a'), 2)
  assert.equal(m.get('b'), 1)
  assert.equal(m.get('c'), undefined)
  assert.equal(effortsCount(0), 'nenhuma frente')
  assert.equal(effortsCount(1), '1 frente')
  assert.equal(effortsCount(3), '3 frentes')
  assert.equal(removeQuestion('Urgente', 3, true), 'Remover “Urgente”? Sai de 3 frentes e da barra.')
  assert.equal(removeQuestion('Urgente', 1, false), 'Remover “Urgente”? Sai de 1 frente.')
})

test('the popover search ignores case and accents', () => {
  const ls = [{ text: 'Revisão' }, { text: 'Urgente' }]
  assert.deepEqual(matchLabels(ls, 'revisao'), [ls[0]])
  assert.deepEqual(matchLabels(ls, ''), ls)
  assert.deepEqual(matchLabels(ls, 'xyz'), [])
})
