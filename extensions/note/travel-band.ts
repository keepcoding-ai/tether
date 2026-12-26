// The band of a note that travels (#84), over its text: two versions of it, or why it stays on this machine. What it says and does; the
// note draws it as its other notices (app/renderer/note-panel.ts `setBand`).
import type { NoteBandView } from '../../app/renderer/note-panel.ts'
import { baseOf, type NoteBand, type VersionRef } from './travel-rules.ts'

export interface BandActs {
  /** The two notes side by side, this one staying. */
  beside(path: string): void | Promise<void>
  /** Each rejects with the words for her. */
  merged(stays: string, goes: VersionRef): Promise<void>
  held(id: string, say: 'carry' | 'stay'): Promise<void>
}

/** `refusal`: why the last "tirar a outra" of this pair was not done. */
export function bandView(band: NoteBand | undefined, acts: BandActs, refusal?: string): NoteBandView | undefined {
  if (band === undefined) return undefined
  if (band.kind === 'versions') {
    const { note, other } = band
    return {
      // With another text in the other one, the button is about that text.
      key: `versions ${note.id} ${other.id} ${other.hash} ${refusal ?? ''}`,
      title: 'Esta nota mudou nas duas máquinas',
      text: `${refusal === undefined ? '' : `${refusal} `}As duas versões estão na pasta: esta e "${baseOf(other.name)}". Junte numa só o que quiser guardar e tire a outra.`,
      buttons: [
        { label: 'Ver lado a lado', run: () => acts.beside(other.path) },
        { label: 'Já juntei: tirar a outra', run: () => acts.merged(note.id, other) },
      ],
    }
  }
  const { note, canGo } = band
  const inName = note.findings.some((f) => f.kind === 'nome-de-segredo')
  const inText = note.findings.some((f) => f.kind !== 'nome-de-segredo')
  const without = [...(inName ? ['com outro nome'] : []), ...(inText ? ['sem o segredo no texto'] : [])].join(' e ')
  const stay = { label: 'Fica só aqui', run: () => acts.held(note.id, 'stay') }
  return {
    key: `held ${note.id} ${note.findings.map((f) => f.id).join(' ')}`,
    title: 'Esta nota não foi para as suas outras máquinas',
    text: canGo
      ? `Ela ${note.why}, e o repositório guarda tudo o que recebe. As outras notas viajam.`
      : `Ela ${note.why}, e por isso fica nesta máquina. ${without[0]?.toUpperCase()}${without.slice(1)}, ela viaja. As outras notas viajam.`,
    buttons: canGo ? [{ label: 'Não é segredo, levar', run: () => acts.held(note.id, 'carry') }, stay] : [stay],
  }
}
