/** One line of the pad, by who answers it. */
export function line(from) {
  const p = document.createElement('p')
  p.dataset.from = from
  return p
}
