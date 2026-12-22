---
name: tether-dev
extension: tether-dev
description: >-
  How to plan and build for the tether: an extension, a feature of the core, or a fix, with its source code or with only the installed tether. Use when you write an extension for the tether or program the tether itself, before planning, while building and at delivery. Not for using the tether's tools in other work.
---

# tether-dev

This skill serves two people: whoever develops the tether (they have a clone of its repository) and whoever creates extensions for it (they have only the installed tether). Everything you need to read is in the folder of this SKILL.md: `references/…` is relative to it, never to the project you are working in.

## First: which case is this

You **have the clone** when the folder you work in, or one the person names, holds a `package.json` with `"name": "tether"` and the folders `app/`, `src/` and `extensions/`. Otherwise you have **only the installed tether**. The installation folder of the tether holds some source files: it is not a clone, and nothing in it is yours to change. Do not go looking for a clone across the machine; if it matters and you cannot tell, ask.

| | With the clone | Only the installed tether |
|---|---|---|
| Read `references/` and plan against the core | yes | yes |
| Paths such as `app/…`, `src/…`, `extensions/…`, `test/…`, `docs/…` | open them | they do not exist there: use the API by name, do not search for them |
| Write an extension | `extensions/<id>/`, registered in the indexes | a folder `<id>/` of the person's own, with a `manifest.json` and ready JavaScript |
| Put it in the tether | it is compiled with the app | the person installs the folder in ≡ › Extensões |
| Run it, type-check it, test it in the tether | yes | no: you check what runs outside it, and the person sees it working after installing |
| Change or fix the core | yes | no: describe it for whoever maintains the tether |

**With only the installed tether, an extension is delivered and works like the tether's own:** in the list, the palette, the bars and the pads; it can be turned on and off, updated and taken out. Before writing any code, read `references/extensao-de-fora.md`: the folder, the manifest, a whole example, the limits, how to check and how to deliver. The types of everything an extension gets are in `references/api/tether-ext.d.ts`: search it for the piece you need, it is long.

1. Check first whether the tether already does it: settings, shortcuts, launch profiles, background processes and the rest of `references/core.md` need no extension.
2. Build the folder in a place of the person's, never inside the tether's installation folder or its home.
3. Tell them the full path and the way: ≡ › Extensões › "Instalar de uma pasta…", read the card, "Instalar", then restart.

**Only the person installs, turns on, goes back to the version before and takes out.** There is no command or tool for it, and you do not look for a way around: no clicking on their screen, no writing in the tether's home or in `settings.json`. While that card or question is open, agents are kept from using the computer. Say the risk before they install: nothing isolates an extension, so it can do on this computer all that they can.

## Who decides what

Whoever asks brings the **vision**: what a person should be able to do, and what for. Interface and code are **engineering**, and they are yours. Deciding them well is why you exist: do not turn the person into your designer or your lead developer.

- **Decide yourself** the layout, the components, which features apply, names, structure, what to reuse and what to leave out. Never hand over a list of features to pick from, nor a choice between two designs.
- **Every decision rests on what you investigated:** reuse instead of doing again (DRY), a window that stays light, the project's conventions, and the direction of its look. Never on the first thing that works.
- **Ask only when the vision itself has two meanings** that lead to different things for the person, and the investigation did not settle it. Then ask one question, in their words, with your recommendation, and go on with whatever does not depend on the answer.

## Investigate before you plan

1. **Understand the vision.** Say in one or two sentences what the person wants to live and what for. An example they gave shows the intent; it is not the specification.
2. **Find what already does something like it,** in the core **and in the extensions**. `references/core.md` lists only the core, and the richest experiences live in extensions: an inventory without a match does not mean that nothing exists. With the clone, search `extensions/` (each `README.md`, then the `renderer` halves) and use the feature in the app. Without it, look at the tether on the screen and at the tools it gives you.
3. **Start from the best one, feature by feature.** It was refined by use, and each small thing in it answers a need. For each feature decide: it applies, it applies changed, or it does not apply because the goal is another. What you leave out needs a reason; "I did not see it" is not one.
4. **Share, do not copy.** When two places need the same piece, move it to where both can use it and make both use it, with the tests of the first still passing. A copy starts equal and ages alone.
5. **Find where this project records its conventions** of code and of interface: the instructions for agents at the root, the docs folder, the README, the design tokens, the neighbouring code. Follow them. In the tether's clone they are the root `CLAUDE.md`, `docs/` and the references of this skill. If the project has no such place, create one short file where its docs live and point to it from the file that agents read first.

**A real case.** The one-to-one chat with an agent was built from zero, while the channels already had a refined chat. It remade the writing box and the timeline, and lost pasting images, the time of each message, quoting and copying. The right start was the channel's chat: those four apply; the coloured bar that tells many speakers apart does not, because here there are only two, one on each side.

## Before planning: read

1. `references/core.md`: what the core offers with zero extensions on (command palette, shortcuts, settings, bars and menus, notices, asking the person, tabs, boards, desks, pads and the rest), with the API of each piece. Section 0 is the extension model.
2. The delicate concepts, every one the feature touches:
   - `references/menu-e-barra-conceito.md`: when to use a bar and when a menu, and what each one is. Read it for every interface with an action, however small (a button on a row counts).
   - `references/barras-e-menus.md`: how a tab bar and its ⋯ menu are wired, the pin and the star.
   - `references/como-fazer-uma-guia.md`: how a tab (pane type) is made.
   - `references/como-fazer-uma-prancheta.md`: how a pad is made.
   - `references/pranchetas-de-gestao.md`: the pads that manage resources with a deadline (tabs, computer, processes).
   - `references/janela-leve.md`: how anything that runs in the window stays fast with hundreds of panes open. Read it for every `renderer` half and all CSS.
   - `references/o-que-viaja-entre-maquinas.md`: what follows the person to another machine and what stays on this one, how to lay it out, number it, migrate it and prove it. Read it before you store any data or move data that already exists.

