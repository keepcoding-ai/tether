// How a limited pane is told, one wording for the notice to its agent, the refusals of the pipe and the screen. Whether a pane is
// limited is said by tetherd alone (src/daemon/door/limits.ts, SlotState.limited).

/** Whose reach limits the pane: its own owner's (`pane`) or that of the owner of the desk it is in (`desk`). `owner`: a being's id or a slot's. */
export interface PaneLimited { by: 'pane' | 'desk'; owner: string; name: string }

export const limitReason = ({ by, name }: PaneLimited): string => `limitada pelo alcance do dono da ${by === 'desk' ? 'mesa' : 'guia'}: ${name}`
export const limitEntered = (l: PaneLimited): string => `Esta guia ficou ${limitReason(l)}. O que ele não alcança, você também não alcança enquanto for assim.`
export const LIMIT_LEFT = 'O limite desta guia acabou: ela não responde mais pelo alcance do dono e voltou ao dela.'
