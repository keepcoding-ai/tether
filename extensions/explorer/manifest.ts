// The explorer extension (F8): the file explorer of the left side bar, over the window's projects (the core's workspace
// service, app/renderer/workspace.ts: folders inferred from the AI agents' panes plus the pinned ones). Slice 1a: the pad
// and the list of project roots (pin, close, move, copy path) with the empty state; slice 1b: the file tree under each root
// (the main side reads one folder at a time on the bus `ext:explorer:*`) and opening a file in the editor. The pad id and
// the command ids are in people's layout.json and keybindings.json and never change. Its shape mirrors VS Code's
// files.contribution (@7faf984): a view container on the left, "Open Folder" on the empty view, `explorer.focus`.
// Slice 5: the file operations (new file/folder, rename, trash, copy path, "Novo painel aqui"), on the selected row.
import { inputOf, PATH_INPUT } from '../command-input.ts'
import type { ExtensionManifest } from '../types.ts'

const EXPLORER = 'Explorador'

const PATH = { type: 'string', minLength: 1, description: PATH_INPUT }

export const manifest: ExtensionManifest = {
  id: 'explorer',
  version: '1.0.0',
  displayName: 'Explorador',
  description: 'Os projetos da janela (pastas dos agentes e pastas fixadas) e seus arquivos na barra lateral esquerda.',
  hosts: ['renderer', 'main'],
  contributes: {
    pads: [
      { id: 'explorer.files', title: 'Explorador', shortTitle: 'Arquivos', icon: 'files', defaultSide: 'left', scope: 'global', order: 10 },
    ],
    settings: {
      follow: { type: 'boolean', default: true, title: 'Seguir o agente ativo no explorador', description: 'O explorador mostra a pasta do painel em foco.' },
      autoReveal: { type: 'boolean', default: false, title: 'Revelar o arquivo ativo no explorador', description: 'Ao trocar de aba, o explorador abre a árvore até o arquivo aberto.' },
      confirmDelete: { type: 'boolean', default: true, title: 'Confirmar antes de mover para a lixeira', description: 'Pergunta antes de mandar um arquivo ou pasta para a lixeira.' },
    },
    commands: [
      { command: 'explorer.focus', title: 'Explorador: focar', category: EXPLORER, icon: 'files', scope: 'house' },
      {
        command: 'explorer.open-folder', title: 'Explorador: abrir pasta…', category: EXPLORER, icon: 'folder-open', scope: 'house',
        description: 'Use it to open a folder as a project of the person: it is pinned in the explorer and joins the recent folders.',
        input: inputOf(['path'], { path: PATH }),
      },
      {
        command: 'explorer.reveal', title: 'Revelar no explorador', category: EXPLORER, icon: 'target', scope: 'house',
        houseEffect: 'It changes the selection and the current project of the explorer the person uses.',
        description: 'Use it to leave a file or folder selected in the tree of the explorer, its folders open and its project the current one. The explorer does not open and the keyboard stays where it is.',
        input: inputOf(['path'], { path: PATH }),
      },
      { command: 'explorer.refresh', title: 'Explorador: atualizar', category: EXPLORER, icon: 'arrows-clockwise', scope: 'house' },
      { command: 'explorer.collapse-all', title: 'Explorador: recolher tudo', category: EXPLORER, icon: 'arrows-in-line-vertical', scope: 'house' },
      {
        command: 'explorer.new-file', title: 'Explorador: novo arquivo…', category: EXPLORER, icon: 'file-plus', scope: 'house',
        description: 'Use it to create an empty file inside an open project, with the folders on the way. One that exists is refused; nothing opens.',
        input: inputOf(['path'], { path: PATH }),
      },
      {
        command: 'explorer.new-folder', title: 'Explorador: nova pasta…', category: EXPLORER, icon: 'folder-plus', scope: 'house',
        description: 'Use it to create a folder inside an open project, with the ones on the way. One that exists is refused.',
        input: inputOf(['path'], { path: PATH }),
      },
      {
        command: 'explorer.rename', title: 'Explorador: renomear…', category: EXPLORER, icon: 'pencil-simple', scope: 'house',
        description: 'Use it to rename a file or folder inside an open project, in the same folder; the notes that show it follow. A name that is taken is refused.',
        input: inputOf(['path', 'name'], { path: PATH, name: { type: 'string', minLength: 1, description: 'The new name, with no slash.' } }),
      },
      {
        command: 'explorer.delete', title: 'Explorador: mover para a lixeira', category: EXPLORER, icon: 'trash', scope: 'house',
        description: 'Use it to send a file or folder inside an open project to the trash of the system, from where the person can restore it.',
        input: inputOf(['path'], {
          path: PATH, confirmed: { type: 'boolean', description: 'true does it with no question: the file, or the folder with all it holds, leaves the project. Without it the person is asked on the screen.' },
        }),
      },
      { command: 'explorer.copy-path', title: 'Explorador: copiar caminho', category: EXPLORER, icon: 'copy', scope: 'house' },
      { command: 'explorer.copy-relative-path', title: 'Explorador: copiar caminho relativo', category: EXPLORER, icon: 'copy', scope: 'house' },
      {
        command: 'explorer.new-pane', title: 'Explorador: novo painel aqui…', category: EXPLORER, icon: 'terminal-window', scope: 'house',
        description: 'Use it to start a terminal or an agent in a folder, on a desk: it is born there behind the tabs, and nobody is taken to it.',
        input: inputOf(['folder', 'desk', 'kind'], {
          folder: PATH, desk: { type: 'string', minLength: 1, description: 'The id of the desk it is born on.' },
          kind: { type: 'string', minLength: 1, description: 'What runs in it: "shell" for a terminal, or an agent ("claude", "codex"…).' },
          profile: { type: 'string', minLength: 1, description: 'The id of a profile of that engine; without it, the one the desk uses most.' },
          name: { type: 'string', minLength: 1, description: 'The name of the pane.' },
        }),
        targets: { desk: 'desk' },
      },
    ],
    keybindings: [
      { key: 'ctrl+k e', command: 'explorer.focus' },                   // VS Code's "focus the explorer" is Ctrl+Shift+E (taken here: duplicate below)
    ],
    menus: {
      app: [
        { command: 'explorer.open-folder', group: 'open', order: 20, icon: 'folder-open', label: 'Abrir pasta…' },
      ],
    },
  },
}
