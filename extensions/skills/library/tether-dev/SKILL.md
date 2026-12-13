---
name: tether-dev
extension: tether-dev
description: >-
  How to plan and build in the tether's own code: a feature of the core, a fix, or a new extension. Use when you program the tether or write an extension for it, before planning, while building and at delivery. Not for using the tether's tools in other work.
---

# tether-dev

This skill is for whoever programs the tether or creates extensions for it. Paths below are relative to the root of the tether's repository.

## Before planning: read

1. `docs/inventory/core.md`: what the core already offers with zero extensions on, nothing of any extension (command palette, shortcuts, settings, bars and menus, notices, asking the person, tabs, boards, desks, pads and the rest), with the API and where each piece lives.
2. The docs of the delicate concepts, every one the feature touches:
   - `docs/barras-e-menus.md`: the tab bar, the ⋯ menu, the pin and the star.
   - `docs/como-fazer-uma-guia.md`: how a tab (pane type) is made.
   - `docs/como-fazer-uma-prancheta.md`: how a pad is made.

## The plan

List in the plan what of the core the feature uses, item by item: palette entry, shortcut, setting, bar and menu item, notice, asking the person, verb for the agents, tab, pad. Answer each one, yes with the entry planned or no with the reason. A feature lives inside the core's surfaces: a new action is a command, so it reaches the palette, the ≡ menu and the shortcuts from one place.

New code enters as an extension (`extensions/<id>/`, registered in its host's index and in `extensions/index.manifests.ts`), with ids that never change.

## Other skills

Call the general skills `engineer` (go down to the problem before building) and `vision` (agree on what the person sees and on what done means) when they fit and are available. This skill stands without them.

## While building

Keep the delicate concepts as their docs describe them. A change that would bend one of them stops and goes to the person with the reason, before any code.

## At delivery

Update `docs/inventory/core.md` only when the core itself gained something (a new surface, API or concept every extension can use). A feature built on what the core already offers leaves the inventory as it is.

The inventory speaks only of the core: what exists with zero extensions, as API, mechanism and where it lives. The detail of an extension never enters `core.md`; it goes in that extension's own doc (`extensions/<id>/README.md` or `docs/<id>/`), and `core.md` at most lists its name under "Fora do núcleo". A core mechanism (the CLI kit, say) is described by its API, without the story of each engine that uses it. Ask of each line: does it exist with zero extensions? If not, it is not there. The test `test/unit/arch.inventory-core.test.ts` fails when a numbered section names an extension.
