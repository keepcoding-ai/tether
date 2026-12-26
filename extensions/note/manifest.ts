// The note extension (F9 slice 1): the note editor (Monaco), the markdown preview and the HTML preview, one extension
// (decision 4: the previews follow the editor of their file). Its shape mirrors VS Code's built-in
// markdown-language-features (package.json `contributes` @7faf984: commands, keybindings, menus, configuration,
// customEditors): the data the core needs before activation lives here; renderer.ts and main.ts register the behaviour.
// Every id below (commands, pane components, prefixes, setting) is already in people's files and never changes.
import { inputOf, PATH_INPUT } from '../command-input.ts'
import type { ExtensionManifest } from '../types.ts'
import { LANGUAGE_INPUT, NEW_INPUT, NOTE_INPUT, PREFS_INPUT, PREVIEW_INPUT, READ_INPUT, REOPEN_INPUT, SOURCE_INPUT, WRITE_INPUT } from './agent-acts.ts'
import { NOTE_PANE_LAYOUTS } from './layouts.ts'
import { NOTE_PREF_DEFAULTS, NOTE_PREF_GROUP_TITLES, notePrefChoices } from '../../app/shared/note-prefs.ts'

const NOTE = 'Nota'
// The settings screen's sections of the note's settings (app/shared/note-prefs.ts names the groups) and each setting's place in them.
const GENERAL = NOTE_PREF_GROUP_TITLES.general
const MARKDOWN = NOTE_PREF_GROUP_TITLES.markdown
const FORMATTED = NOTE_PREF_GROUP_TITLES.formatted
const RICH = NOTE_PREF_GROUP_TITLES.rich
const richFont = notePrefChoices('richFont')
const richWidth = notePrefChoices('richWidth')

