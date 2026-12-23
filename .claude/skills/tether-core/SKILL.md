---
name: tether-core
description: >-
  How to program the tether itself in this repository: a feature or a fix of the core, an extension that ships with it, a test, a slowness diagnosis. Use before planning, while building and at delivery of any change under app/, src/ or extensions/. For an extension made outside the repository, the skill is tether-dev.
---

# tether-core

For whoever has this repository open and changes the tether. What serves both this work and an extension made outside is written once, in the skill that ships with the app; here is only what needs the source.

**Read first [tether-dev](../../../extensions/skills/library/tether-dev/SKILL.md):** who decides what, how to investigate, the plan item by item and how you work. Where it speaks of the folder the person installs, use the section "An extension of the repository" below. Paths in code font here are relative to the root of the repository.

## Where to read

| Subject | The concept and the API | In the source |
|---|---|---|
| What the core offers | [core.md](../../../extensions/skills/library/tether-dev/references/core.md) | [mapa-do-nucleo.md](references/mapa-do-nucleo.md): where each piece lives, the agent kit, the remote use |
| Bars, ⋯ menu, pin and star | [menu-e-barra-conceito.md](../../../extensions/skills/library/tether-dev/references/menu-e-barra-conceito.md) | [barras-e-menus.md](references/barras-e-menus.md): how they are wired |
| A tab (pane type) | [como-fazer-uma-guia.md](../../../extensions/skills/library/tether-dev/references/como-fazer-uma-guia.md) | [guia.md](references/guia.md) |
| A pad | [como-fazer-uma-prancheta.md](../../../extensions/skills/library/tether-dev/references/como-fazer-uma-prancheta.md), [pranchetas-de-gestao.md](../../../extensions/skills/library/tether-dev/references/pranchetas-de-gestao.md) | [prancheta.md](references/prancheta.md) |
| A light window | [janela-leve.md](../../../extensions/skills/library/tether-dev/references/janela-leve.md) | [desempenho.md](references/desempenho.md): the counting test and the profile |
| An extension from outside | [extensao-de-fora.md](../../../extensions/skills/library/tether-dev/references/extensao-de-fora.md) | section 0 of the map |

## An extension of the repository

Everything in the tether is an extension: new code enters as a folder `extensions/<id>/` with `manifest.ts` and up to three halves (`renderer.ts`, `main.ts`, `daemon.ts`), registered in its host's index and in `extensions/index.manifests.ts`. It is compiled with the app. The ids never change.

When you investigate, search `extensions/` too (each `README.md`, then the `renderer` halves) and use the feature in the app: the richest experiences live there. When two places need the same piece, move it to where both can use it, with the tests of the first still passing.

The conventions of the project are in the root `CLAUDE.md`, in `docs/` and in the references above.

## The skills that ship with the app

`extensions/skills/library/` goes out with the compiled tether, to people who do not have the source. Whatever a skill there cites has to exist for them: a command, a screen, a file of the skill itself. `test/unit/ext.skills-no-source.test.ts` fails on a source path. `references/api/tether-ext.d.ts` is generated: change the comment in the source, or the rewording in `scripts/ext-api-types.mjs`, and run `npm run ext-api:types`.

## How you prove it

- A test that fails before and passes after. A performance fix counts work per gesture in `test/e2e/app.perf-*.test.ts`; time is printed, never asserted.
- `npm run typecheck`, the unit tests of what you touched and the `test/unit/arch.*.test.ts`; `npm run app:typecheck` gains no new error.
- Inside a tether pane the shell carries `TETHER_*` variables that point at the live tether: unset them for every test command.
- The app runs what was compiled: a change in the window needs `npm run app:build`, and restarting alone does not compile.

## The inventory of the core

**What it is.** The map of the core with zero extensions, in two files with the same section numbers. [core.md](../../../extensions/skills/library/tether-dev/references/core.md) says what each piece is and its API, and goes out with the app: it never cites a path. [mapa-do-nucleo.md](references/mapa-do-nucleo.md) says where each piece lives and what only the repository uses. The core changes rarely, so they change rarely.

**One question before writing a line in either:** "does this exist with every extension turned off?" Yes: the API goes in `core.md`, the place in the map. No: it belongs in the extension's own doc.

**When to update.** Only when the task changes the core (`app/` and `src/`, outside `extensions/`): a new surface, API or concept every extension can use. A new extension, a change inside one, or a feature built on what the core already offers leaves both as they are.

**Where extension detail goes.** `extensions/<id>/README.md` (or `docs/<id>/` when there is a lot). `core.md` may name an extension only in its last section, "Fora do núcleo", as a name.

**A core mechanism is described by its API,** not by the story of each extension that uses it.

**Example (CodeWhale).** The core owns the CLI kit (`src/agents/cli-kit/`). Wrong: a paragraph in section 14 telling how CodeWhale, Hermes, OMP and OpenCode each use the kit (their config files, variables, flags). Right: section 14 of the map lists the kit's API (`defineCliAgent`, `resolveCliCommand`, `mcpSlotConfig`, `turnByReport`…) and where it lives; the CodeWhale story goes in `extensions/codewhale/README.md`; `core.md` lists `codewhale` by name under "Fora do núcleo". Adding a new engine touches no numbered section.

**The guard.** `test/unit/arch.inventory-core.test.ts` fails when a numbered section of either file names an extension.

## At delivery

- **Record what the next one needs to find.** A piece that became part of the core follows the inventory rule above; a concept of interface goes in the reference that covers it; an experience of an extension, in its `README.md`.
- Say what changed, how you proved it (the cause, the counts before and after when it was about speed), and what was not checked.