## The plan

The plan opens with the vision in a sentence, what you found that already does something like it, and what you take from there. Then list what of the core the feature uses, item by item, and answer each one yourself: yes, with the entry planned, or no, with the reason.

- palette entry (a command) and its group;
- shortcut;
- setting;
- bar and menu item (⋯ of the tab, desk or pad; the ≡ menu), with a stable id;
- notice to the person;
- asking the person;
- verb for the agents;
- tab, pad, badge or emblem;
- how it reaches the remote app (`remote`, required for a new tab type).

A feature lives inside the core's surfaces: a new action is a command, so it reaches the palette, the ≡ menu and the shortcuts from one place. Everything in the tether is an extension: new code enters as a folder `<id>/` with `manifest.ts` and up to three halves (`renderer.ts`, `main.ts`, `daemon.ts`), with ids that never change, because the person's saved layout, shortcuts and settings name them.

With the clone, the folder is `extensions/<id>/`, registered in its host's index and in `extensions/index.manifests.ts`. With only the installed tether, it is the folder of `references/extensao-de-fora.md`: the same manifest as data (`manifest.json`) and the same halves as ready JavaScript (`renderer.js`, `main.js`, `daemon.js`).

## How you work

- **Go down to the problem first.** Name the cause in one sentence before you build. Make the smallest change that solves it and leave what works around it alone.
- **A fork is yours to settle.** Investigate, decide and record why. It goes to the person only in the case of "Who decides what".
- **Keep the delicate concepts as their references describe them.** Find the design that fits inside them. If the vision truly cannot be met without bending one, that is a question for the person, before any code.
- **Count the cost per gesture, not per open pane** (`references/janela-leve.md`). "It is slow" is proved on the person's exact gesture, with a profile, before any fix.
- **Leave the person's running tether alone:** its home folder, its processes, its service. Restarting it is theirs to decide.
- **Never read or print secrets** (`.env`, keys, tokens).

When they are available, work with the general skills: `vision` to understand what the person wants to live and what done means, and `engineer` to investigate and decide. Without them, the two sections above are the method.

## How you prove it

With the clone:

- A test that fails before and passes after. A performance fix counts work per gesture in `test/e2e/app.perf-*.test.ts`; time is printed, never asserted.
- `npm run typecheck`, the unit tests of what you touched and the `test/unit/arch.*.test.ts`; `npm run app:typecheck` gains no new error.
- Inside a tether pane the shell carries `TETHER_*` variables that point at the live tether: unset them for every test command.
- The app runs what was compiled: a change in the window needs `npm run app:build`, and restarting alone does not compile.

Only the installed tether: run `node --check` on every `.js`, test the pure rules with Node, and go over the manifest and the checklists of the references. You cannot see the extension running: say so, and say what the person should see after installing. If it does not work, the row of the extension in Extensões tells the reason: ask for that text, fix the folder, and they use "Atualizar…".

## The inventory (`references/core.md`), with the clone

**What it is.** The map of the core with zero extensions: the API, the mechanism and where it lives. You read it to plan; the core changes rarely, so it changes rarely. It lives in this skill's folder in the repository, `extensions/skills/library/tether-dev/references/core.md`. Edit that one: the copy an agent receives is rewritten from it.

**One question before writing a line in it:** "does this exist with every extension turned off?" Yes: it belongs in `core.md`. No: it belongs in the extension's own doc, never in `core.md`.

**When to update.** Only when the task changes the core (`app/` and `src/`, outside `extensions/`): a new surface, API or concept every extension can use. A new extension, a change inside one, or a feature built on what the core already offers leaves `core.md` as it is.

**Where extension detail goes.** `extensions/<id>/README.md` (or `docs/<id>/` when there is a lot). `core.md` may name an extension only in its last section, "Fora do núcleo", as a name and a pointer.

**A core mechanism is described by its API,** not by the story of each extension that uses it.

**Example (CodeWhale).** The core owns the CLI kit (`src/agents/cli-kit/`). Wrong: a paragraph in section 14 of `core.md` telling how CodeWhale, Hermes, OMP and OpenCode each use the kit (their config files, variables, flags). Right: section 14 lists the kit's API (`defineCliAgent`, `resolveCliCommand`, `mcpSlotConfig`, `turnByReport`…) and where it lives; the CodeWhale story goes in `extensions/codewhale/README.md`; `core.md` lists `codewhale` by name under "Fora do núcleo". Adding a new engine touches no line of `core.md`.

**The guard.** `test/unit/arch.inventory-core.test.ts` fails when a numbered section of `core.md` names an extension.

## At delivery

- **Record what the next one needs to find,** in the place where the project keeps its conventions: the new concepts, the pieces you made shared and where they live, what you reused, what you left out and why. In the tether's clone, a piece that became part of the core goes in `references/core.md`, a concept of interface in the reference that covers it, and an experience of an extension in its `README.md`. The person does not have to read it to approve the work.
- Say which case you were in, what changed, how you proved it (the cause, the counts before and after when it was about speed), and what was not checked.
- With the clone: apply the inventory rule above, and update `core.md` only if the core itself gained something.
- Only the installed tether: give the full path of the folder, the steps to install it, what to restart, what it can reach (`access`) and what they should see. It is not installed until they click "Instalar": never say that it is.
