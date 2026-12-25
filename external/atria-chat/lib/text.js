// @ts-check
// The pure rules of the text, the same as the chat verb of soul-d.

export const MAX_INPUT = 20_000

const UNSAFE = /(?![\n\t])[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu

/** Of the control characters only newline and tab stay. @param {string} text */
export const plain = text => text.replace(/\r\n/g, '\n').replace(UNSAFE, '')

/** One line, at most 80 characters. @param {string} text */
const oneLine = text => text.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, 80).trim()

/** The person's text ready to send; throws, in the person's language, when it is not valid. @param {unknown} text */
export function validInput(text) {
  if (typeof text !== 'string') throw new Error('A mensagem precisa ser um texto.')
  if (text.length > MAX_INPUT) throw new Error(`A mensagem passa de ${MAX_INPUT} caracteres.`)
  const clean = plain(text).trimEnd()
  if (!clean.trim()) throw new Error('A mensagem está vazia.')
  return clean
}

/** What the being receives. @param {string} speaker @param {string} text */
export const envelope = (speaker, text) => `[soul-d chat] speaker: ${oneLine(speaker) || 'Guga'} | pane: -\n\n${text}`

/** @param {string} url */
export const baseUrl = url => url.trim().replace(/\/+$/, '')
