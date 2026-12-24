// Pure rules of the reminder list: no tether, no DOM, no disk.

export const MAX_TEXT = 200

/** @typedef {{ id: string, text: string }} Reminder */

/** Whatever was stored, as a clean list. */
export function normalize(stored) {
  if (!Array.isArray(stored)) return []
  return stored.filter((item) => item && typeof item.id === 'string' && typeof item.text === 'string')
}

/** One line, trimmed and capped. */
export function cleanText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
}

/** The list with a new reminder at the end; unchanged when the text is empty. */
export function add(list, text, id) {
  const clean = cleanText(text)
  return clean ? [...list, { id, text: clean }] : list
}

export function remove(list, id) {
  return list.filter((item) => item.id !== id)
}

/** Puts a removed reminder back where it was (undo). */
export function restore(list, item, index) {
  if (list.some((other) => other.id === item.id)) return list
  const next = [...list]
  next.splice(Math.max(0, Math.min(index, next.length)), 0, item)
  return next
}
