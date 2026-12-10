// The task of efforts.learn.claude and the words by which the test recognises it in the transcript.
export const TASK = process.env.LEARN_TASK ?? 'Crie na pasta atual um roteiro de viagem de 3 dias: um arquivo dia-1.md, dia-2.md e dia-3.md, cada um com manhã, tarde e noite, e um indice.md que liste e ligue os três.'
// Its first 40 characters: a rewritten task keeps a mark that is in it.
export const TASK_MARK = TASK.slice(0, 40)
