// The note extension's dialogs (moved from app/renderer/situations.ts, F9 slice 1), one declarative definition each
// (app/shared/dialog.ts), written from what each has to communicate.
import type { DialogSpec } from '../../app/shared/dialog.ts'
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

/**
 * The note's file changed on disk while the editor holds edits not yet written. What it communicates: "two
 * versions exist; keeping one loses the other." For a note that travels (`both`), the version may be of another machine,
 * and keeping the two is offered first.
 */
export function noteConflictSituation(path: string, both = false): DialogSpec {
  return {
    situation: 'note-conflict',
    tone: 'warn',
    icon: 'warning',
    title: 'Esta nota mudou fora do Tether',
    message: both
      ? 'O arquivo foi alterado por outro programa, ou chegou de outra máquina, enquanto você editava aqui. As duas versões são diferentes.'
      : 'O arquivo foi alterado por outro programa enquanto você editava aqui. As duas versões são diferentes.',
    context: { icon: 'note-pencil', name: folderName(path), lines: [path] },
    choices: [
      ...(both ? [{ id: 'both', icon: 'check', label: 'Guardar as duas', consequence: 'A versão de fora fica nesta nota; o que está no editor vira outra nota, ao lado dela na pasta.', tone: 'safe' as const }] : []),
      { id: 'keep', icon: 'pencil-simple', label: 'Manter o que está no editor', consequence: 'O texto daqui é gravado por cima do arquivo; a versão de fora se perde.', tone: both ? 'neutral' : 'safe' },
      { id: 'reload', icon: 'arrow-clockwise', label: 'Carregar a versão do disco', consequence: 'O editor passa a mostrar o arquivo como está; o que você digitou e não foi gravado se perde.', tone: 'destructive' },
    ],
    ...(both ? { defaultChoice: 'both' } : {}),
    cancelLabel: 'Decidir depois',
    guardTyping: true,
  }
}

/** The notes that are gone from the folder were removed by her: they leave the other machines too. */
export function notesRemovedSituation(count: number): DialogSpec {
  const one = count === 1
  return {
    situation: 'note.travel-removed', tone: 'warn', icon: 'trash', title: one ? 'Tirar a nota das outras máquinas também?' : `Tirar as ${count} notas das outras máquinas também?`,
    message: one ? 'Ela não está mais na pasta desta máquina.' : 'Elas não estão mais na pasta desta máquina.',
    choices: [{ id: 'removed', icon: 'trash', label: one ? 'Eu apaguei: tirar' : 'Eu apaguei: tirar todas', consequence: `${one ? 'Ela sai' : 'Elas saem'} da pasta de notas de todas as suas máquinas; o repositório guarda o que já recebeu.`, tone: 'destructive' }],
    cancelLabel: 'Deixar como está',
  }
}
