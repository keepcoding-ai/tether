# The macOS executor of computer use

`main.swift` is the twin of `../executor/executor.ps1`: the same JSON-lines protocol (`../executor-protocol.ts`) and the same
result shapes, on ScreenCaptureKit (capture), CGEvent (mouse and keyboard) and CGWindowList (windows).

## Where the binary lives

- Source: `extensions/computer/executor-mac/main.swift`.
- Binary: `extensions/computer/executor-mac/build/tether-computer-executor` (git-ignored).
- Build: `npm run computer:mac:build` (`xcrun swiftc -O -swift-version 5`, about 10 s). In dev the daemon also builds it on the
  first computer use call when the binary is missing or older than the source (`resolveMacExecutor` + `buildMacExecutor`).
- Packaged app: the binary must be built before packing; `extensions/**` is unpacked, so it is found in `app.asar.unpacked`.

## Screen units

Global display coordinates in points (top-left of the main display, y down, negative to the left of or above it). A capture is
rendered at one pixel per point, so `srcWidth x srcHeight` is the captured rect in points and the image-to-screen arithmetic
of the daemon is the same as on Windows. `displays` gives each monitor's `scale` (physical pixels per point).

## Permissions

- Screen Recording: `screenshot` (and window titles in `windows`).
- Accessibility: every op that injects input, and the listen-only input tap behind `input` (the person's physical input).

`ping` answers `permissions: { screenRecording, accessibility }` and `responsible` (what macOS asks the permission for); a
missing permission makes the op fail with a message that names it.

## Not yet on macOS (M2)

`focus`, `open`, `clipboard`, `close`, `elements`, `find`, `act`, `hit` answer `not yet on macOS: <op>`.