export const manifest: ExtensionManifest = {
  id: 'note',
  version: '1.0.0',
  displayName: 'Nota',
  description: 'Editor de notas e arquivos de texto, com prévia de markdown e de HTML.',
  hosts: ['renderer', 'main', 'daemon'],
  contributes: {
    paneTypes: NOTE_PANE_LAYOUTS,
    settings: {
      openIn: { type: 'string', enum: ['raw', 'formatted'], enumLabels: ['Cru', 'Formatado'], default: 'formatted', title: 'Modo ao abrir um arquivo de código', description: 'Como um arquivo de código aparece ao abrir, quando a guia ainda não tem um modo seu: o texto cru, sem cores, ou formatado, com as cores da linguagem.', section: GENERAL, order: 0 },
      lineNumbers: { type: 'boolean', default: true, title: 'Números de linha nos editores', description: 'Os números das linhas à esquerda do texto.', section: GENERAL, order: 1 },
      wordWrap: { type: 'boolean', default: true, title: 'Quebra de linha no editor', description: 'Linhas longas quebram na largura do editor em vez de rolar para o lado.', section: GENERAL, order: 2 },
      minimap: { type: 'boolean', default: true, title: 'Minimapa nos editores', description: 'Uma miniatura do arquivo à direita do editor, para ver e saltar pelo texto.', section: GENERAL, order: 3 },
      modeSwitcher: { type: 'string', enum: ['top', 'bottom', 'hidden'], enumLabels: ['No topo', 'No rodapé', 'Escondido'], default: 'top', title: 'Seletor de modo da nota', description: 'Onde ficam os botões Cru, Formatado e Rico: na faixa do topo da nota, numa barra no rodapé, ou escondidos (os comandos de modo continuam valendo).', section: GENERAL, order: 4 },
      personalFolder: { type: 'string', default: '~/.tether/notes', title: 'Pasta das minhas notas', description: 'Onde "Nova nota" grava quando o destino é "Minhas notas". ~ é a sua pasta de usuário.', section: GENERAL, order: 5 },
      markdownOpenIn: { type: 'string', enum: ['raw', 'formatted', 'rich'], enumLabels: ['Cru', 'Formatado', 'Rico'], default: 'rich', title: 'Modo ao abrir uma nota markdown', description: 'Como uma nota markdown aparece ao abrir, quando a guia ainda não tem um modo seu: o texto cru, o texto formatado com as marcas à vista, ou rico, com as marcas escondidas.', section: MARKDOWN, order: 10 },
      outline: { type: 'string', enum: ['menu', 'side'], enumLabels: ['Caixinha', 'Lateral'], default: 'menu', title: 'Sumário', description: 'Como o sumário de uma nota markdown aparece: numa caixinha aberta pelo botão Sumário, ou numa lateral fixa ao lado do texto. Numa guia estreita ele é sempre a caixinha.', section: MARKDOWN, order: 11 },
      outlineSide: { type: 'string', enum: ['left', 'right'], enumLabels: ['Esquerda', 'Direita'], default: 'left', title: 'Lado da lateral', description: 'De que lado do texto fica o sumário quando ele está na lateral.', section: MARKDOWN, order: 12 },
      bigHeadings: { type: 'boolean', default: NOTE_PREF_DEFAULTS.bigHeadings, title: 'Títulos maiores', description: 'No modo Formatado, os títulos de uma nota markdown aparecem em letra maior que o texto.', section: FORMATTED, order: 20 },
      richFont: { type: 'string', enum: richFont.values, enumLabels: richFont.labels, default: NOTE_PREF_DEFAULTS.richFont, title: 'Fonte do texto', description: 'No modo Rico, a letra do texto: a mesma da interface ou uma serifada, de leitura.', section: RICH, order: 30 },
      richWidth: { type: 'string', enum: richWidth.values, enumLabels: richWidth.labels, default: NOTE_PREF_DEFAULTS.richWidth, title: 'Largura do texto', description: 'No modo Rico, até onde a coluna do texto se alarga: estreita, média, larga ou a largura inteira da guia.', section: RICH, order: 31 },
      fitNarrow: { type: 'boolean', default: NOTE_PREF_DEFAULTS.fitNarrow, title: 'Ajustar à guia estreita', description: 'No modo Rico, quando a guia é mais estreita que a largura do texto: ligado, o texto encolhe para caber; desligado, o texto mantém a largura e a guia rola para o lado.', section: RICH, order: 32 },
      collapseFrontmatter: { type: 'boolean', default: NOTE_PREF_DEFAULTS.collapseFrontmatter, title: 'Recolher propriedades', description: 'No modo Rico, o bloco de propriedades do topo da nota aparece recolhido numa linha; um clique na seta expande ou recolhe naquela guia.', section: RICH, order: 33 },
    },
    commands: [
      {
        command: 'note.new', title: 'Nova nota', category: NOTE, icon: 'note-pencil', scope: 'desk',
        description: 'Use it to write something down for the person or for later: a new note in her notes folder, open on a desk behind the tabs, and nobody is taken to it. Give the first `text` here: for about a second its `pane` may still be unknown to the other functions. It answers `pane` and `path`, and to a being also `note`, the id by which it finds the note again after the tab closes.',
        input: NEW_INPUT, targets: { desk: 'desk' },
      },
      // Of an agent alone: no context has `agent.input`, so the palette does not list them, and a run with an input does not ask it.
      {
        command: 'note.reopen', title: 'Reabrir uma nota criada', category: NOTE, icon: 'note-pencil', when: 'agent.input', scope: 'desk',
        description: 'Use it to open again, by its id, a note you made and whose tab was closed: it opens on a desk behind the tabs, and nobody is taken to it. It answers the `pane` to write in, and `opened: false` when that desk already shows the note. `note.list` has the ids.',
        input: REOPEN_INPUT, targets: { note: 'note', desk: 'desk' },
      },
      {
        command: 'note.write', title: 'Escrever na nota', category: NOTE, icon: 'note-pencil', when: 'agent.input', scope: 'desk',
        description: 'Use it to add text to an open note, or to replace all of it: it goes through the editor and is saved, and the person can undo it. `replace` is refused while the note holds changes not saved. It answers how many characters the note has. A note whose tab is closed is opened first, with `command.note.reopen`.',
        input: WRITE_INPUT, targets: { pane: 'pane' },
      },
      {
        command: 'note.read', title: 'Ler a nota', category: NOTE, icon: 'note-pencil', when: 'agent.input', scope: 'desk',
        description: 'Use it to read an open note as it is in the editor, saved or not. A long one comes cut (`cut`): go on with `from` at `next`. With the tab closed, `note.read` reads a note you made by its id.',
        input: READ_INPUT, targets: { pane: 'pane' },
      },
      {
        command: 'note.open', title: 'Abrir nota…', category: NOTE, icon: 'folder-open', scope: 'house',
        description: 'Use it to have a text file at hand on a desk, in the note editor: it opens there behind the tabs, and nobody is taken to it. It answers `opened: false` when a note already shows the file.',
        input: inputOf(['path', 'desk'], { path: { type: 'string', minLength: 1, description: PATH_INPUT }, desk: { type: 'string', minLength: 1, description: 'The id of the desk it opens on.' } }),
        targets: { desk: 'desk' },
      },
      {
        command: 'markdown.preview', title: 'Prévia: abrir', category: NOTE, icon: 'eye', keepKeyWhenUnavailable: true, when: 'markdown.note', scope: 'desk',
        description: 'Use it to open the preview of a markdown, HTML or SVG note as a tab of its group, behind the one in front. A preview of the file already on that desk is answered instead, with `opened` false.',
        input: PREVIEW_INPUT, targets: { pane: 'pane', desk: 'desk' },
      },
      {
        command: 'markdown.preview.side', title: 'Prévia: abrir ao lado', category: NOTE, icon: 'square-split-horizontal', when: 'markdown.note', scope: 'desk',
        description: 'Use it to open the preview of a markdown, HTML or SVG note to the right of it: the note gives it half of its room, and the keyboard stays where it is. A preview of the file already on that desk is answered instead, with `opened` false.',
        input: PREVIEW_INPUT, targets: { pane: 'pane', desk: 'desk' },
      },
      {
        command: 'markdown.source', title: 'Markdown: abrir o arquivo-fonte', category: NOTE, icon: 'note-pencil', when: 'markdown.preview', scope: 'desk',
        description: 'Use it to open the file of a preview as a note, on a desk, behind. A note of the file already on that desk is answered instead, with `opened` false.',
        input: SOURCE_INPUT, targets: { pane: 'pane', desk: 'desk' },
      },
      {
        command: 'note.save', title: 'Salvar a nota agora', category: NOTE, icon: 'floppy-disk', when: 'focus == editor', scope: 'desk',
        description: 'Use it to save now what a note holds and its file does not. A file that changed outside is never written over: it fails, and the person chooses the version. `wrote` false says that there was nothing to save.',
        input: NOTE_INPUT, targets: { pane: 'pane' },
      },
      {
        command: 'note.save-as', title: 'Salvar nota como…', category: NOTE, icon: 'floppy-disk', when: 'focus == editor', scope: 'house',
        description: 'Use it to save an open note at another path: the pane goes on with the new file, and the old one stays as it was.',
        input: inputOf(['pane', 'path'], {
          pane: { type: 'string', minLength: 1, description: 'The pane id of the note.' }, path: { type: 'string', minLength: 1, description: PATH_INPUT },
          overwrite: { type: 'boolean', description: 'true replaces a file that exists at `path`: what it holds is lost. Without it such a file is refused.' },
        }),
        targets: { pane: 'pane' },
      },
      { command: 'note.minimap', title: 'Minimapa deste editor: ligar/desligar', category: NOTE, icon: 'map-trifold', when: 'focus == editor' },
      { command: 'note.minimap.reset', title: 'Minimapa deste editor: usar o padrão', category: NOTE, icon: 'arrow-counter-clockwise', when: 'focus == editor' },
      { command: 'note.line-numbers', title: 'Números de linha deste editor: ligar/desligar', category: NOTE, icon: 'list-numbers', when: 'focus == editor' },
      { command: 'note.line-numbers.reset', title: 'Números de linha deste editor: usar o padrão', category: NOTE, icon: 'arrow-counter-clockwise', when: 'focus == editor' },
      { command: 'note.word-wrap', title: 'Quebra de linha deste editor: ligar/desligar', category: NOTE, icon: 'arrow-elbow-down-left', when: 'focus == editor' },
      { command: 'note.word-wrap.reset', title: 'Quebra de linha deste editor: usar o padrão', category: NOTE, icon: 'arrow-counter-clockwise', when: 'focus == editor' },
      { command: 'note.big-headings', title: 'Títulos maiores deste editor: ligar/desligar', category: NOTE, icon: 'text-aa', when: 'note.markdown' },
      { command: 'note.fit-narrow', title: 'Ajustar à guia estreita neste editor: ligar/desligar', category: NOTE, icon: 'arrows-left-right', when: 'note.markdown' },
      { command: 'note.collapse-frontmatter', title: 'Recolher propriedades neste editor: ligar/desligar', category: NOTE, icon: 'caret-up', when: 'note.markdown' },
      { command: 'note.prefs', title: 'Nota: preferências desta guia', category: NOTE, icon: 'sliders-horizontal', when: 'focus == editor',
        description: 'Use it to change how one note is shown (wrap, minimap, outline, the rich mode\'s look) without touching the general settings. It answers the values in force.',
        input: PREFS_INPUT, targets: { pane: 'pane' } },
      { command: 'note.prefs.reset', title: 'Nota: voltar esta guia ao padrão geral', category: NOTE, icon: 'arrow-counter-clockwise', when: 'focus == editor' },
      { command: 'note.mode.raw', title: 'Nota: modo Cru', category: NOTE, icon: 'note-pencil', scope: 'desk', input: NOTE_INPUT, targets: { pane: 'pane' },
        description: 'Use it to show a note as plain text, with no colour, in its own tab only. The text stays as it is. The result has the mode in force and the ones the file offers.', when: 'note.modes' },
      { command: 'note.mode.formatted', title: 'Nota: modo Formatado', category: NOTE, icon: 'note-pencil', scope: 'desk', input: NOTE_INPUT, targets: { pane: 'pane' },
        description: 'Use it to show a note as text with colours, in its own tab only. The text stays as it is. The result has the mode in force and the ones the file offers.', when: 'note.modes' },
      { command: 'note.mode.rich', title: 'Nota: modo Rico', category: NOTE, icon: 'note-pencil', scope: 'desk', input: NOTE_INPUT, targets: { pane: 'pane' },
        description: 'Use it to show a markdown note drawn as a document, in its own tab only. The text stays as it is. The result has the mode in force and the ones the file offers.', when: 'note.markdown' },
      {
        command: 'note.language', title: 'Nota: escolher linguagem', category: NOTE, icon: 'code', when: 'focus == editor',
        description: 'Use it to set the language one note is coloured and edited as; every pane of the same file follows.',
        input: LANGUAGE_INPUT, targets: { pane: 'pane' },
      },
      { command: 'note.outline', title: 'Nota: sumário', category: NOTE, icon: 'list-bullets', keepKeyWhenUnavailable: true, when: 'note.markdown' },
      { command: 'note.outline.dock', title: 'Nota: fixar ou desafixar o sumário', category: NOTE, icon: 'sidebar-simple', when: 'note.markdown' },
      { command: 'note.mode.cycle', title: 'Nota: alternar modo', category: NOTE, icon: 'note-pencil', scope: 'desk', input: NOTE_INPUT, targets: { pane: 'pane' },
        description: 'Use it to take a note to the next of its modes, in its own tab only. The text stays as it is. The result has the mode in force and the ones the file offers.', when: 'note.modes' },
      // Find in a markdown note (the bar of note-find.ts). A code file keeps these keys for Monaco's own find: with no markdown note they pass.
      { command: 'note.find', title: 'Nota: localizar', category: NOTE, icon: 'magnifying-glass', keepKeyWhenUnavailable: true, when: 'note.markdown' },
      { command: 'note.find.next', title: 'Nota: próximo resultado', category: NOTE, icon: 'caret-down', keepKeyWhenUnavailable: true, when: 'note.markdown' },
      { command: 'note.find.prev', title: 'Nota: resultado anterior', category: NOTE, icon: 'caret-up', keepKeyWhenUnavailable: true, when: 'note.markdown' },
    ],
    keybindings: [
      { key: 'ctrl+o', command: 'note.open' },                          // "open file" (window and note; in a terminal Ctrl+O is Claude Code's verbose toggle)
      { key: 'ctrl+s', command: 'note.save', where: ['note'] },
      { key: 'ctrl+shift+s', command: 'note.save-as', where: ['note'] },
      { key: 'ctrl+shift+v', command: 'markdown.preview', where: ['note'] }, // in a terminal Ctrl+Shift+V pastes (PANE_SHORTCUTS)
      { key: 'ctrl+k v', command: 'markdown.preview.side', where: ['note'] },
      { key: 'alt+s', command: 'note.outline', where: ['note'] },            // the outline of a markdown note (a code file keeps the key)
      { key: 'ctrl+f', command: 'note.find', where: ['note'] },              // "find" of a markdown note (a code file keeps the key for Monaco)
      { key: 'f3', command: 'note.find.next', where: ['note'] },             // "find next" while the bar is open (F4 is the app's search)
      { key: 'shift+f3', command: 'note.find.prev', where: ['note'] },
    ],
    menus: {
      app: [
        { command: 'note.new', group: 'note', order: 10, icon: 'note-pencil', label: 'Nova nota' },
        { command: 'note.open', group: 'note', order: 20, icon: 'folder-open', label: 'Abrir nota…' },
        { command: 'note.save-as', group: 'note', order: 30, icon: 'floppy-disk', label: 'Salvar nota como…' },
      ],
    },
    chooser: {
      groups: [{ id: 'note', label: 'Nota', icon: 'note-pencil' }],
      items: [
        { id: 'note-new', group: 'note', name: 'Nova nota', hint: 'arquivo .md novo, no destino escolhido abaixo', icon: 'note-pencil', keywords: ['nota', 'note', 'nova', 'novo', 'md', 'markdown', 'arquivo', 'texto'], button: { verb: 'create', name: 'nota' } },
        { id: 'note-open', group: 'note', name: 'Abrir nota…', hint: 'um arquivo existente, pelo seletor de arquivos', icon: 'folder-open', keywords: ['nota', 'note', 'abrir', 'md', 'markdown', 'arquivo', 'existente'], button: { verb: 'open', name: 'nota…' } },
      ],
    },
    migrations: [
      { from: 'ui.wordWrap', to: { setting: 'wordWrap' } },
      { from: 'notes.gitignoreDeclined', to: { state: 'gitignoreDeclined' } },
    ],
  },
}
