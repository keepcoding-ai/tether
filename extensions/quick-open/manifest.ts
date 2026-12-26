// The quick-open extension (F9 slice 2): Ctrl+P, "Ir para…". The palette's box without `>` lists the files under the
// focused pane's project first (VS Code's ripgrep listing and fuzzy scorer, in worker threads of main), the recently
// opened ones on top, then the other projects' files under their own separator, and opens the pick through the file openers (the note's). What it declares is data; renderer.ts
// registers the mode and the command, main.ts serves the search on the bus `ext:quick-open:*`. Without it Ctrl+P does
// nothing in the app (a terminal gets it: the previous command of its history) and the box keeps only the commands.
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'quick-open',
  version: '1.0.0',
  displayName: 'Ir para arquivo',
  description: 'Ctrl+P: procura arquivos no projeto do painel e, logo abaixo, nos outros projetos; abre no editor ou no programa do sistema.',
  hosts: ['renderer', 'main'],
  contributes: {
    commands: [
      { command: 'palette.quick-open', title: 'Ir para…', category: 'App', icon: 'magnifying-glass', scope: 'house',
        description: 'It opens the box on the screen that finds a file by its name, in the project of the pane in front and then in the others, or a command after ">". With no box: command.note.open opens a file by its path, and the search of functions finds the function that does the rest.' },
    ],
    keybindings: [
      { key: 'ctrl+p', command: 'palette.quick-open' },
    ],
  },
}
