// The portal's half of the family `talk` (src/remote/afar/talk.ts). Its present lines are answered by ../house.ts; a line made
// for this family is answered here (./house.ts is the one to read as a model).
import { emptyFamily, type AfarFamily, type AfarHouse } from './kinds.ts'

export const talkFamily = (_h: AfarHouse): AfarFamily => emptyFamily()
