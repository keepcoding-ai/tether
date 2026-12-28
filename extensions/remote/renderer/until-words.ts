// "até 14:35", "até amanhã, 09:10", "até 30/12, 09:10": the end of a block of the authenticator code, said the same way on
// the PC ("Aparelhos") and on the device (remote/web/src/unlock-rules.ts). Pure; the hour is this machine's.
const two = (n: number): string => String(n).padStart(2, '0')

export function untilWords(untilMs: number, nowMs: number): string {
  // The minute it ends in is over only at its end: rounding up never sends the person back too early.
  const u = new Date(Math.ceil(untilMs / 60_000) * 60_000)
  const hour = `${two(u.getHours())}:${two(u.getMinutes())}`
  const n = new Date(nowMs)
  const day = (add: number): string => new Date(n.getFullYear(), n.getMonth(), n.getDate() + add).toDateString()
  if (u.toDateString() === day(0)) return `até ${hour}`
  if (u.toDateString() === day(1)) return `até amanhã, ${hour}`
  return `até ${two(u.getDate())}/${two(u.getMonth() + 1)}, ${hour}`
}
