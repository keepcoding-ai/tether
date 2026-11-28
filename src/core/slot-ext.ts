// The extensions' options of a slot (SlotMeta.ext), given at creation: `{ <extension id>: { <key>: boolean | number | string } }`.
// Pure: the daemon validates the `create` request with it; the renderer may read the same shape.

/** One extension's options for one slot. */
export type SlotExtOptions = Record<string, boolean | number | string>
/** The extensions' options of a slot, by extension id. */
export type SlotExt = Record<string, SlotExtOptions>

export const SLOT_EXT_MAX_EXTENSIONS = 16
export const SLOT_EXT_MAX_KEYS = 16
export const SLOT_EXT_MAX_STRING = 256
export const SLOT_EXT_MAX_NAME = 64

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The `ext` of a request as a SlotExt, or the reason it is refused (a sentence in Portuguese). */
export function parseSlotExt(v: unknown): { ext: SlotExt } | { error: string } {
  if (!isPlainObject(v)) return { error: 'ext deve ser um objeto' }
  const ids = Object.keys(v)
  if (ids.length > SLOT_EXT_MAX_EXTENSIONS) return { error: `ext aceita até ${SLOT_EXT_MAX_EXTENSIONS} extensões` }
  const ext: SlotExt = {}
  for (const id of ids) {
    if (!id || id.length > SLOT_EXT_MAX_NAME) return { error: `ext: nome de extensão inválido: ${id.slice(0, SLOT_EXT_MAX_NAME)}` }
    const opts = v[id]
    if (!isPlainObject(opts)) return { error: `ext.${id} deve ser um objeto` }
    const keys = Object.keys(opts)
    if (keys.length > SLOT_EXT_MAX_KEYS) return { error: `ext.${id} aceita até ${SLOT_EXT_MAX_KEYS} chaves` }
    const out: SlotExtOptions = {}
    for (const key of keys) {
      if (!key || key.length > SLOT_EXT_MAX_NAME) return { error: `ext.${id}: chave inválida: ${key.slice(0, SLOT_EXT_MAX_NAME)}` }
      const value = opts[key]
      if (typeof value === 'boolean') out[key] = value
      else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
      else if (typeof value === 'string' && value.length <= SLOT_EXT_MAX_STRING) out[key] = value
      else return { error: `ext.${id}.${key}: valor deve ser boolean, número ou texto de até ${SLOT_EXT_MAX_STRING} caracteres` }
    }
    ext[id] = out
  }
  return { ext }
}
