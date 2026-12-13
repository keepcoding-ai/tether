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

## The inventory (`docs/inventory/core.md`)

**What it is.** The map of the core with zero extensions: the API, the mechanism and where it lives. You read it to plan; the core changes rarely, so it changes rarely.

**One question before writing a line in it:** "does this exist with every extension turned off?" Yes: it belongs in `core.md`. No: it belongs in the extension's own doc, never in `core.md`.

**When to update.** Only when the task changes the core (`app/` and `src/`, outside `extensions/`): a new surface, API or concept every extension can use. A new extension, a change inside one, or a feature built on what the core already offers leaves `core.md` as it is.

**Where extension detail goes.** `extensions/<id>/README.md` (or `docs/<id>/` when there is a lot). `core.md` may name an extension only in its last section, "Fora do núcleo", as a name and a pointer.

**A core mechanism is described by its API,** not by the story of each extension that uses it.

**Example (CodeWhale).** The core owns the CLI kit (`src/agents/cli-kit/`). Wrong: a paragraph in section 14 of `core.md` telling how CodeWhale, Hermes, OMP and OpenCode each use the kit (their config files, variables, flags). Right: section 14 lists the kit's API (`defineCliAgent`, `resolveCliCommand`, `mcpSlotConfig`, `turnByReport`…) and where it lives; the CodeWhale story goes in `extensions/codewhale/README.md`; `core.md` lists `codewhale` by name under "Fora do núcleo". Adding a new engine touches no line of `core.md`.

**The guard.** `test/unit/arch.inventory-core.test.ts` fails when a numbered section of `core.md` names an extension.

## At delivery

Check the inventory rule above: update `core.md` only if the core itself gained something.
