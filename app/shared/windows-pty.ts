// xterm's `windowsPty` option: on a Windows host the PTY is a ConPTY, which reflows and repaints on its own;
// xterm needs the backend and the Windows build number to treat the history the way ConPTY does.
// Elsewhere the option is not passed.

export type WindowsPtyOption = { backend: 'conpty'; buildNumber: number }

/** The build number from `os.release()` ("10.0.26300" -> 26300): the third field. Null when it is not there. */
export function windowsBuildNumber(release: string): number | null {
  const n = Number(release.split('.')[2])
  return Number.isInteger(n) && n > 0 ? n : null
}

/** The xterm `windowsPty` option for the host, or null (not Windows, or no readable build). */
export function windowsPtyFor(platform: string, release: string): WindowsPtyOption | null {
  if (platform !== 'win32') return null
  const buildNumber = windowsBuildNumber(release)
  return buildNumber === null ? null : { backend: 'conpty', buildNumber }
}
