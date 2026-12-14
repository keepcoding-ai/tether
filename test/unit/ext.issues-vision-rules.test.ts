// The rules of the vision's text (extensions/issues/vision-rules.ts): reading, writing without touching the rest, the swap, the link and the coverage.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { IssueError } from '../../extensions/issues/rules.ts'
import { coverVision, readVision, readWhy, swapDescription, swapVisionText, visionText, withoutVision, writeVision, writeWhy } from '../../extensions/issues/vision-rules.ts'

const refused = (words: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === 'bad-arg' && words.test(e.message)
const ids = (d: string): string[] => readVision(d)!.topics.map((t) => `${t.id}${t.implicit ? '?' : ''} ${t.text}`)
const same = (d: string): string => { const v = readVision(d)!; return writeVision(d, { phrase: v.phrase, topics: v.topics }) }
const topicsOf = (d: string): { id: string; text: string }[] => readVision(d)!.topics.map(({ id, text }) => ({ id, text }))

const WHOLE = [
  'Antes de tudo.', '',
  '## Visão (da Bia)', '',
  'Como Bia eu quero achar a receita', 'sem procurar:', '',
  '- v1: a busca acha pelo nome.', '  E pelo ingrediente.',
  '- v2: a lista fica onde estava.', '',
  'Nas palavras dela: "sumiu tudo".', '',
  'O que ela mostrou:', '- a tela da busca', '- a tela da lista', '',
  '### Nota', 'Fica para depois.', '',
  '## Como está hoje', '', '- v9: isto não é da visão', '',
].join('\n')
const BARE = '## Visão\n\nComo Bia eu quero cozinhar:\n\n- um forno quente\n- uma mesa limpa\n\nFim.\n'

describe('reading', () => {
  test('phrase, topics and everything else, from a block in the middle', () => {
    assert.deepEqual(readVision(WHOLE), {
      phrase: 'Como Bia eu quero achar a receita sem procurar:',
      topics: [
        { id: 'v1', text: 'a busca acha pelo nome. E pelo ingrediente.', implicit: false },
        { id: 'v2', text: 'a lista fica onde estava.', implicit: false },
      ],
      rest: 'Nas palavras dela: "sumiu tudo".\n\nO que ela mostrou:\n- a tela da busca\n- a tela da lista\n\n### Nota\nFica para depois.',
    })
  })

  test('which titles are the vision', () => {
    for (const t of ['## Visão', '## visao', '## VISÃO', '## Visa\u0303o', '## Visão (da Bia)', '## Visão: o forno', '## Visão da Bia', '## Visão do time', '## Visão de hoje', '## **Visão**', '## Visão ##']) assert.equal(readVision(`${t}\nOi`)?.phrase, 'Oi', t)
    for (const t of ['# Visão', '### Visão', '## Visão geral', '## Visões', '## A Visão', '##Visão', 'Visão', '## Visão demorada']) assert.equal(readVision(`${t}\nOi`), undefined, t)
    assert.equal(readVision(''), undefined)
  })

  test('a title inside fenced code neither starts nor ends the block', () => {
    assert.equal(readVision('```md\n## Visão\n\nfalsa\n```\n'), undefined)
    const d = '~~~\n## Visão\nfalsa\n~~~\n\n## Visão\n\nA certa.\n\n```\n## Outro\n- v1: falso\n```\n\n- v1: certo\n\n# Fim\n'
    assert.deepEqual(readVision(d), { phrase: 'A certa.', topics: [{ id: 'v1', text: 'certo', implicit: false }], rest: '```\n## Outro\n- v1: falso\n```' })
  })

  test('only a phrase, only a list, an empty block', () => {
    assert.deepEqual(readVision('## Visão\n\nClicar abre a página.\n'), { phrase: 'Clicar abre a página.', topics: [], rest: '' })
    assert.deepEqual(readVision('## Visão\n- um\n- dois'), { phrase: '', topics: [{ id: 'v1', text: 'um', implicit: true }, { id: 'v2', text: 'dois', implicit: true }], rest: '' })
    assert.deepEqual(readVision('## Visão'), { phrase: '', topics: [], rest: '' })
  })

  test('every way to write a label', () => {
    for (const item of ['- v1: x', '* v1: x', '+ V1: x', '- v1. x', '- v1 - x', '- v1 — x', '- **v1**: x', '- **v1:** x', '- **V1.** x', '- __v1__ - x', '- v01: x', '- v1:x']) assert.deepEqual(ids(`## Visão\n${item}`), ['v1 x'], item)
    assert.deepEqual(ids('## Visão\n- **v1: x** e y'), ['v1 **x** e y'])
    assert.deepEqual(ids('## Visão\n- v1: **x** e y'), ['v1 **x** e y'])
    assert.deepEqual(ids('## Visão\n- v1 resolve\n- v1.5 saiu'), ['v1? v1 resolve', 'v2? v1.5 saiu'])
  })

  test('a list without labels is the topics only next to the phrase', () => {
    assert.deepEqual(ids(BARE), ['v1? um forno quente', 'v2? uma mesa limpa'])
    assert.deepEqual(ids('## Visão\nFrase:\n- um\n- dois\n\n1. não\n2. também não'), ['v1? um', 'v2? dois'])
    for (const between of ['Outro parágrafo.', '### Nota', '1. numerada', '> citação', '```\ncódigo\n```', '---']) {
      const v = readVision(`## Visão\n\nFrase.\n\n${between}\n\n- um\n`)!
      assert.deepEqual(v, { phrase: 'Frase.', topics: [], rest: `${between}\n\n- um` })
    }
    assert.deepEqual(readVision('## Visão\n\n- um\n\nDepois.\n\n- outra'), { phrase: '', topics: [{ id: 'v1', text: 'um', implicit: true }], rest: 'Depois.\n\n- outra' })
  })

  test('labels count in any list; the others of the same list take free numbers, and a repeated one too', () => {
    assert.deepEqual(ids('## Visão\n\nFrase.\n\n- solto\n\nTexto.\n\n- v2: dois\n- sem rótulo\n- v2: de novo\n\nMais.\n\n- v5: cinco'), ['v2 dois', 'v6? sem rótulo', 'v7? de novo', 'v5 cinco'])
    assert.match(readVision('## Visão\n\nFrase.\n\n- solto\n\nTexto.\n\n- v2: dois')!.rest, /- solto\n\nTexto\./)
  })

  test('a topic keeps its nested lines', () => {
    assert.deepEqual(readVision('## Visão\n- v1: abre\n  - aqui\n  - ali\n\n  e depois\n\n- v2: fecha\n')!.topics.map((t) => t.text), ['abre\n- aqui\n- ali\n\ne depois', 'fecha'])
    assert.deepEqual(readVision('## Visão\n- v1: roda\n  ```\n- cru\n## Cru\n  ```\n- v2: para')!.topics.length, 2)
  })
})

describe('writing', () => {
  const shapes = [WHOLE, BARE, '## Visão', '## Visão\n- **v1: x** y\n-\n- z', '## Visão\nsó frase', '## Visão  \n\n\n- v2: b  \n\n\n- v2: c\n\tcom tab\n\n***\n', '## Visão\n- v1: a\n  ```\n  aberto\n', 'Sem visão nenhuma\n']

  test('writing what was read gives the same bytes, in LF and CRLF, composed or not', () => {
    for (const d of shapes) for (const t of [d, d.replace(/\n/g, '\r\n'), d.normalize('NFD'), d.replace(/\n/, '\r\n')]) {
      if (readVision(t)) assert.equal(same(t), t)
      assert.equal(writeVision(t, {}), t)
    }
  })

  test('a change touches only its lines', () => {
    for (const nl of ['\n', '\r\n']) {
      const d = WHOLE.replace(/\n/g, nl)
      assert.equal(writeVision(d, { phrase: 'Outra frase.' }), d.replace(`Como Bia eu quero achar a receita${nl}sem procurar:`, 'Outra frase.'))
      const [a, b] = topicsOf(d)
      assert.equal(writeVision(d, { topics: [a!, { id: 'v2', text: 'nova' }] }), d.replace('a lista fica onde estava.', 'nova'))
      assert.equal(writeVision(d, { topics: [b!, a!] }), d.replace(/- v1[^]*estava\./, ['- v2: a lista fica onde estava.', '- v1: a busca acha pelo nome.', '  E pelo ingrediente.'].join(nl)))
      assert.equal(writeVision(d, { topics: [a!, b!, { text: 'três' }] }), d.replace('estava.', `estava.${nl}- v3: três`))
    }
  })

  test('taking a topic away renumbers nobody, and a new one goes above all seen', () => {
    const d = '## Visão\n\n- v1: a\n- v2: b\n- v3: c\n'
    const less = writeVision(d, { topics: [{ id: 'v1', text: 'a' }, { id: 'v3', text: 'c' }] })
    assert.equal(less, '## Visão\n\n- v1: a\n- v3: c\n')
    assert.equal(writeVision(less, { topics: [{ text: 'z' }, ...topicsOf(less), { text: 'd' }] }, ['v7', 'v2']), '## Visão\n\n- v8: z\n- v1: a\n- v3: c\n- v9: d\n')
    assert.equal(writeVision(d, { topics: [{ text: 'só' }] }), '## Visão\n\n- v4: só\n')
    assert.equal(writeVision('## Visão\n- v1: a', { topics: [{ id: 'v1', text: 'a' }, { text: 'b' }] }), '## Visão\n- v1: a\n- v2: b')
    assert.equal(writeVision('## Visão\n\n- v1: a\n\n- v2: b\n', { topics: [{ id: 'v1', text: 'a' }, { id: 'v2', text: 'b' }, { text: 'c' }] }), '## Visão\n\n- v1: a\n\n- v2: b\n\n- v3: c\n')
  })

  test('implicit topics get a label only when the list changes', () => {
    assert.equal(writeVision(BARE, { phrase: 'Só cozinhar:', topics: topicsOf(BARE) }), BARE.replace('Como Bia eu quero cozinhar:', 'Só cozinhar:'))
    assert.equal(writeVision(BARE, { topics: [topicsOf(BARE)[1]!] }), BARE.replace('- um forno quente\n- uma', '- v2: uma'))
    const twice = '## Visão\n- v1: a\n- **v1:** b\n'
    assert.equal(writeVision(twice, { topics: [...topicsOf(twice), { text: 'c' }] }), '## Visão\n- v1: a\n- v2: b\n- v3: c\n')
  })

  test('keeps how the label is written, and nested lines come back', () => {
    assert.equal(writeVision('## Visão\n* **V1.** a\n', { topics: [{ id: 'v1', text: 'b\n- c\n- d' }] }), '## Visão\n* **V1.** b\n  - c\n  - d\n')
  })

  test('adds what the block did not have, apart from its neighbours', () => {
    assert.equal(writeVision('## Visão\n\nFrase.\n\nTexto.\n', { topics: [{ text: 'a' }, { text: 'b' }] }), '## Visão\n\nFrase.\n\n- v1: a\n- v2: b\n\nTexto.\n')
    assert.equal(writeVision('## Visão\n- v1: a', { phrase: 'Frase.' }), '## Visão\n\nFrase.\n\n- v1: a')
    assert.equal(writeVision('## Visão\n## Depois\n', { phrase: 'Frase.', topics: [{ text: 'a' }] }), '## Visão\n\nFrase.\n\n- v1: a\n\n## Depois\n')
  })

  test('empty takes away, omitted stays, and no paragraph is glued to another', () => {
    const d = '## Visão\nFrase:\n- v1: a\ncolado\n\nFim.\n'
    assert.equal(writeVision(d, { topics: [] }), '## Visão\nFrase:\n\ncolado\n\nFim.\n')
    assert.equal(writeVision(d, { phrase: '' }), '## Visão\n- v1: a\ncolado\n\nFim.\n')
    const gone = writeVision(WHOLE, { phrase: '', topics: [] })
    assert.ok(gone.includes('## Visão (da Bia)') && gone.includes('sumiu tudo'))
    assert.deepEqual(readVision(writeVision(WHOLE, { topics: [] }))!.topics, [])
  })

  test('without a block it is born on top; untitled text below gets a title', () => {
    const draft = { phrase: 'Frase.', topics: [{ text: 'a' }] }
    assert.equal(writeVision('', draft), '## Visão\n\nFrase.\n\n- v1: a\n')
    assert.equal(writeVision('# Já tem\r\ntexto', draft), '## Visão\r\n\r\nFrase.\r\n\r\n- v1: a\r\n\r\n# Já tem\r\ntexto')
    const d = writeVision('O cliente pediu:\n\n- isto\n', draft, ['v4'])
    assert.equal(d, '## Visão\n\nFrase.\n\n- v5: a\n\n## Descrição\n\nO cliente pediu:\n\n- isto\n')
    assert.equal(writeVision(withoutVision(d), draft), d.replace('v5', 'v1'))
    assert.equal(writeVision('oi', { phrase: '', topics: [] }), 'oi')
  })

  test('what would not read back, and ids that are not there, are refused', () => {
    for (const phrase of ['- item', '## Título', '> citação', '1. um', '```']) assert.throws(() => writeVision(WHOLE, { phrase }), refused(/Nada foi gravado/), phrase)
    assert.throws(() => writeVision('texto', { phrase: '# T' }), refused(/lida de volta/))
    assert.throws(() => writeVision(WHOLE, { topics: [{ text: 'a\n```\naberto' }] }), refused(/lida de volta/))
    assert.throws(() => writeVision(WHOLE, { topics: [{ id: 'v8', text: 'a' }] }), refused(/v8 não existe/))
    assert.throws(() => writeVision(WHOLE, { topics: [{ id: 'v1', text: 'a' }, { id: 'v1', text: 'b' }] }), refused(/duas vezes/))
    assert.throws(() => writeVision(WHOLE, { topics: [{ text: ' ' }] }), refused(/sem texto/))
  })

  test('any edit of any shape keeps every word of the rest', () => {
    const words = (t: string): string[] => t.split(/\s+/).filter(Boolean).sort()
    for (const d of shapes.slice(0, 6)) {
      const v = readVision(d)!
      const list = topicsOf(d)
      for (const topics of [[...list].reverse(), list.slice(1), list.slice(0, -1), [{ text: 'novo' }, ...list], list.flatMap((t) => [t, { text: 'novo' }])]) {
        const after = writeVision(d, { topics })
        assert.equal(withoutVision(after), withoutVision(d))
        if (topics.length > 0) assert.deepEqual(words(readVision(after)!.rest), words(v.rest))
        assert.equal(readVision(after)!.phrase, v.phrase)
      }
    }
  })
})

describe('the whole block', () => {
  test('its text, the description without it, and its swap', () => {
    const block = visionText(WHOLE)!
    assert.ok(block.startsWith('## Visão (da Bia)') && block.endsWith('Fica para depois.'))
    assert.equal(withoutVision(WHOLE), 'Antes de tudo.\n\n## Como está hoje\n\n- v9: isto não é da visão\n')
    assert.equal(withoutVision('nada'), 'nada')
    assert.equal(visionText('nada'), undefined)
    assert.equal(swapVisionText(WHOLE, block), WHOLE)
    assert.equal(swapVisionText(WHOLE, '\n## Visão\n\nNova.\n\n'), 'Antes de tudo.\n\n## Visão\n\nNova.\n\n## Como está hoje\n\n- v9: isto não é da visão\n')
    assert.equal(swapVisionText('solto', '## Visão\nNova.'), '## Visão\nNova.\n\n## Descrição\n\nsolto')
    for (const t of ['', 'Nova.', '## Visão\na\n## Outro\nb', '## Visão\n```\naberto']) assert.throws(() => swapVisionText(WHOLE, t), refused(/um bloco só/), t)
  })

  test('a new description keeps the old block unless it brings its own', () => {
    const block = visionText(WHOLE)!
    assert.equal(swapDescription(WHOLE, '## Novo\n\ntexto'), `${block}\n\n## Novo\n\ntexto`)
    assert.equal(swapDescription(WHOLE, '## Visão\n\nOutra.'), '## Visão\n\nOutra.')
    assert.equal(swapDescription('sem', 'nem esta'), 'nem esta')
    assert.equal(swapDescription(WHOLE, ''), `${block}\n`)
  })

  test('swapping again piles up neither the title nor the old text', () => {
    const block = visionText(WHOLE)!
    let d = WHOLE
    for (const text of ['primeiro', 'segundo\n\n- lista', 'terceiro']) {
      d = swapDescription(d, text)
      assert.equal(d, `${block}\n\n## Descrição\n\n${text}`)
      assert.equal(swapDescription(d, withoutVision(d)), d)
    }
  })

  test('code left open in the block does not swallow the new text', () => {
    const d = swapDescription('## Visão\n\nFrase.\n\n```\naberto', 'novo')
    assert.equal(withoutVision(d), '## Descrição\n\nnovo')
    assert.equal(withoutVision(swapDescription(d, 'outro')), '## Descrição\n\noutro')
  })
})

describe('deliverables', () => {
  test('only what opens the why ties it to a topic', () => {
    const read = (why?: string) => { const { topics, reason } = readWhy(why); return [topics.join(' '), reason] }
    for (const w of ['v1, v2', 'v1 e v2', 'V1; v2', 'v1,v2', 'v1, v2, v1']) assert.deepEqual(read(w), ['v1 v2', ''], w)
    for (const w of ['v1 | porque sim', 'v1: porque sim', 'v1, porque sim', 'v1; porque sim', 'v1. porque sim', 'v1 — porque sim', 'v1 - porque sim', ' v1 |porque sim ']) assert.deepEqual(read(w), ['v1', 'porque sim'], w)
    for (const w of ['v1 resolve isso', 'para o v1', 'v1.5 já tinha', 'v1 e v2 resolvem', 'v1-beta', 'v12a', '']) assert.deepEqual(read(w), ['', w], w)
    assert.deepEqual(read(undefined), ['', ''])
  })

  test('reading what was written gives the same', () => {
    for (const topics of [[], ['v1'], ['v1', 'v12']]) for (const reason of ['', 'motivo', 'v2', 'v3: motivo', 'v1 resolve', '| barra', '|', '| v1', 'a | b', 'duas\nlinhas']) {
      assert.deepEqual(readWhy(writeWhy({ topics, reason })), { topics, reason }, JSON.stringify([topics, reason]))
    }
    assert.equal(writeWhy({ topics: ['v1', 'v2'], reason: 'motivo' }), 'v1, v2 | motivo')
  })

  test('coverage: by topic, uncovered, and outside', () => {
    const list = [{ id: 'd1', why: 'v1, v9 | x' }, { id: 'd2', why: 'v1' }, { id: 'd3', why: 'v9' }, { id: 'd4' }, { id: 'd5', why: 'para o v2' }]
    assert.deepEqual(coverVision(readVision(WHOLE), list), { topics: [{ id: 'v1', deliverables: ['d1', 'd2'] }, { id: 'v2', deliverables: [] }], uncovered: ['v2'], outside: ['d3', 'd4', 'd5'] })
    for (const v of [undefined, readVision('## Visão\nSó frase')]) assert.deepEqual(coverVision(v, list), { topics: [], uncovered: [], outside: [] })
  })
})
