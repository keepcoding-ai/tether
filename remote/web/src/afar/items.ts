// The device's half of the family `items` (src/remote/afar/items.ts). An ask of it that got a line is answered here, by its key;
// ./house.ts is the one to read as a model.
import type { AfarWire, DeviceFamily } from './kinds.ts'

export const itemsFamily = (_wire: AfarWire): DeviceFamily => ({})
