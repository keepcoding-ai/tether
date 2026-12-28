// The note extension's dialogs (moved from app/renderer/situations.ts, F9 slice 1), one declarative definition each
// (app/shared/dialog.ts), written from what each has to communicate.
import type { DialogSpec } from '../../app/shared/dialog.ts'
import { isAfarFile, shownFile } from '../../app/shared/afar-file.ts'
import { folderName } from '../../app/renderer/situations.ts'

/**
 * The first note of a repository whose `.gitignore` does not keep `.tether/` out. What it communicates: "your
 * notes are about to live inside this repository; git will see them unless the folder is ignored."
 */
export function noteGitignoreSituation(repoRoot: string): DialogSpec {
  return {
    situation: 'note-gitignore',
    tone: 'info',
    icon: 'note-pencil',
    title: 'Manter as notas fora do git?',
    message: 'As notas deste repositório ficam em .tether/notes/. Sem uma linha no .gitignore, o git passa a listar essa pasta como mudança.',
    context: { icon: 'folder', name: folderName(repoRoot), lines: [repoRoot] },
    choices: [
      { id: 'add', icon: 'check', label: 'Adicionar .tether/ ao .gitignore', consequence: 'Uma linha ".tether/" entra no fim do .gitignore do repositório (criado se não existir).', tone: 'safe' },
      { id: 'skip', icon: 'minus-circle', label: 'Deixar como está', consequence: 'Nada muda no repositório; a pergunta não volta para este repositório.', tone: 'neutral' },
    ],
    escChoice: 'skip',
  }
}

/** "Salvar nota como…" was refused or failed: why, and where the note is. */
export function noteSaveAsFailedSituation(reason: string): DialogSpec {
  return {
    situation: 'note-save-as-failed',
    tone: 'danger',
    icon: 'x-circle',
    title: 'A nota não mudou de arquivo',
    message: reason,
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'A nota continua no arquivo de antes.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

/** Away from the PC, the last text of a note that was closed did not reach its file, and no editor holds it any more. */
export function noteTextLostSituation(name: string, reason: string): DialogSpec {
  return {
    situation: 'note-text-lost',
    tone: 'danger',
    icon: 'x-circle',
    title: 'O último texto desta nota não foi gravado',
    message: reason,
    context: { icon: 'note-pencil', name, lines: [] },
    choices: [
      { id: 'copy', icon: 'copy', label: 'Copiar o texto', consequence: 'O texto inteiro da nota vai para a área de transferência.', tone: 'safe' },
    ],
    cancelLabel: 'Fechar sem copiar',
    guardTyping: true,
  }
}

/**
 * The note's file changed on disk while the editor holds edits not yet written. What it communicates: "two
 * versions exist; keeping one loses the other."
 */
export function noteConflictSituation(path: string): DialogSpec {
  return {
    situation: 'note-conflict',
    tone: 'warn',
    icon: 'warning',
    title: 'Esta nota mudou fora do Tether',
    message: 'O arquivo foi alterado por outro programa enquanto você editava aqui. As duas versões são diferentes.',
    context: { icon: 'note-pencil', name: folderName(shownFile(path)), lines: isAfarFile(path) ? [] : [path] },
    choices: [
      { id: 'keep', icon: 'pencil-simple', label: 'Manter o que está no editor', consequence: 'O texto daqui é gravado por cima do arquivo; a versão de fora se perde.', tone: 'safe' },
      { id: 'reload', icon: 'arrow-clockwise', label: 'Carregar a versão do disco', consequence: 'O editor passa a mostrar o arquivo como está; o que você digitou e não foi gravado se perde.', tone: 'destructive' },
    ],
    cancelLabel: 'Decidir depois',
    guardTyping: true,
  }
}
