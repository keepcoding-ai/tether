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
- Accessibility: every op that injects input, the element ops (`elements`, `find`, `act`, `focus`, `close`), and the listen-only input tap behind `input` (the person's physical input).

`ping` answers `permissions: { screenRecording, accessibility }` and `responsible` (what macOS asks the permission for); a
missing permission makes the op fail with a message that names it.

## Elements, apps, clipboard (the ops of M2)

`elements`, `find`, `act`, `focus`, `open`, `clipboard`, `close` and `hit` speak the vocabulary of `executor.ps1`, on the
Accessibility API (AXUIElement), NSWorkspace and NSPasteboard.

- **Roles and patterns.** `role` is a UI Automation control type name (AXButton -> Button, AXTextField/AXTextArea -> Edit,
  AXStaticText -> Text, AXRow -> ListItem, AXOutlineRow -> TreeItem, AXTabButton -> TabItem, AXPopUpButton -> ComboBox,
  AXWebArea -> Document, unknown -> Custom). The raw AX role (and subrole) goes in `class`, AXIdentifier in `automationId`.
  `patterns` are derived from what the element can do: AXPress -> Invoke (CheckBox -> Toggle, RadioButton -> SelectionItem),
  settable AXValue -> Value (a number -> RangeValue), AXDisclosing/AXExpanded/popups -> ExpandCollapse, AXScrollToVisible ->
  ScrollItem. `toggle` and `expanded` use the UIA state names (On/Off/Indeterminate, Expanded/Collapsed).
- **Names.** AXTitle, else AXDescription, else the text of a static text, else the title of its AXTitleUIElement.
- **Ids.** `eN`, stable per element for the life of the executor (AXUIElement equality), bounded at 20000.
- **Offscreen.** The element's frame does not meet its window, the scroll areas around it, or any display.
- **Chromium and Electron.** `elements`/`find` set AXManualAccessibility on the target app (and AXEnhancedUserInterface on
  Chromium-based apps that refuse it) once per process; the first read after that is retried after 800 ms if it is a bare shell.
- **find** walks the window depth first in reading order (at most 20000 elements); `role` takes a UIA name or a raw AX role
  (`AXTextArea`).
- **act**: invoke = AXPress; set = AXValue (a number for numeric values); toggle/select = AXPress or AXSelected; expand/collapse =
  AXDisclosing, AXExpanded, the disclosure triangle, or the popup's menu; scroll_into_view = AXScrollToVisible; focus = brings the
  element's window to the front and sets AXFocused.
- **focus** un-minimizes the window, makes its app frontmost (AXFrontmost and NSRunningApplication.activate) and raises it;
  `attached` is always false (no thread input on macOS).
- **close** presses the window's close button, as a person would: an app with unsaved changes shows its save sheet on the
  window (find its buttons with `elements` and `act`). A window without a close button answers `posted: false` with `reason`.
- **open** takes an address (`https://`, `mailto:`), a file or folder (its default app), an app (a `.app` path, a bundle id or a
  name like `TextEdit`) or a program in PATH. For an app, `args` that are all existing paths or addresses are opened WITH that
  app (like `notepad file.txt`); otherwise they are its launch arguments (for example `-ApplePersistenceIgnoreState YES` keeps it
  from restoring old windows). `cwd` applies to a PATH program; `verb` has no meaning on macOS. `exitCode` is known only for a
  PATH program.
- **clipboard** read/write/save/restore/clear on the general pasteboard; save keeps every item in every type.
- **hit** is the top-level window under a point (front to back), from the window list.
